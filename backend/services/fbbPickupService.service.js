import FbbPickupServiceSetting from '../models/FbbPickupServiceSetting.js';
import { httpError } from '../utils/response.js';

/**
 * Bulkimart Pickup is the required inbound route for FBB stock and is always on. An admin can pause it temporarily
 * (Admin → FBB → Pickups) when pickups genuinely cannot run, for example no riders or a warehouse closure. There is
 * no environment-variable switch.
 *
 * A pause refuses only two seller actions: requesting a new stock pickup and buying an FBB subscription. Existing
 * pickups (scheduling, collection, cancelling), warehouse receiving, stock, orders, dispatch, delivery, returns,
 * payments already started and all history are untouched.
 */
const KEY = 'pickup_service';

const view = (doc) => ({
  paused: Boolean(doc?.paused),
  reason: doc?.paused ? (doc.reason || '') : '',
  pausedAt: doc?.paused ? doc.pausedAt || null : null,
  pausedBy: doc?.paused ? doc.pausedBy || null : null,
  updatedAt: doc?.updatedAt || null,
  history: (doc?.history || []).slice(-20).reverse(),
});

export const getPickupServiceState = async () => view(await FbbPickupServiceSetting.findOne({ key: KEY }).lean());

/** The text sellers see while pickups are paused. */
export const pickupPausedMessage = (state) => `Bulkimart Pickup is paused right now${state?.reason ? `: ${state.reason}` : ''}. Please try again later.`;

/** Throws 503 FBB_PICKUP_PAUSED while an admin has paused Bulkimart Pickup. */
export const requirePickupService = async () => {
  const state = await getPickupServiceState();
  if (state.paused) throw httpError(503, pickupPausedMessage(state), { code: 'FBB_PICKUP_PAUSED' });
  return state;
};

/** Admin pauses or resumes Bulkimart Pickup. A pause needs a reason; every change is kept in `history`. */
export const setPickupServicePause = async ({ paused, reason, adminId }) => {
  if (typeof paused !== 'boolean') throw httpError(400, 'Say whether Bulkimart Pickup should be paused (true) or running (false)');
  const note = String(reason ?? '').trim().slice(0, 300);
  if (paused && note.length < 5) throw httpError(400, 'Give a reason for the pause (at least 5 characters). Sellers will see it.');
  const now = new Date();
  const doc = await FbbPickupServiceSetting.findOneAndUpdate(
    { key: KEY },
    {
      $set: paused ? { paused: true, reason: note, pausedAt: now, pausedBy: adminId } : { paused: false },
      ...(paused ? {} : { $unset: { reason: '', pausedAt: '', pausedBy: '' } }),
      $push: { history: { $each: [{ at: now, paused, ...(note ? { reason: note } : {}), ...(adminId ? { adminId } : {}) }], $slice: -200 } },
    },
    { new: true, upsert: true, lean: true },
  );
  return view(doc);
};
