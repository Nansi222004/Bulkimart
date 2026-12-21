import { unlink } from 'node:fs/promises';
import mongoose from 'mongoose';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, created, httpError } from '../utils/response.js';
import Media from '../models/Media.js';
import TrainingVideo, { TRAINING_AUDIENCES } from '../models/TrainingVideo.js';
import User from '../models/User.js';
import Seller from '../models/Seller.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import { keyFromPublicUrl, mediaContext, removeByReference, storeUpload } from '../services/media.service.js';
import { assertDirectDeleteAllowed, executeDirectSoftDelete } from '../services/recordDeleteApproval.service.js';
import { diffAuditFields, recordDomainAudit } from '../services/auditDiff.service.js';

/**
 * Training videos ("how to use the app") for sellers and delivery partners.
 * Admin: upload an MP4 to our server or paste a YouTube link, then publish it for one audience.
 * Apps: GET /api/training/:audience lists the published ones for the signed-in seller or rider.
 */

export const TRAINING_VIDEO_CATEGORY = 'admin.trainingvideo';

/** YouTube video id from the link formats people paste (watch, youtu.be, shorts, embed, live), else ''. */
export function youtubeIdFrom(input) {
  const text = String(input || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
  let url;
  try { url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`); } catch { return ''; }
  const host = url.hostname.replace(/^(www\.|m\.|music\.)/, '');
  let id = '';
  if (host === 'youtu.be') id = url.pathname.split('/')[1] || '';
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = url.searchParams.get('v') || '';
    const [, kind, rest] = url.pathname.split('/');
    if (!id && ['shorts', 'embed', 'live', 'v'].includes(kind)) id = rest || '';
  }
  return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : '';
}

const view = (v) => ({
  _id: v._id,
  audience: v.audience,
  title: v.title,
  description: v.description || '',
  topic: v.topic || 'General',
  source: v.source,
  videoUrl: v.source === 'upload' ? v.videoUrl : '',
  youtubeId: v.source === 'youtube' ? v.youtubeId : '',
  // Opened in the YouTube app or the phone's video player.
  watchUrl: v.source === 'youtube' ? `https://www.youtube.com/watch?v=${v.youtubeId}` : v.videoUrl,
  thumbnailUrl: v.source === 'youtube' ? `https://img.youtube.com/vi/${v.youtubeId}/hqdefault.jpg` : '',
  durationSec: v.durationSec || null,
  sortOrder: v.sortOrder || 0,
  isPublished: v.isPublished !== false,
  required: v.required === true,
  updatedAt: v.updatedAt,
});

const text = (value, max, label, { required = false } = {}) => {
  if (value === undefined) return undefined;
  const s = String(value ?? '').trim();
  if (required && !s) throw httpError(400, `${label} is required`);
  if (s.length > max) throw httpError(400, `${label} must be ${max} characters or fewer`);
  return s;
};

/** Validated fields from an admin form. `existing` is the saved video when editing. */
async function fieldsFrom(body = {}, existing = null) {
  const out = {};
  const audience = body.audience ?? existing?.audience;
  if (!TRAINING_AUDIENCES.includes(audience)) throw httpError(400, 'Choose who the video is for: seller or delivery');
  out.audience = audience;
  const title = text(body.title, 120, 'Title', { required: !existing });
  if (title !== undefined) { if (!title) throw httpError(400, 'Title is required'); out.title = title; }
  const description = text(body.description, 1000, 'Description');
  if (description !== undefined) out.description = description;
  const topic = text(body.topic, 60, 'Topic');
  if (topic !== undefined) out.topic = topic || 'General';
  if (body.sortOrder !== undefined) {
    const n = Number(body.sortOrder);
    if (!Number.isFinite(n)) throw httpError(400, 'Order must be a number');
    out.sortOrder = Math.round(n);
  }
  if (body.isPublished !== undefined) out.isPublished = body.isPublished === true || body.isPublished === 'true';
  if (body.required !== undefined) out.required = body.required === true || body.required === 'true';

  const source = body.source ?? existing?.source;
  if (source === 'youtube') {
    const raw = body.youtubeUrl ?? body.youtubeId;
    if (raw !== undefined || !existing || existing.source !== 'youtube') {
      const id = youtubeIdFrom(raw);
      if (!id) throw httpError(400, 'Paste a valid YouTube video link');
      out.youtubeId = id;
    }
    out.source = 'youtube';
    out.videoUrl = '';
  } else if (source === 'upload') {
    const url = body.videoUrl !== undefined ? String(body.videoUrl || '').trim() : existing?.videoUrl;
    if (!url) throw httpError(400, 'Upload the training video first');
    if (url !== existing?.videoUrl) {
      // Only a training video this server stored is accepted, never an outside link.
      const key = keyFromPublicUrl(url);
      const media = key ? await Media.findOne({ storageKey: key }).select('category uploadStatus durationSec').lean() : null;
      if (!media || media.category !== TRAINING_VIDEO_CATEGORY || media.uploadStatus === 'deleted') {
        throw httpError(400, 'Upload the training video again — that video link was not found');
      }
      out.durationSec = media.durationSec;
    }
    out.source = 'upload';
    out.videoUrl = url;
    out.youtubeId = '';
  } else {
    throw httpError(400, 'Choose a video source: upload or YouTube');
  }
  return out;
}

const validId = (id) => { if (!mongoose.isValidObjectId(id)) throw httpError(404, 'Training video not found'); return id; };

// ---- Admin -------------------------------------------------------------------------------------

// POST /api/admin/training-videos/upload (multipart "video") -> { url, durationSec }
export const uploadTrainingVideo = asyncHandler(async (req, res) => {
  const file = req.file;
  if (!file?.path) throw httpError(400, 'Choose a video to upload');
  try {
    const { media, reference } = await storeUpload({ source: { filePath: file.path, size: file.size }, category: TRAINING_VIDEO_CATEGORY, ...mediaContext(req, file) });
    return created(res, { url: reference, durationSec: media.durationSec, sizeBytes: media.sizeBytes }, 'Video uploaded');
  } finally {
    await unlink(file.path).catch(() => {});
  }
});

// GET /api/admin/training-videos?audience=seller|delivery
export const adminListTrainingVideos = asyncHandler(async (req, res) => {
  const filter = { isDeleted: { $ne: true }, ...(TRAINING_AUDIENCES.includes(req.query.audience) ? { audience: req.query.audience } : {}) };
  const rows = await TrainingVideo.find(filter).sort({ audience: 1, topic: 1, sortOrder: 1, createdAt: 1 }).lean();
  return ok(res, rows.map(view));
});

// POST /api/admin/training-videos
export const createTrainingVideo = asyncHandler(async (req, res) => {
  const fields = await fieldsFrom(req.body);
  const row = await TrainingVideo.create({ ...fields, createdBy: req.user?._id });
  await recordDomainAudit({
    req, module: 'content', action: 'content.training_video_created', recordType: 'training_video',
    recordId: row._id, recordName: row.title,
    after: row, allowedFields: ['title', 'audience', 'topic', 'source', 'isPublished', 'required', 'sortOrder'],
    detail: `Created training video ${row.title}`,
  });
  return created(res, view(row), 'Training video saved');
});

// PATCH /api/admin/training-videos/:id
export const updateTrainingVideo = asyncHandler(async (req, res) => {
  const row = await TrainingVideo.findById(validId(req.params.id));
  if (!row) throw httpError(404, 'Training video not found');
  const beforeRow = row.toObject();
  const previousUrl = row.source === 'upload' ? row.videoUrl : '';
  Object.assign(row, await fieldsFrom(req.body, row));
  await row.save();
  const diff = diffAuditFields(beforeRow, row, ['title', 'audience', 'topic', 'source', 'isPublished', 'required', 'sortOrder']);
  await recordDomainAudit({
    req, module: 'content', action: 'content.training_video_updated', recordType: 'training_video',
    recordId: row._id, recordName: row.title,
    before: diff.before, after: diff.after,
    detail: `Updated training video ${row.title}`,
  });
  if (previousUrl && previousUrl !== row.videoUrl) await removeByReference(previousUrl).catch(() => {});
  return ok(res, view(row), 'Training video updated');
});

// DELETE /api/admin/training-videos/:id — also removes an uploaded file from our server.
export const deleteTrainingVideo = asyncHandler(async (req, res) => {
  const targetId = validId(req.params.id);
  const existing = await TrainingVideo.findById(targetId).select('title').lean();
  if (!existing) throw httpError(404, 'Training video not found');
  const gate = await assertDirectDeleteAllowed({ recordType: 'training_video', recordId: targetId, req, recordName: existing.title });
  await executeDirectSoftDelete({ recordType: 'training_video', recordId: targetId, req, gate });
  return ok(res, null, 'Training video moved to Recycle Bin');
});

// ---- Seller and rider apps ---------------------------------------------------------------------

/**
 * Compulsory training applies to sellers / riders who joined on or after this date (or are still registering):
 * accounts that were already working when it was introduced are not stopped. Override with TRAINING_COMPULSORY_FROM.
 */
export const TRAINING_COMPULSORY_FROM = new Date(process.env.TRAINING_COMPULSORY_FROM || '2026-12-14T00:00:00+05:30');
export const TRAINING_SKIP_MS = 24 * 60 * 60 * 1000; // "Skip for now" hides the training screen for a day

/**
 * The seller / rider profile behind this request, or throws 403. Applicants count too: the seller and delivery
 * roles are granted only on approval, and new accounts must be able to watch training while they register.
 */
async function trainingAccount(req, audience) {
  if (!TRAINING_AUDIENCES.includes(audience)) throw httpError(404, 'Not found');
  const roles = req.user?.roles || [];
  const other = audience === 'seller' ? 'delivery' : 'seller';
  const profile = audience === 'seller'
    ? await Seller.findOne({ userId: req.user._id }).select('createdAt status').lean()
    : await DeliveryPartner.findOne({ userId: req.user._id }).select('createdAt status').lean();
  // Signed in through this app (its token role), or already holding the role, or with a profile for it.
  const allowed = req.tokenRole !== other && (roles.includes(audience) || req.tokenRole === audience || Boolean(profile));
  if (!allowed) throw httpError(403, audience === 'seller' ? 'Seller account required' : 'Delivery account required');
  return profile;
}

/** Progress and whether the training screen must show now. */
async function trainingStatus(userId, audience, profile, videos) {
  const user = await User.findById(userId).select('+training').lean();
  const mine = user?.training?.[audience] || {};
  const watched = new Set((mine.watched || []).map(String));
  const required = videos.filter((v) => v.required);
  const watchedRequired = required.filter((v) => watched.has(String(v._id))).length;
  const complete = watchedRequired >= required.length;
  // New: still registering (no profile or not approved yet), or joined on/after the start date.
  const isNew = !profile || profile.status !== 'approved' || new Date(profile.createdAt) >= TRAINING_COMPULSORY_FROM;
  const skippedUntil = mine.skippedUntil && new Date(mine.skippedUntil) > new Date() ? mine.skippedUntil : null;
  return {
    compulsory: isNew && required.length > 0,
    required: required.length, watchedRequired, complete,
    skippedUntil, skips: mine.skips || 0,
    showGate: isNew && required.length > 0 && !complete && !skippedUntil,
    watched,
  };
}

const published = (audience) => TrainingVideo.find({ audience, isPublished: true, isDeleted: { $ne: true } }).sort({ required: -1, topic: 1, sortOrder: 1, createdAt: 1 }).lean();

// GET /api/training/:audience — published videos for the signed-in seller ('seller') or rider ('delivery'),
// compulsory ones first, each with whether this account watched it.
export const listTrainingVideos = asyncHandler(async (req, res) => {
  const { audience } = req.params;
  const profile = await trainingAccount(req, audience);
  const rows = await published(audience);
  const status = await trainingStatus(req.user._id, audience, profile, rows);
  return ok(res, rows.map((v) => ({ ...view(v), watched: status.watched.has(String(v._id)) })));
});

const statusView = ({ watched, ...s }) => s;

// GET /api/training/:audience/status — { compulsory, required, watchedRequired, complete, skippedUntil, showGate }.
export const getTrainingStatus = asyncHandler(async (req, res) => {
  const { audience } = req.params;
  const profile = await trainingAccount(req, audience);
  return ok(res, statusView(await trainingStatus(req.user._id, audience, profile, await published(audience))));
});

// POST /api/training/:audience/videos/:id/watched — the app calls this when a video has played to the end.
export const markTrainingWatched = asyncHandler(async (req, res) => {
  const { audience } = req.params;
  const profile = await trainingAccount(req, audience);
  const video = await TrainingVideo.findOne({ _id: validId(req.params.id), audience, isPublished: true }).select('_id').lean();
  if (!video) throw httpError(404, 'Training video not found');
  await User.updateOne({ _id: req.user._id }, { $addToSet: { [`training.${audience}.watched`]: video._id } });
  const status = await trainingStatus(req.user._id, audience, profile, await published(audience));
  if (status.complete && status.required) await User.updateOne({ _id: req.user._id, [`training.${audience}.completedAt`]: { $exists: false } }, { $set: { [`training.${audience}.completedAt`]: new Date() } });
  return ok(res, statusView(status), status.complete ? 'Training complete' : 'Video marked as watched');
});

// POST /api/training/:audience/skip — "Skip for now": the training screen comes back after a day.
export const skipTraining = asyncHandler(async (req, res) => {
  const { audience } = req.params;
  const profile = await trainingAccount(req, audience);
  await User.updateOne({ _id: req.user._id }, { $set: { [`training.${audience}.skippedUntil`]: new Date(Date.now() + TRAINING_SKIP_MS) }, $inc: { [`training.${audience}.skips`]: 1 } });
  return ok(res, statusView(await trainingStatus(req.user._id, audience, profile, await published(audience))), 'You can finish the training later');
});
