import express from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { v2 as cloudinary } from 'cloudinary';
import { protect, requireAdmin } from '../middlewares/auth.middleware.js';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, created, httpError, paginated, getPagination } from '../utils/response.js';
import Experience from '../models/StorefrontExperience.js';
import { marketingPermission, objectId } from '../services/storefrontPolicy.service.js';
import { adminDTO, saveExperience, transitionExperience, resolveExperience } from '../services/storefront.service.js';
import { uploadToCloudinary, assertCloudinaryConfigured, safeCloudinaryUploadError, uploadsPausedError } from '../services/cloudinary.service.js';
import { PRESETS, lifecycle } from '../shared/storefront.mjs';
import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { providerFor } from '../config/storage.js';
import { mediaContext, storeUpload } from '../services/media.service.js';
import { tempDirectory } from '../services/mediaStorage.service.js';
import { assertDirectDeleteAllowed, executeDirectSoftDelete } from '../services/recordDeleteApproval.service.js';
import { diffAuditFields, recordDomainAudit } from '../services/auditDiff.service.js';
export const storefrontRouter = express.Router();
storefrontRouter.get('/experience', asyncHandler(async (req, res) => {
  const { scope = 'quick', device = 'desktop', category = '' } = req.query;
  if (!['quick', 'shop-all'].includes(scope) || !['mobile', 'desktop'].includes(device) || typeof category !== 'string' || category.length > 120) throw httpError(400, 'Invalid storefront scope');
  const data = await resolveExperience(scope, device, category);
  // No shared stale cache: publication/pause is visible on the next 30-second client refresh.
  res.set('Cache-Control', 'no-store'); res.set('ETag', `"${data.version}"`);
  return ok(res, data);
}));
export const storefrontAdminRouter = express.Router();
storefrontAdminRouter.use(protect, requireAdmin, marketingPermission);
storefrontAdminRouter.get('/presets', (_req, res) => ok(res, PRESETS));
storefrontAdminRouter.get('/', asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const query = { isDeleted: { $ne: true } };
  if (req.query.kind) { if (!['theme', 'campaign', 'section'].includes(req.query.kind)) throw httpError(400, 'Invalid kind'); query.kind = req.query.kind; }
  if (req.query.search) query.name = { $regex: String(req.query.search).slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  const rows = await Experience.find(query).select('+history').sort({ order: 1, updatedAt: -1 }).lean();
  const filtered = req.query.status ? rows.filter(r => lifecycle(r) === req.query.status) : rows;
  return paginated(res, filtered.slice(skip, skip + limit).map(adminDTO), { page, limit, total: filtered.length });
}));
// One record, fresh: the editor opens from this so it never saves against a stale list row.
storefrontAdminRouter.get('/:id', asyncHandler(async (req, res) => {
  if (!objectId(req.params.id)) throw httpError(400, 'Invalid configuration ID');
  const row = await Experience.findById(req.params.id).select('+history').lean();
  if (!row) throw httpError(404, 'Configuration not found');
  return ok(res, adminDTO(row));
}));
const STOREFRONT_AUDIT_FIELDS = ['kind', 'name', 'status', 'scope', 'device', 'priority', 'order', 'startAt', 'endAt', 'revision'];
storefrontAdminRouter.post('/', asyncHandler(async (req, res) => {
  const row = await saveExperience(null, req.body, req.user._id);
  await recordDomainAudit({
    req, module: 'marketing', action: 'marketing.storefront_created', recordType: 'storefront_experience',
    recordId: row._id, recordName: row.name, before: null, after: row, allowedFields: STOREFRONT_AUDIT_FIELDS,
    detail: `Created storefront ${row.kind} "${row.name}"`,
  });
  return created(res, adminDTO(row));
}));
storefrontAdminRouter.patch('/:id', asyncHandler(async (req, res) => {
  if (!objectId(req.params.id)) throw httpError(400, 'Invalid configuration ID');
  const before = await Experience.findById(req.params.id).select(STOREFRONT_AUDIT_FIELDS.join(' ')).lean();
  const row = await saveExperience(req.params.id, req.body, req.user._id);
  const diff = diffAuditFields(before, row, STOREFRONT_AUDIT_FIELDS);
  await recordDomainAudit({
    req, module: 'marketing', action: 'marketing.storefront_updated', recordType: 'storefront_experience',
    recordId: row._id, recordName: row.name, before: diff.before, after: diff.after,
    detail: `Updated storefront ${row.kind} "${row.name}"`,
  });
  return ok(res, adminDTO(row));
}));
storefrontAdminRouter.post('/:id/actions/:action', asyncHandler(async (req, res) => {
  if (!objectId(req.params.id)) throw httpError(400, 'Invalid configuration ID');
  const before = await Experience.findById(req.params.id).select(STOREFRONT_AUDIT_FIELDS.join(' ')).lean();
  try {
    const row = await transitionExperience(req.params.id, req.params.action, req.body.revision, req.user._id, req.body.draftRevision);
    const diff = diffAuditFields(before, row, STOREFRONT_AUDIT_FIELDS);
    await recordDomainAudit({
      req, module: 'marketing', action: `marketing.storefront_${String(req.params.action).replace(/-/g, '_')}`, recordType: 'storefront_experience',
      recordId: row._id, recordName: row.name, before: diff.before, after: diff.after,
      detail: `Storefront ${req.params.action} on "${row.name}"`,
    });
    return ok(res, adminDTO(row));
  } catch (err) {
    await recordDomainAudit({
      req, module: 'marketing', action: `marketing.storefront_${String(req.params.action).replace(/-/g, '_')}_failed`, recordType: 'storefront_experience',
      recordId: req.params.id, recordName: before?.name || String(req.params.id),
      before: before ? { status: before.status, revision: before.revision } : undefined,
      outcome: 'failed', status: err?.status || 500, errorMessage: err?.message,
      detail: `Failed storefront ${req.params.action} on ${before?.name || req.params.id}`,
    });
    throw err;
  }
}));
storefrontAdminRouter.delete('/:id', asyncHandler(async (req, res) => {
  if (!objectId(req.params.id)) throw httpError(400, 'Invalid configuration ID');
  const existing = await Experience.findById(req.params.id).select('name').lean();
  if (!existing) throw httpError(404, 'Configuration not found');
  const gate = await assertDirectDeleteAllowed({ recordType: 'storefront_experience', recordId: existing._id, req, recordName: existing.name });
  await executeDirectSoftDelete({ recordType: 'storefront_experience', recordId: existing._id, req, gate });
  return ok(res, { message: 'Moved to Recycle Bin', id: req.params.id });
}));
const mediaLimits = { fileSize: 15 * 1024 * 1024, files: 1 };
const mediaFilter = (_req, file, cb) => {
  const extensions = { 'image/jpeg': /\.jpe?g$/i, 'image/png': /\.png$/i, 'image/webp': /\.webp$/i, 'video/mp4': /\.mp4$/i, 'video/webm': /\.webm$/i };
  cb(extensions[file.mimetype]?.test(file.originalname) ? null : httpError(400, 'Use JPEG, PNG, WebP, MP4 or WebM with a matching extension'), true);
};
const upload = multer({ storage: multer.memoryStorage(), limits: mediaLimits, fileFilter: mediaFilter });
// Server storage: stream the upload to MEDIA_ROOT/temp instead of holding video in memory.
const diskUpload = multer({
  storage: multer.diskStorage({
    // multer does not create a destination returned by a function; create it (MEDIA_ROOT itself must already exist).
    destination: (_req, _file, cb) => { try { const dir = tempDirectory(); if (existsSync(path.dirname(dir))) mkdirSync(dir, { recursive: true, mode: 0o700 }); cb(null, dir); } catch (error) { cb(error); } },
    filename: (_req, _file, cb) => cb(null, `${randomUUID()}.upload`),
  }),
  limits: mediaLimits,
  fileFilter: mediaFilter,
});
const storefrontOnServer = () => providerFor('admin.storefront') === 'server';

// Images are re-encoded and videos validated (H.264 MP4, ≤15 s, ≤1280 px wide) by
// the central media service; there is no server-side transcoding.
const storeStorefrontMediaOnServer = async (req, res) => {
  const file = req.file; if (!file) throw httpError(400, 'Select a media file');
  try {
    const image = file.mimetype.startsWith('image/');
    if (image && file.size > 5 * 1024 * 1024) throw httpError(400, 'Images must be under 5 MB');
    const source = image ? { buffer: await readFile(file.path) } : { filePath: file.path, size: file.size };
    const { media, reference } = await storeUpload({ source, category: 'admin.storefront', ...mediaContext(req, file) });
    return created(res, image ? { url: reference, type: 'image' } : { url: reference, type: 'video', duration: media.durationSec });
  } finally {
    await unlink(file.path).catch(() => {});
  }
};

storefrontAdminRouter.post('/media', (req, res, next) => {
  if (providerFor('admin.storefront') === 'disabled') return next(uploadsPausedError());
  return (storefrontOnServer() ? diskUpload : upload).single('media')(req, res, next);
}, asyncHandler(async (req, res) => {
  if (storefrontOnServer()) return storeStorefrontMediaOnServer(req, res);
  const file = req.file; if (!file) throw httpError(400, 'Select a media file');
  if (file.mimetype.startsWith('image/')) {
    if (file.size > 5 * 1024 * 1024) throw httpError(400, 'Images must be under 5 MB');
    let data; try { data = await sharp(file.buffer, { limitInputPixels: 25000000 }).rotate().webp().toBuffer(); } catch { throw httpError(400, 'Invalid or oversized image'); }
    return created(res, { url: await uploadToCloudinary(data, 'storefront', { resource_type: 'image' }), type: 'image' });
  }
  const mp4 = file.buffer.subarray(4, 8).toString() === 'ftyp';
  const webm = file.buffer.subarray(0, 4).toString('hex') === '1a45dfa3';
  if (!(file.mimetype === 'video/mp4' ? mp4 : webm)) throw httpError(400, 'Video content does not match its file type');
  assertCloudinaryConfigured();
  const result = await new Promise((resolve, reject) => cloudinary.uploader.upload_stream({ folder: 'nhcone/storefront', resource_type: 'video', format: 'mp4', video_codec: 'h264', transformation: [{ duration: '15', width: 1280, crop: 'limit' }] }, (err, data) => err ? reject(safeCloudinaryUploadError(err, 'Video')) : resolve(data)).end(file.buffer));
  return created(res, { url: result.secure_url, type: 'video', duration: result.duration });
}));
