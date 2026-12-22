import mongoose from 'mongoose';
import Service from '../models/Service.js';
import Application, { APPLICATION_STATUSES } from '../models/ServiceApplication.js';
import { fail, text, validateDefinition, validateAnswers, SERVICE_ORDER_STAGES } from '../services/serviceForms.service.js';
import { SERVICE_ANSWER_BYTES } from '../shared/serviceLimits.mjs';
import { transition, refundDueOnRejection } from '../services/serviceWorkflow.service.js';
import { refundServiceFeeToWallet } from '../services/serviceRefund.service.js';
import { validateServiceFile, storeServiceFiles, removeServiceFiles, readServiceFile } from '../services/serviceStorage.service.js';
import { notifyAllAdmins, notifySeller, notifyUser } from '../services/notification.service.js';
import { initiateServicePayment, verifyServicePayment, serviceFeeBilling } from '../services/servicePayment.service.js';
import { normalizeDateInput } from '../utils/dateFormat.js';
import { buildScopedMongoFilter, assertRecordAccess } from '../services/recordAccess.service.js';
import { assertDirectDeleteAllowed, executeDirectSoftDelete } from '../services/recordDeleteApproval.service.js';
import { diffAuditFields, recordDomainAudit } from '../services/auditDiff.service.js';
const oid = id => { if (!mongoose.isObjectIdOrHexString(id)) fail('Invalid identifier'); return id; };
const send = (res, data, meta = {}) => res.json({ success: true, data, meta });
const admin = req => req.userType === 'admin';
const actor = req => ({ id: req.user._id, type: admin(req) ? 'admin' : 'vendor' });
function pagination(req) {
  const page = Number(req.query.page ?? 1), limit = Number(req.query.limit ?? 20);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('Invalid pagination');
  return { page, limit };
}
const parse = value => {
  if (typeof value !== 'string') fail('Application answers must be JSON text');
  if (Buffer.byteLength(value, 'utf8') > SERVICE_ANSWER_BYTES) fail('Application answers exceed the 256 KiB total limit. Please shorten your answers.', 413);
  try { return JSON.parse(value); } catch { fail('Malformed form data'); }
};
export async function cleanupUnreferenced(files) {
  // A lost database acknowledgement must never cause deletion of a committed
  // application's files. If the database is unavailable, retain for reconciliation.
  if (!files.length) return;
  try {
    const references = await Application.find({ 'files.fileId': { $in: files.map(f => f.fileId) } }).select('files.fileId').lean();
    const retained = new Set(references.flatMap(a => a.files.map(f => f.fileId)));
    await removeServiceFiles(files.filter(f => !retained.has(f.fileId)));
  } catch { console.warn('[SERVICES] File cleanup deferred; private storage requires reconciliation.'); }
}
const publicApplication = a => {
  const value = a.toObject ? a.toObject() : a;
  return { ...value, answers: value.answers || {}, events: value.events || [], files: (value.files || []).map(({ sha256, ...f }) => f) };
};
export async function listServices(req, res) {
  const { page, limit } = pagination(req);
  const query = admin(req) ? { status: { $ne: 'archived' } } : { status: 'published', $or: [{ audiences: 'vendor' }, { audiences: { $exists: false } }] };
  // The admin's display order first (services/serviceForms.service.js SERVICE_ORDER_STAGES).
  const [items, total] = await Promise.all([Service.aggregate([{ $match: query }, ...SERVICE_ORDER_STAGES, { $skip: (page - 1) * limit }, { $limit: limit }, { $project: { _order: 0 } }]), Service.countDocuments(query)]);
  send(res, items, { total, page, limit });
}
export async function getService(req, res) {
  const service = await Service.findOne({ _id: oid(req.params.id), ...(admin(req) ? {} : { status: 'published', $or: [{ audiences: 'vendor' }, { audiences: { $exists: false } }] }) });
  if (!service) fail('Service not found', 404);
  send(res, service);
}
/** A picture for a service (customer list); the URL is saved with the service form. */
export async function uploadServiceImage(req, res) {
  if (!req.file) fail('Choose a JPEG, PNG or WebP picture');
  if (!/^image\/(jpeg|png|webp)$/.test(req.file.mimetype)) fail('The picture must be a JPEG, PNG or WebP image');
  const { uploadToCloudinary } = await import('../services/cloudinary.service.js');
  const { mediaContext } = await import('../services/media.service.js');
  const url = await uploadToCloudinary(req.file.buffer, 'service-images', mediaContext(req, req.file));
  send(res, { url });
}
export async function saveService(req, res) {
  const definition = validateDefinition(req.body);
  let service;
  if (req.params.id) {
    service = await Service.findById(oid(req.params.id));
    if (!service) fail('Service not found', 404);
    if (service.status === 'archived') fail('This service was deleted and can no longer be edited.', 410);
    if (req.body.version !== service.__v) fail('Service changed. Reload before saving.', 409);
    const beforeService = service.toObject();
    if (JSON.stringify(service.fields) !== JSON.stringify(definition.fields)) service.formVersion++;
    Object.assign(service, definition, { updatedBy: req.user._id });
    // Cleared in the form = removed (Object.assign skips undefined).
    for (const k of ['icon', 'imageUrl', 'sortOrder']) if (definition[k] === undefined) service.set(k, undefined);
    await service.save();
    const svcDiff = diffAuditFields(beforeService, service, ['name', 'slug', 'status', 'audiences', 'formVersion', 'icon', 'imageUrl', 'sortOrder']);
    await recordDomainAudit({
      req, module: 'services', action: 'services.updated', recordType: 'service',
      recordId: service._id, recordName: service.name,
      before: svcDiff.before, after: svcDiff.after,
      detail: `Updated service ${service.name}`,
    });
  } else {
    service = await Service.create({ ...definition, createdBy: req.user._id, updatedBy: req.user._id });
    await recordDomainAudit({
      req, module: 'services', action: 'services.created', recordType: 'service',
      recordId: service._id, recordName: service.name,
      after: service, allowedFields: ['name', 'slug', 'status', 'audiences'],
      detail: `Created service ${service.name}`,
    });
  }
  send(res.status(req.params.id ? 200 : 201), service);
}
/**
 * Delete a service.
 *  - Never used: removed permanently.
 *  - Has seller applications or customer requests: archived instead. Those records
 *    point to the service for their history, payments and refunds, so it is kept but
 *    hidden everywhere (admin list, catalogues) and can never be edited or published
 *    again. Open requests can still be handled by the admin from Customer requests.
 *    Its identifier is freed so a new service can reuse it.
 */
export async function deleteService(req, res) {
  const id = oid(req.params.id);
  const version = Number(req.query.version);
  if (!Number.isInteger(version)) fail('Service version is required. Reload before deleting.', 400);
  const service = await Service.findById(id).select('name slug status __v submissionCount').lean();
  if (!service || service.status === 'archived') fail('Service not found', 404);
  if (service.__v !== version) fail('Service changed. Reload before deleting.', 409);
  const gate = await assertDirectDeleteAllowed({ recordType: 'service', recordId: id, req, recordName: service.name });
  const out = await executeDirectSoftDelete({ recordType: 'service', recordId: id, req, gate, payload: { version } });
  send(res, out);
}
export async function publishService(req, res) {
  const service = await Service.findById(oid(req.params.id));
  if (!service) fail('Service not found', 404);
  if (service.status === 'archived') fail('This service was deleted and can no longer be published.', 410);
  if (req.body.version !== service.__v) fail('Service changed. Reload before publishing.', 409);
  if (!['published', 'unpublished'].includes(req.body.status)) fail('Invalid publication status');
  validateDefinition(service.toObject());
  service.status = req.body.status;
  service.updatedBy = req.user._id;
  if (service.status === 'published') service.publishedAt = new Date();
  await service.save(); send(res, service);
}
async function ownedApplication(req) {
  const id = oid(req.params.id);
  if (admin(req)) await assertRecordAccess(req, 'services', id);
  const application = await Application.findOne({ _id: id, ...(admin(req) ? {} : { applicantType: { $ne: 'customer' }, vendor: req.seller._id }) });
  if (!application) fail('Application not found', 404);
  return application;
}
export async function preflightApplicationUpload(req, _res, next) {
  const application = await ownedApplication(req);
  if (['completed', 'rejected'].includes(application.status)) fail('This application is closed and cannot accept uploads.', 409);
  if (!admin(req) && application.status !== 'information_required') fail('An information request is required before responding.', 403);
  next();
}
const STATUS_WORDS = { submitted: 'submitted', under_review: 'is being reviewed', information_required: 'needs more information from you', in_progress: 'is in progress', completed: 'is completed', rejected: 'was rejected' };
async function notify(application, isAdmin, action) {
  const name = application.snapshot?.name || 'Service';
  const ready = isAdmin && action === 'completed' && application.files?.some(f => f.kind === 'deliverable');
  const opts = { event: 'SYSTEM', title: ready ? 'Your documents are ready' : 'Service application update', message: ready ? `${name} is completed. Your documents are ready to download in Services.` : `${name} ${isAdmin ? STATUS_WORDS[action] || action.replaceAll('_', ' ') : action.replaceAll('_', ' ')}`, metadata: { applicationId: String(application._id) },
    route: !isAdmin ? `/admin/services?${application.applicantType === 'customer' ? 'legalRequest' : 'application'}=${application._id}` : application.applicantType === 'customer' ? `/legal-services/requests/${application._id}` : '/seller/services' };
  if (!isAdmin) await notifyAllAdmins(opts);
  else if (application.applicantType === 'customer') await notifyUser(String(application.user), opts);
  else await notifySeller(application.vendor, opts);
}
export async function createApplication(service, payload) {
  // The conditional write is the acceptance boundary. An unpublication or
  // definition edit that wins this write prevents acceptance of a stale form.
  // Replica sets additionally commit acceptance and application atomically.
  const work = async session => {
    const accepted = await Service.updateOne({ _id: service._id, status: 'published', __v: service.__v, $or: [{ audiences: 'vendor' }, { audiences: { $exists: false } }] }, { $inc: { submissionCount: 1 } }, { session, timestamps: false });
    if (!accepted.modifiedCount) fail('Service changed. Reload the form.', 409);
    const [application] = await Application.create([payload], { session });
    return application;
  };
  const session = await mongoose.startSession();
  try {
    let application;
    await session.withTransaction(async () => { application = await work(session); });
    return application;
  } catch (error) {
    if (!/Transaction numbers are only allowed|transactions are not supported|does not support retryable writes/i.test(error.message || '')) throw error;
    return work(null);
  } finally { await session.endSession(); }
}
export async function submitApplication(req, res) {
  const submissionKey = text(req.headers['idempotency-key'] ?? '', 'Submission key', 100, true);
  if (!/^[a-zA-Z0-9-]{16,100}$/.test(submissionKey)) fail('Invalid submission key');
  const existing = await Application.findOne({ vendor: req.seller._id, submissionKey });
  if (existing) { if (String(existing.service) !== req.params.id) fail('Submission key already used', 409); return send(res, publicApplication(existing)); }
  const service = await Service.findOne({ _id: oid(req.params.id), status: 'published', $or: [{ audiences: 'vendor' }, { audiences: { $exists: false } }] });
  if (!service) fail('Service not available', 404);
  if (Number(req.body.formVersion) !== service.formVersion || Number(req.body.serviceVersion) !== service.__v) fail('Service has changed. Reload the form and review the current price.', 409);
  const billing = serviceFeeBilling(service);
  const files = req.files || [];
  const metadata = files.map(validateServiceFile);
  const answers = validateAnswers(service.fields, parse(req.body.answers), metadata);
  let stored = [];
  let application;
  try {
    if (files.length) stored = await storeServiceFiles(files, 'document');
    if (req.aborted || res.destroyed) fail('Service upload interrupted. Please retry.', 400);
    application = await createApplication(service, { service: service._id, vendor: req.seller._id, user: req.user._id, submissionKey,
      snapshot: { name: service.name, instructions: service.instructions, formVersion: service.formVersion, fields: service.fields, pricing: service.pricing.toObject() }, answers, files: stored,
      ...(billing ? { status: 'awaiting_payment', billing } : {}),
      events: [{ action: 'submitted', status: billing ? 'awaiting_payment' : 'submitted', actor: req.user._id, actorType: 'vendor' }],
    });
  } catch (error) {
    await cleanupUnreferenced(stored);
    if (error.code === 11000) {
      const prior = await Application.findOne({ vendor: req.seller._id, submissionKey });
      if (prior && String(prior.service) === req.params.id) return send(res, publicApplication(prior));
    }
    throw error;
  }
  if (application.status === 'submitted') await notify(application, false, 'submitted');
  send(res.status(201), publicApplication(application));
}
export async function listApplications(req, res) {
  const { page, limit } = pagination(req);
  const customers = admin(req) && req.query.applicant === 'customer';
  const query = { applicantType: customers ? 'customer' : { $ne: 'customer' }, ...(admin(req) ? {} : { vendor: req.seller._id }) };
  if (req.query.status) { if (!APPLICATION_STATUSES.includes(req.query.status)) fail('Invalid status'); query.status = req.query.status; }
  else if (admin(req)) query.status = { $ne: 'awaiting_payment' };
  if (req.query.service) query.service = oid(req.query.service);
  const normFrom = req.query.from ? normalizeDateInput(req.query.from) : null;
  const normTo = req.query.to ? normalizeDateInput(req.query.to) : null;
  if ((req.query.from && !normFrom) || (req.query.to && !normTo)) fail('Invalid date filter');
  if (normFrom || normTo) query.createdAt = { ...(normFrom ? { $gte: new Date(normFrom) } : {}), ...(normTo ? { $lt: new Date(Date.parse(normTo) + 86400000) } : {}) };
  const effectiveQuery = admin(req) ? (await buildScopedMongoFilter(req, 'services', query)).filter : query;
  const [items, total] = await Promise.all([Application.find(effectiveQuery).select('snapshot.name snapshot.pricing status billing createdAt vendor service files').sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit), Application.countDocuments(effectiveQuery)]);
  // Only the delivered documents are listed here; the full file list stays on the application itself.
  send(res, items.map(item => { const { files = [], ...row } = item.toObject(); return { ...row, deliverables: files.filter(f => f.kind === 'deliverable').map(({ fileId, name, sizeBytes }) => ({ fileId, name, sizeBytes })) }; }), { total, page, limit });
}
export async function getApplication(req, res) { send(res, publicApplication(await ownedApplication(req))); }
export async function payApplication(req, res) {
  send(res, await initiateServicePayment(oid(req.params.id), req.user._id, req.seller._id, req.body, req.get('Idempotency-Key')));
}
export async function verifyApplicationPayment(req, res) {
  send(res, await verifyServicePayment(oid(req.body.orderId), req.user._id, req.seller._id, req.body));
}
export async function applicationPaymentStatus(req, res) {
  send(res, await verifyServicePayment(oid(req.params.id), req.user._id, req.seller._id, {}, true));
}
export async function actOnApplication(req, res) {
  const application = await ownedApplication(req);
  if (Number(req.body.version) !== application.__v) fail('Application changed. Reload before continuing.', 409);
  const isAdmin = admin(req);
  const target = isAdmin ? req.body.status : 'under_review';
  const files = req.files || [];
  let message = req.body.message ?? '';
  if (!isAdmin && files.length && typeof message === 'string' && !message.trim()) message = 'Additional documents submitted';
  const refund = isAdmin && target === 'rejected' && refundDueOnRejection(application);
  transition(application, target, actor(req), message);
  if (files.length && isAdmin && target !== 'completed') fail('Deliverables can only be added when completing an application');
  // The wallet credit is idempotent per application, so a retried rejection never pays twice.
  if (refund) await refundServiceFeeToWallet(application, req.user._id);
  if (files.some(f => f.fieldname !== 'files')) fail('Invalid upload field');
  let stored = [];
  try {
    if (files.length) stored = await storeServiceFiles(files, isAdmin ? 'deliverable' : 'response');
    if (req.aborted || res.destroyed) fail('Service upload interrupted. Please retry.', 400);
    if (application.files.length + stored.length > 100) fail('Application document limit reached');
    application.files.push(...stored);
    if (stored.length) application.events.push({ action: isAdmin ? 'deliverables_added' : 'response_documents_added', actor: req.user._id, actorType: actor(req).type });
    await application.save();
  } catch (error) { await cleanupUnreferenced(stored); if (error.name === 'VersionError') fail('Application changed. Reload before continuing.', 409); throw error; }
  await notify(application, isAdmin, target); send(res, publicApplication(application));
}
export async function downloadFile(req, res) {
  const application = await ownedApplication(req);
  const file = application.files.find(f => f.fileId === req.params.fileId);
  if (!file) fail('Document not found', 404);
  const buffer = await readServiceFile(file);
  res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'", 'Content-Type': { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg' }[file.format], 'Content-Disposition': `attachment; filename="${file.name}"` });
  res.send(buffer);
}
