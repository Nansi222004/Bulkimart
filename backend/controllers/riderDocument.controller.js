/**
 * Vehicle and driver documents (RC, insurance, permit, fitness, PUC, licence classes and admin-added types).
 * Rules and checks live in services/vehicleCompliance.service.js; document types and what each vehicle category
 * needs are part of the parcel policy (Admin → Parcel delivery → Settings).
 */
import mongoose from 'mongoose';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, paginated, getPagination, httpError } from '../utils/response.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import RiderDocument from '../models/RiderDocument.js';
import ParcelPolicy from '../models/ParcelPolicy.js';
import { assertRecordAccess, buildScopedMongoFilter } from '../services/recordAccess.service.js';
import { recordDomainAudit } from '../services/auditDiff.service.js';
import { maskPayloadForRequest } from '../services/masking.service.js';
import { notifyRider } from '../services/notification.service.js';
import {
  riderComplianceView, submitRiderDocument, reviewRiderDocument, riderDocumentDTO, documentTypeFor,
} from '../services/vehicleCompliance.service.js';

const policyConfig = async () => (await ParcelPolicy.findById('parcel').select('config').lean())?.config || null;

/** The signed-in rider's own partner record (any status: riders can upload while their application is reviewed). */
const myPartner = async (req) => {
  if (req.tokenRole && req.tokenRole !== 'delivery') throw httpError(403, 'Sign in through the Delivery panel to continue.');
  const partner = await DeliveryPartner.findOne({ userId: req.user._id });
  if (!partner) throw httpError(403, 'You have not registered as a delivery partner yet.');
  return partner;
};

// ---- Rider ------------------------------------------------------------------
export const getMyVehicleDocuments = asyncHandler(async (req, res) => {
  const partner = await myPartner(req);
  const [docs, config] = await Promise.all([RiderDocument.find({ partnerId: partner._id }).lean(), policyConfig()]);
  const view = riderComplianceView(partner, docs, config);
  // Riders see their own documents without the admin-only audit details.
  view.documents = view.documents.map(({ history: _h, ...d }) => d);
  return ok(res, view);
});

export const submitMyVehicleDocument = asyncHandler(async (req, res) => {
  const partner = await myPartner(req);
  const config = await policyConfig();
  let fileUrl;
  if (req.file) {
    const { uploadToCloudinary } = await import('../services/cloudinary.service.js');
    const { mediaContext } = await import('../services/media.service.js');
    // Identity-grade documents: the private KYC store (owner and admins only, signed links in responses).
    fileUrl = await uploadToCloudinary(req.file.buffer, `delivery-kyc/${req.user._id}/vehicle-documents`, mediaContext(req, req.file));
  }
  const doc = await submitRiderDocument(partner, req.body || {}, fileUrl, config, { id: req.user._id });
  const { history: _h, ...dto } = riderDocumentDTO(doc.toObject(), config);
  return ok(res, dto, 'Document sent for review');
});

// ---- Admin ------------------------------------------------------------------
/** A picture for a parcel vehicle category; the returned URL is saved with the parcel policy. */
export const uploadParcelVehicleImage = asyncHandler(async (req, res) => {
  if (!req.file) throw httpError(400, 'Choose a JPEG, PNG or WebP picture');
  if (!/^image\/(jpeg|png|webp)$/.test(req.file.mimetype)) throw httpError(400, 'The picture must be a JPEG, PNG or WebP image');
  const { uploadToCloudinary } = await import('../services/cloudinary.service.js');
  const { mediaContext } = await import('../services/media.service.js');
  const url = await uploadToCloudinary(req.file.buffer, 'parcel-vehicles', mediaContext(req, req.file));
  return ok(res, { url }, 'Picture uploaded. Save parcel settings to use it.');
});
/** Review queue: all uploaded documents or filter by status / document type. */
export const listRiderDocumentsAdmin = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const statusParam = String(req.query.status || '').toLowerCase();
  const status = ['all', 'pending', 'approved', 'rejected'].includes(statusParam) ? statusParam : 'pending';
  const baseFilter = {};
  if (typeof req.query.code === 'string' && req.query.code) baseFilter.code = req.query.code;
  // Staff limited to some riders see only those riders' documents.
  const { filter: partnerScope } = await buildScopedMongoFilter(req, 'delivery', {});
  if (Object.keys(partnerScope).length) baseFilter.partnerId = { $in: await DeliveryPartner.distinct('_id', partnerScope) };
  const filter = status === 'all' ? { ...baseFilter } : { ...baseFilter, 'submission.status': status };
  const sortOrder = status === 'pending' ? { 'submission.submittedAt': 1 } : { 'submission.submittedAt': -1, updatedAt: -1 };
  const [rows, total, config, countRows] = await Promise.all([
    RiderDocument.find(filter).sort(sortOrder).skip(skip).limit(limit).lean(),
    RiderDocument.countDocuments(filter),
    policyConfig(),
    RiderDocument.aggregate([
      { $match: baseFilter },
      { $group: { _id: { $ifNull: ['$submission.status', 'pending'] }, count: { $sum: 1 } } },
    ]),
  ]);
  const counts = { all: 0, pending: 0, approved: 0, rejected: 0 };
  for (const row of countRows) {
    if (row._id in counts) counts[row._id] = row.count;
    counts.all += row.count;
  }
  const partners = await DeliveryPartner.find({ _id: { $in: rows.map((r) => r.partnerId) } })
    .select('userId vehicleType vehicleNo status').populate('userId', 'name phone').lean();
  const byId = new Map(partners.map((p) => [String(p._id), p]));
  const items = rows.map((r) => {
    const p = byId.get(String(r.partnerId));
    return { ...riderDocumentDTO(r, config), partner: p ? { _id: p._id, name: p.userId?.name, phone: p.userId?.phone, vehicleType: p.vehicleType, vehicleNo: p.vehicleNo, status: p.status } : null };
  });
  return paginated(res, await maskPayloadForRequest(req, 'delivery', items), { page, limit, total, counts });
});

/** One rider's documents, what their vehicle needs, and whether they qualify (with the full history). */
export const getRiderDocumentsAdmin = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid delivery partner');
  await assertRecordAccess(req, 'delivery', req.params.id);
  const partner = await DeliveryPartner.findById(req.params.id);
  if (!partner) throw httpError(404, 'Delivery partner not found');
  const [docs, config] = await Promise.all([RiderDocument.find({ partnerId: partner._id }).lean(), policyConfig()]);
  return ok(res, riderComplianceView(partner, docs, config));
});

const REVIEW_TEXT = {
  approve: (name) => [`${name} approved`, `Your ${name} has been approved.`],
  reject: (name, reason) => [`${name} needs a new copy`, `Your ${name} was not accepted: ${reason}. Upload a new copy in Vehicle documents.`],
  revoke: (name, reason) => [`${name} approval withdrawn`, `The approval of your ${name} was withdrawn: ${reason}. Upload a new copy in Vehicle documents.`],
  registration_status: (name) => [`${name} status updated`, `The registration status on your ${name} was updated. Open Vehicle documents for details.`],
};

export const reviewRiderDocumentAdmin = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.docId)) throw httpError(400, 'Invalid document');
  const existing = await RiderDocument.findById(req.params.docId).select('partnerId code status expiryDate').lean();
  if (!existing) throw httpError(404, 'Document not found');
  await assertRecordAccess(req, 'delivery', existing.partnerId);
  const config = await policyConfig();
  const doc = await reviewRiderDocument(req.params.docId, req.body || {}, req.user);
  const name = documentTypeFor(config, doc.code)?.name || doc.code;
  await recordDomainAudit({
    req, module: 'delivery', action: 'delivery.vehicle_document_reviewed', recordType: 'rider_document',
    recordId: doc._id, recordName: name,
    before: { status: existing.status, expiryDate: existing.expiryDate },
    after: { status: doc.status, expiryDate: doc.expiryDate, reviewAction: req.body?.action },
    reason: req.body?.reason, detail: `Reviewed rider document ${name} (${req.body?.action || doc.status})`,
  });
  const text = REVIEW_TEXT[req.body?.action];
  if (text) {
    let [title, message] = text(name, String(req.body?.reason || '').trim());
    // A renewal the rider already sent is still waiting: don't ask for another copy.
    if (req.body.action === 'revoke' && doc.submission?.status === 'pending') message = message.replace('Upload a new copy in Vehicle documents.', 'Your new copy is waiting for review.');
    notifyRider(doc.partnerId, {
      event: 'RIDER_DOCUMENT', title, message, route: '/delivery/vehicle-documents',
      metadata: { documentCode: doc.code }, dedupeKey: `RIDER_DOCUMENT:${req.body.action}:${doc._id}:${doc.history.length}`,
    }).catch(() => {});
  }
  return ok(res, riderDocumentDTO(doc.toObject(), config), 'Document updated');
});
