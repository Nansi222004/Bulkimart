import { api } from './apiClient';

/**
 * Training videos for deliverys (admin panel → Training & Coaching Videos), backend training.controller.js.
 * Compulsory videos must be watched to the end by new deliverys; "Skip for now" hides the training screen for a day.
 */
const AUDIENCE = 'delivery';
const data = (body) => {
  if (!body?.success) throw new Error(body?.message || 'Training videos are not available right now.');
  return body.data;
};

// GET /api/training/delivery → [{ _id, title, description, topic, source, videoUrl, youtubeId, watchUrl, thumbnailUrl, durationSec, required, watched }]
export const getTrainingVideos = async () => (await api.get(`/api/training/${AUDIENCE}`).then(data)) || [];
// GET /api/training/delivery/status → { compulsory, required, watchedRequired, complete, skippedUntil, showGate }
export const getTrainingStatus = () => api.get(`/api/training/${AUDIENCE}/status`).then(data);
// POST …/videos/:id/watched — called when a video has played to the end. Returns the new status.
export const markTrainingWatched = (videoId) => api.post(`/api/training/${AUDIENCE}/videos/${encodeURIComponent(videoId)}/watched`, {}).then(data);
// POST …/skip — "Skip for now". Returns the new status.
export const skipTraining = () => api.post(`/api/training/${AUDIENCE}/skip`, {}).then(data);
