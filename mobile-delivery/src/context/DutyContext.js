import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useAuth } from './AuthContext';
import { useToast } from '../components/Toast';
import { showAlert } from '../components/AppDialog';
import * as deliveryApi from '../services/delivery.api';
import { connectRiderSocket, disconnectRiderSocket, onRiderEvent } from '../services/socket';
import { getCurrentPoint, watchPoint } from '../services/geo';
import { startDutyService, startTripLocation, stopDutyService, stopTripLocation, tripLocationRunning } from '../services/tripLocation';
import { registerPush } from '../services/push';
import { getUnreadCount } from '../services/notifications.api';
import { codDueRupees, validateCodCollection } from '../utils/money';
import { isLicenseExpired } from '../utils/riderDocuments';
import { OFFER_POLL_MS, PRESENCE_INTERVAL_MS, PROFILE_REFRESH_MS, RETURN_POLL_MS, TRIP_PING_MIN_MS } from '../config/env';

/**
 * Everything an approved rider does on duty, ported from the web DeliveryContext:
 * duty toggle, offers, the active delivery, return pickups, earnings and live location.
 *
 * Rules carried over from the web portal:
 *  - The server is the source of truth. The duty toggle shows what the server agreed to, an offer
 *    stays only while the server still lists it, and every stage change re-reads the delivery.
 *  - The socket makes things appear instantly; polling every few seconds corrects anything missed.
 *  - No money is calculated here. Balances and earnings are read from the server.
 * Mobile additions:
 *  - Polling, GPS and the socket pause when the app is in the background. The one exception is an active
 *    trip: a foreground service (services/tripLocation.js) keeps sharing the trip's position, with an
 *    ongoing notification, so the customer still sees the rider move while they navigate in Google Maps.
 *  - Every action has an in-flight guard, so a double tap sends one request.
 */
const DutyContext = createContext(null);
export const useDuty = () => {
  const ctx = useContext(DutyContext);
  if (!ctx) throw new Error('useDuty must be used inside DutyProvider');
  return ctx;
};

// Same value as backend/shared/deliveryCash.mjs RIDER_COD_CASH_LIMIT (the web dashboard imports it).
export const RIDER_COD_CASH_LIMIT = 2000;
const offerKey = (offer) => (offer ? String(offer.orderId || offer._id) : null);
// Rider steps a server from before the pickup-first flow does not know (see updateStage).
const OPTIONAL_STAGES = ['heading_to_store', 'in_transit'];

export function DutyProvider({ children }) {
  const { token, profile, refreshProfile } = useAuth();
  const toast = useToast();
  const approved = profile?.status === 'approved';

  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const [online, setOnline] = useState(Boolean(profile?.isAvailable));
  const [toggling, setToggling] = useState(false);
  const [offer, setOffer] = useState(null);
  const [activeOrder, setActiveOrder] = useState(null);
  // After a shop delivery: ask the rider to rate the customer (private). { kind:'order', id: deliveryId, label }.
  const [ratePrompt, setRatePrompt] = useState(null);
  const clearRatePrompt = useCallback(() => setRatePrompt(null), []);
  const [activeLoaded, setActiveLoaded] = useState(false);
  const [returnPickups, setReturnPickups] = useState({ pending: [], active: [], history: [] });
  const [returnOffer, setReturnOffer] = useState(null);
  const [parcelOffer, setParcelOffer] = useState(null); // a parcel booking carrying a live `offer`
  const [activeParcel, setActiveParcel] = useState(null); // parcel trip in progress: live location + home card
  const activeParcelId = activeParcel?._id ? String(activeParcel._id) : null;
  const closedParcelOffers = useRef(new Set());          // offer tokens answered or expired on this phone
  const [summary, setSummary] = useState(null);       // GET /earnings/summary data
  const [summaryError, setSummaryError] = useState('');
  const [presence, setPresence] = useState({ state: 'idle', message: '', updatedAt: null });
  const [tripSharing, setTripSharing] = useState({ on: false, error: '' });
  const [riderLocation, setRiderLocation] = useState(null);
  const busy = useRef(new Set());

  // Profile -> duty status. The server's isAvailable wins over anything tapped.
  useEffect(() => { setOnline(Boolean(profile?.isAvailable)); }, [profile?.isAvailable]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => setAppActive(next === 'active'));
    return () => sub.remove();
  }, []);

  /** Runs `fn` once at a time per key. A second tap while the first is running is ignored. */
  const guarded = useCallback(async (key, fn) => {
    if (busy.current.has(key)) return undefined;
    busy.current.add(key);
    try { return await fn(); } finally { busy.current.delete(key); }
  }, []);

  // ------------------------------------------------------------ reads
  const restoreActive = useCallback(async () => {
    if (!approved) return null;
    try {
      const active = await deliveryApi.getActiveDelivery();
      setActiveOrder(active);
      setActiveLoaded(true);
      return active;
    } catch {
      setActiveLoaded(true);
      return undefined; // offline: keep what is on screen
    }
  }, [approved]);

  const loadActiveParcel = useCallback(async () => {
    if (!approved) { setActiveParcel(null); return; }
    try { const b = await deliveryApi.getActiveParcel(); setActiveParcel(b?._id ? b : null); }
    catch { /* offline: keep sharing for the trip we know about */ }
  }, [approved]);

  const loadSummary = useCallback(async () => {
    if (!approved) return;
    try { setSummary(await deliveryApi.getEarningsSummary()); setSummaryError(''); }
    catch (e) { setSummaryError(e.message || 'Could not load earnings'); }
  }, [approved]);

  const checkOffers = useCallback(async () => {
    if (!approved || !online) return;
    try {
      const list = await deliveryApi.getPendingOffers();
      setOffer((curr) => {
        if (!list.length) return null;
        const still = curr && list.some((o) => offerKey(o) === offerKey(curr));
        return still ? curr : list[0];
      });
    } catch { /* keep the current offer; the next poll reconciles */ }
  }, [approved, online]);

  const checkParcelOffers = useCallback(async () => {
    if (!approved || !online) return;
    try {
      const open = (await deliveryApi.getParcelOffers()).filter((b) => !closedParcelOffers.current.has(b.offer.token));
      setParcelOffer((curr) => (curr && open.some((b) => b.offer.token === curr.offer.token) ? curr : open[0] || null));
    } catch { /* keep the current offer; the next poll reconciles */ }
  }, [approved, online]);

  const loadReturnPickups = useCallback(async () => {
    if (!approved) return;
    try {
      const data = await deliveryApi.getReturnPickups();
      setReturnPickups(data);
      setReturnOffer((curr) => {
        if (!online || !data.pending.length) return null;
        if (curr && data.pending.some((r) => String(r._id) === String(curr.returnId))) return curr;
        const first = data.pending[0];
        return {
          returnId: String(first._id), returnNumber: first.returnNumber, productName: first.productName, quantity: first.quantity,
          pickupAddress: first.orderId?.shippingAddress, dropAddress: first.sellerId?.storeDetails,
          sellerName: first.sellerId?.businessName || first.sellerId?.storeDetails?.name,
          pickupDistanceKm: first.pickupDistanceKm, routeDistanceKm: first.routeDistanceKm,
          // The pay, so a pop-up opened from the list shows it like one opened from the live socket ping.
          payout: first.payout,
        };
      });
    } catch { /* keep the last list */ }
  }, [approved, online]);

  // First load for an approved rider.
  useEffect(() => {
    if (!approved) { setActiveOrder(null); setActiveLoaded(true); return; }
    restoreActive();
    loadSummary();
    loadReturnPickups();
  }, [approved, restoreActive, loadSummary, loadReturnPickups]);

  // Push: an approved rider is reachable even off duty (same as the web portal).
  // Location is asked on first open too (right after the notification prompt), not only when going on duty,
  // so a fresh install shows both prompts. Both go through the permission queue, one dialog at a time.
  // A failed registration (network, Firebase not ready yet) is retried with growing gaps instead of being
  // dropped; before, one failure after signing out and back in left the rider with no push at all.
  const lastPushCheck = useRef(0);
  useEffect(() => {
    if (!approved) return undefined;
    let cancelled = false;
    let timer = null;
    const attempt = async (tries, ask) => {
      lastPushCheck.current = Date.now();
      const result = await registerPush({ askPermission: ask });
      if (cancelled || result.ok || result.reason === 'permission' || tries >= 6) return;
      timer = setTimeout(() => attempt(tries + 1, false), Math.min(60000, 5000 * 2 ** tries));
    };
    // Location is not asked here: Play requires the request in context (going on duty, a trip), after our disclosure.
    attempt(0, true);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [approved, profile?._id]);

  // Coming back to the app re-confirms this phone's registration (at most every 10 minutes), so a
  // registration lost on the server is repaired without the rider having to sign out and in again.
  useEffect(() => {
    if (!approved || !appActive) return;
    if (Date.now() - lastPushCheck.current < 10 * 60 * 1000) return;
    lastPushCheck.current = Date.now();
    registerPush({ askPermission: false });
  }, [approved, appActive]);

  // ------------------------------------------------------------ live: socket + polling (foreground only)
  useEffect(() => {
    if (!approved || !token || !appActive) return undefined;
    connectRiderSocket(token);
    const offs = [
      onRiderEvent('rider_ping', (order) => { if (order) setOffer((curr) => (curr && offerKey(curr) === offerKey(order) ? curr : order)); }),
      onRiderEvent('ping_cancelled', () => setOffer(null)),
      onRiderEvent('delivery_assigned', () => { setOffer(null); restoreActive(); }),
      onRiderEvent('return_pickup_ping', (incoming) => setReturnOffer((curr) => (curr && String(curr.returnId) === String(incoming?.returnId) ? curr : incoming))),
      onRiderEvent('notification_new', (n) => {
        if (['COD_CASH_SETTLED', 'PAYOUT_COMPLETED', 'PAYOUT_REJECTED'].includes(n?.event)) { refreshProfile(); loadSummary(); }
        if (n?.event === 'PARCEL_OFFER' || n?.event === 'PARCEL_UPDATED') { checkParcelOffers(); loadActiveParcel(); }
      }),
      onRiderEvent('rider_rating_updated', () => refreshProfile()),
      onRiderEvent('connect', () => { checkOffers(); checkParcelOffers(); restoreActive(); loadActiveParcel(); }),
    ];
    return () => offs.forEach((off) => off());
  }, [approved, token, appActive, restoreActive, refreshProfile, loadSummary, checkOffers, checkParcelOffers, loadActiveParcel]);

  // A parcel trip starts or ends from screens and pushes; this poll is the safety net.
  useEffect(() => {
    if (!approved || !appActive) return undefined;
    loadActiveParcel();
    const t = setInterval(loadActiveParcel, 30000);
    return () => clearInterval(t);
  }, [approved, appActive, loadActiveParcel]);

  // No live connection in the background; push notifications reach the rider instead.
  useEffect(() => { if (!appActive || !approved) disconnectRiderSocket(); }, [appActive, approved]);

  useEffect(() => {
    if (!online) { setOffer(null); setReturnOffer(null); setParcelOffer(null); return undefined; }
    if (!appActive) return undefined;
    checkOffers();
    checkParcelOffers();
    const a = setInterval(checkOffers, OFFER_POLL_MS);
    const b = setInterval(loadReturnPickups, RETURN_POLL_MS);
    const c = setInterval(checkParcelOffers, OFFER_POLL_MS);
    loadReturnPickups();
    return () => { clearInterval(a); clearInterval(b); clearInterval(c); };
  }, [online, appActive, checkOffers, loadReturnPickups, checkParcelOffers]);

  useEffect(() => {
    if (!approved || !appActive) return undefined;
    const t = setInterval(() => { refreshProfile(); }, PROFILE_REFRESH_MS);
    return () => clearInterval(t);
  }, [approved, appActive, refreshProfile]);

  // Coming back to the foreground: catch up immediately.
  useEffect(() => {
    if (appActive && approved) { refreshProfile(); restoreActive(); loadSummary(); }
  }, [appActive, approved, refreshProfile, restoreActive, loadSummary]);

  // ------------------------------------------------------------ unread notifications (header bell)
  const [unreadCount, setUnreadCount] = useState(0);
  const loadUnread = useCallback(async () => {
    if (!approved) return;
    try {
      const body = await getUnreadCount();
      const n = Number(body?.data?.count ?? body?.data?.unreadCount ?? body?.count);
      if (Number.isFinite(n)) setUnreadCount(n);
    } catch { /* keep the last count */ }
  }, [approved]);
  useEffect(() => {
    if (!approved || !appActive) return undefined;
    loadUnread();
    const t = setInterval(loadUnread, PROFILE_REFRESH_MS);
    const off = onRiderEvent('notification_new', loadUnread);
    return () => { clearInterval(t); off(); };
  }, [approved, appActive, loadUnread]);

  // ------------------------------------------------------------ presence heartbeat while on duty (foreground only)
  // Fully automatic: a fix is sent when duty starts, every minute after, and whenever the app comes back
  // to the foreground. The permission prompt is shown only on the first attempt of each duty session,
  // so a rider who said "not now" is not asked again every minute.
  const presenceAsked = useRef(false);
  const presenceLive = useRef(false); // off duty or in the background: a late GPS fix is dropped
  const sendPresenceNow = useCallback(async () => {
    setPresence((p) => ({ ...p, state: 'updating' }));
    const ask = !presenceAsked.current;
    presenceAsked.current = true;
    const fix = await getCurrentPoint({ ask });
    if (!presenceLive.current) return;
    if (!fix.ok) { setPresence((p) => ({ ...p, state: 'error', message: fix.message })); return; }
    try {
      await deliveryApi.sendPresence({ lat: fix.point.lat, lng: fix.point.lng, source: 'gps' });
      if (!presenceLive.current) return;
      setRiderLocation({ lat: fix.point.lat, lng: fix.point.lng });
      setPresence({ state: 'ok', message: '', updatedAt: Date.now() });
    } catch {
      if (presenceLive.current) setPresence((p) => ({ ...p, state: 'error', message: 'Live location could not update. Check your connection.' }));
    }
  }, []);

  useEffect(() => {
    if (!online) presenceAsked.current = false;
    if (!online || !approved || !appActive) { setPresence((p) => ({ ...p, state: 'idle' })); return undefined; }
    presenceLive.current = true;
    sendPresenceNow();
    const t = setInterval(sendPresenceNow, PRESENCE_INTERVAL_MS);
    return () => { presenceLive.current = false; clearInterval(t); };
  }, [online, approved, appActive, sendPresenceNow]);

  // ------------------------------------------------------------ on-duty background service
  // While on duty: an ongoing "You're on duty" notification, location every minute with the app minimised, the
  // floating bubble, and new offers opening the app by themselves (android/.../location + duty). Started (again)
  // whenever the app is on screen, as Android requires; stopped when the rider goes off duty or signs out.
  // Nothing is stopped before the profile has loaded, so opening the app does not blink the service off and on.
  const profileLoaded = Boolean(profile);
  useEffect(() => {
    if (!token) { stopDutyService(); return; }
    if (!profileLoaded) return;
    if (!online || !approved) { stopDutyService(); return; }
    if (appActive) startDutyService({ token });
  }, [token, profileLoaded, online, approved, appActive]);

  // ------------------------------------------------------------ live trip location (forward first, else a return pickup)
  const activeReturn = returnPickups.active.find((r) => ['ASSIGNED', 'PICKED_UP'].includes(r.pickup?.status));
  const tripTarget = activeOrder?.orderId ? { kind: 'order', id: String(activeOrder.orderId) }
    : activeReturn ? { kind: 'return', id: String(activeReturn._id) }
    : activeParcelId ? { kind: 'parcel', id: activeParcelId } : null;
  const tripKey = tripTarget ? `${tripTarget.kind}:${tripTarget.id}` : null;

  // The background service runs from the moment a trip is open on screen until the trip ends (or the rider
  // signs out). Leaving the app does not stop it; that is its purpose.
  useEffect(() => { if (!tripKey || !token) stopTripLocation(); }, [tripKey, token]);

  useEffect(() => {
    if (!tripKey || !appActive) { setTripSharing({ on: false, error: '' }); return undefined; }
    const [kind, targetId] = tripKey.split(':');
    let stopped = false, stop = null, lastSent = 0, inBackgroundService = false;
    (async () => {
      const first = await getCurrentPoint({ ask: true });
      if (stopped) return;
      if (!first.ok) { setTripSharing({ on: false, error: first.message }); return; }
      setTripSharing({ on: true, error: '' });
      // Started (or switched to this trip) only while the app is on screen, as Android requires. When it runs,
      // it does the sending, here and in the background; this screen only shows the rider's own position.
      if (token) inBackgroundService = await startTripLocation({ kind, tripId: targetId, token });
      if (stopped) return;
      if (inBackgroundService) setTripSharing({ on: true, background: true, error: '' });
      stop = watchPoint(async (point) => {
        setRiderLocation({ lat: point.lat, lng: point.lng });
        const now = Date.now();
        if (now - lastSent < TRIP_PING_MIN_MS) return;
        lastSent = now;
        // The service stops itself when the server says the trip is over; then this screen sends instead.
        if (inBackgroundService && await tripLocationRunning()) return;
        try {
          if (kind === 'order') await deliveryApi.sendTripLocation(targetId, { lat: point.lat, lng: point.lng, accuracy: point.accuracy, source: 'gps' });
          else if (kind === 'parcel') await deliveryApi.sendParcelLocation(targetId, { lat: point.lat, lng: point.lng, accuracy: point.accuracy, source: 'gps' });
          else await deliveryApi.sendReturnLocation(targetId, { lat: point.lat, lng: point.lng });
        } catch { /* a dropped ping is not worth interrupting a delivery; the next movement sends a fresh one */ }
      }, (message) => setTripSharing({ on: false, error: message }));
    })();
    return () => { stopped = true; stop?.(); };
  }, [tripKey, appActive, token]);

  // ------------------------------------------------------------ duty toggle
  const licenseExpired = isLicenseExpired(profile);
  const codOutstanding = Number(profile?.finance?.reportedCodOutstanding) || 0;
  const codBlocked = codOutstanding >= RIDER_COD_CASH_LIMIT;

  const setDuty = useCallback((wantOnline) => guarded('duty', async () => {
    if (wantOnline && licenseExpired) { toast.show('Your driving licence has expired. Update it before going online.', 'error'); return false; }
    if (wantOnline && codBlocked) { toast.show('Your COD cash limit is reached. Hand over the cash to go online.', 'error'); return false; }
    setToggling(true);
    try {
      let coords;
      if (wantOnline) {
        const fix = await getCurrentPoint({ ask: true, timeout: 8000 });
        if (fix.ok) coords = { lat: fix.point.lat, lng: fix.point.lng };
      }
      const body = await deliveryApi.setAvailability(wantOnline, coords);
      setOnline(Boolean(body?.data?.isAvailable));
      toast.show(body?.message || (body?.data?.isAvailable ? 'You are online.' : 'You are offline.'), 'success');
      refreshProfile();
      return true;
    } catch (e) {
      toast.show(e.message || 'Could not change your duty status', 'error');
      if (e.code === 'RIDER_SUSPENDED') { setOnline(false); refreshProfile(); } // shows the suspension on Duty
      return false;
    } finally {
      setToggling(false);
    }
  }), [guarded, licenseExpired, codBlocked, toast, refreshProfile]);

  // ------------------------------------------------------------ offers
  const acceptOffer = useCallback((o) => guarded('offer', async () => {
    const orderId = offerKey(o);
    try {
      await deliveryApi.acceptOffer(orderId);
    } catch (e) {
      if (!e.status) {
        // No answer: the server may or may not have given the order to this rider. Ask it; otherwise keep the offer.
        const now = await restoreActive();
        if (now && String(now.orderId) === String(orderId)) { setOffer(null); toast.show('Order accepted. Head to the store.', 'success'); return true; }
        toast.show(e.message || 'No connection. Check your internet and accept again.', 'error');
        return false;
      }
      setOffer(null); // a refused offer is stale; it comes off the screen
      toast.show(e.message || 'This order is no longer available.', 'error');
      return false;
    }
    setOffer(null);
    const active = await restoreActive();
    if (active === undefined) setActiveOrder({ ...o, orderId, step: 'pickup', stage: 'accepted', otpSent: false, items: o.items || [] });
    toast.show('Order accepted. Head to the store.', 'success');
    return true;
  }), [guarded, restoreActive, toast]);

  const declineOffer = useCallback((o) => guarded('offer', async () => {
    try { await deliveryApi.declineOffer(offerKey(o)); toast.show('Order declined.'); setOffer(null); }
    catch (e) {
      if (e.status) { setOffer(null); toast.show(e.message || 'This offer is no longer available.'); }
      else toast.show(e.message, 'error'); // network: keep it, the server never heard
    }
  }), [guarded, toast]);

  const expireOffer = useCallback((o) => guarded('offer', async () => {
    try { await deliveryApi.expireOffer(offerKey(o)); setOffer(null); }
    catch (e) { if (e.status) setOffer(null); } // network: leave it for the next poll to reconcile
  }), [guarded]);

  // ------------------------------------------------------------ parcel offers
  // The server's `offer.expiresAt` is the deadline; an expired offer just closes (the server moves it on).
  const closeParcelOffer = useCallback((b) => {
    if (b?.offer?.token) closedParcelOffers.current.add(b.offer.token);
    setParcelOffer(null);
    checkParcelOffers(); // another offer may be waiting
  }, [checkParcelOffers]);

  const respondParcel = useCallback((b, action) => guarded('parcel-offer', async () => {
    try {
      await deliveryApi.respondParcelOffer(b, action);
      closeParcelOffer(b);
      toast.show(action === 'accept' ? 'Parcel assigned to you. Open it for pickup details.' : 'Parcel offer declined.', 'success');
      return true;
    } catch (e) {
      if (e.status) { closeParcelOffer(b); toast.show(e.status === 409 || e.status === 404 ? 'This parcel is no longer available.' : (e.message || 'Could not answer this offer.'), 'error'); }
      else toast.show(e.message || 'No connection. Try again.', 'error'); // network: keep it, the server never heard
      return false;
    }
  }), [guarded, closeParcelOffer, toast]);
  const acceptParcel = useCallback((b) => respondParcel(b, 'accept'), [respondParcel]);
  const declineParcel = useCallback((b) => respondParcel(b, 'reject'), [respondParcel]);

  // ------------------------------------------------------------ active delivery
  const afterStage = useCallback(async (patch) => {
    const fresh = await restoreActive();
    if (fresh === undefined) setActiveOrder((prev) => (prev ? { ...prev, ...patch } : prev));
  }, [restoreActive]);

  const updateStage = useCallback((status, message) => guarded('stage', async () => {
    if (!activeOrder) return false;
    try {
      await deliveryApi.updateStage(activeOrder.orderId, status);
      await afterStage({ stage: status, ...(status === 'picked_up' ? { step: 'transit' } : {}) });
      toast.show(message, 'success');
      return true;
    } catch (e) {
      // "Start picking" / "Start delivery" are unknown to a server from before this flow (it answers
      // 400). They only decide which button shows next, so the app moves on by itself there.
      if (e.status === 400 && OPTIONAL_STAGES.includes(status)) {
        setActiveOrder((prev) => (prev ? { ...prev, stage: status } : prev));
        toast.show(message, 'success');
        return true;
      }
      toast.show(e.message || 'Could not update the delivery', 'error');
      if (e.status === 409) restoreActive();
      return false;
    }
  }), [guarded, activeOrder, afterStage, toast, restoreActive]);

  // Rider steps: Start picking -> (Go to pickup) -> Reached pickup -> Order picked -> Start delivery -> (Go for delivery) -> Reached.
  const startPicking = useCallback(() => updateStage('heading_to_store', 'Picking started. Tap Go to pickup for directions.'), [updateStage]);
  const markArrivedAtStore = useCallback(() => updateStage('arrived_at_store', 'Marked as arrived. Check the items and pick the order.'), [updateStage]);
  const confirmPickup = useCallback(() => updateStage('picked_up', 'Order picked. Tap Start delivery when you are ready to leave.'), [updateStage]);
  const startDelivery = useCallback(() => updateStage('in_transit', 'Delivery started. Tap Go for delivery for directions.'), [updateStage]);
  const markArrivedAtCustomer = useCallback(() => updateStage('arrived_at_customer', 'Marked as arrived. Ask the customer for their code.'), [updateStage]);

  const sendDeliveryCode = useCallback(() => guarded('otp-send', async () => {
    if (!activeOrder) return false;
    try {
      const body = await deliveryApi.requestDeliveryOtp(activeOrder.orderId);
      await afterStage({ otpSent: true });
      toast.show(body?.message || 'Code sent to the customer. Ask them for it.', 'success');
      return true;
    } catch (e) { toast.show(e.message || 'Could not send the code', 'error'); return false; }
  }), [guarded, activeOrder, afterStage, toast]);

  /**
   * Verify the customer's code and complete. For COD the typed cash must equal the server's
   * rounded `codAmount` exactly; the request is not sent otherwise.
   * Returns { ok, message?, codWarning? }.
   */
  // paidByUpi: the customer already paid by UPI QR (confirmed by the server), so no cash amount is sent.
  const completeDelivery = useCallback((otp, cashText, { paidByUpi = false } = {}) => guarded('otp-verify', async () => {
    if (!activeOrder) return { ok: false };
    if (!/^\d{4}$/.test(String(otp || ''))) return { ok: false, message: 'Enter the 4-digit code from the customer.' };
    let codCollected;
    if (activeOrder.paymentMethod === 'COD' && !paidByUpi) {
      const check = validateCodCollection(cashText, codDueRupees(activeOrder));
      if (!check.ok) return { ok: false, message: check.message };
      codCollected = check.amount;
    }
    try {
      const body = await deliveryApi.verifyDeliveryOtp(activeOrder.orderId, otp, codCollected);
      const d = body?.data || {};
      if (d.deliveryId) setRatePrompt({ kind: 'order', id: String(d.deliveryId), label: activeOrder.orderNo || '' });
      setActiveOrder(null);
      refreshProfile();
      loadSummary();
      const earned = Number(d.earnings);
      const message = d.earningStatus === 'reconciliation_required' ? 'Delivered. Earnings are awaiting rate and distance checks.'
        : Number.isFinite(earned) ? `Delivered. Earned ₹${earned}.` : 'Delivered. Check Earnings for the payment.';
      toast.show(message, 'success');
      const codWarning = d.codCollection?.recorded === false
        ? `Delivered, but the cash amount was not saved: ${d.codCollection.message}. Report it from the Cash screen.` : null;
      // The delivery screen closes as soon as the order completes, so this waits in a dialog the rider must dismiss.
      if (codWarning) showAlert('Cash amount not saved', codWarning);
      return { ok: true, codWarning };
    } catch (e) {
      if (!e.status) {
        // No answer: the delivery may or may not have completed. Completion is idempotent on the server,
        // so re-reading is safe and retrying never double-credits.
        const now = await restoreActive();
        if (now === null) { refreshProfile(); loadSummary(); return { ok: true, message: 'The server shows this delivery as complete.' }; }
        return { ok: false, message: 'No confirmation from the server. Check your connection, then try again — a repeat will not complete the order twice.' };
      }
      if (e.status === 409) restoreActive();
      return { ok: false, message: e.message || 'Code could not be verified' };
    }
  }), [guarded, activeOrder, refreshProfile, loadSummary, restoreActive, toast]);

  const cancelActive = useCallback((reason) => guarded('cancel', async () => {
    if (!activeOrder) return false;
    try {
      const body = await deliveryApi.cancelDelivery(activeOrder.orderId, reason);
      setActiveOrder(null);
      // The server says whether this one was free, charged or sent for review.
      toast.show(body?.message || 'Delivery cancelled.', body?.data?.charge?.status === 'charged' ? 'error' : undefined);
      refreshProfile();
      return true;
    } catch (e) {
      toast.show(e.message || 'Could not cancel this delivery.', 'error');
      if (e.status) restoreActive();
      return false;
    }
  }), [guarded, activeOrder, toast, refreshProfile, restoreActive]);

  // ------------------------------------------------------------ return pickups
  const returnAction = useCallback((key, fn, okMessage) => guarded(key, async () => {
    try {
      const body = await fn();
      if (okMessage) toast.show(body?.message || okMessage, 'success');
      return { ok: true, body };
    } catch (e) {
      toast.show(e.message || 'Could not update the return pickup', 'error');
      return { ok: false, message: e.message, status: e.status };
    } finally {
      loadReturnPickups();
    }
  }), [guarded, toast, loadReturnPickups]);

  const acceptReturn = useCallback(async (returnId) => {
    const r = await returnAction(`ret:${returnId}`, () => deliveryApi.acceptReturnPickup(returnId), 'Pickup accepted');
    setReturnOffer(null);
    return r;
  }, [returnAction]);
  const declineReturn = useCallback(async (returnId) => {
    const r = await returnAction(`ret:${returnId}`, () => deliveryApi.declineReturnPickup(returnId), 'Pickup declined');
    if (r?.ok || r?.status) setReturnOffer(null);
    return r;
  }, [returnAction]);
  const expireReturn = useCallback(async (returnId) => {
    try { await deliveryApi.expireReturnPickup(returnId); } catch { /* best effort */ }
    setReturnOffer(null);
    loadReturnPickups();
  }, [loadReturnPickups]);
  const sendReturnCode = useCallback((returnId) => returnAction(`retotp:${returnId}`, () => deliveryApi.requestReturnOtp(returnId), 'Pickup code sent to the customer'), [returnAction]);
  const confirmReturnPickup = useCallback(async (returnId, otp) => {
    if (!/^\d{4}$/.test(String(otp || ''))) { toast.show('Enter the 4-digit pickup code.', 'error'); return { ok: false }; }
    const r = await returnAction(`retverify:${returnId}`, () => deliveryApi.verifyReturnOtp(returnId, otp), 'Pickup confirmed');
    if (r?.ok) loadSummary();
    return r;
  }, [returnAction, toast, loadSummary]);

  const value = useMemo(() => ({
    approved, online, toggling, setDuty, licenseExpired, codOutstanding, codBlocked, codLimit: RIDER_COD_CASH_LIMIT,
    offer, acceptOffer, declineOffer, expireOffer,
    activeOrder, activeLoaded, restoreActive, startPicking, markArrivedAtStore, confirmPickup, startDelivery, markArrivedAtCustomer, sendDeliveryCode, completeDelivery, cancelActive,
    returnPickups, loadReturnPickups, returnOffer, acceptReturn, declineReturn, expireReturn, sendReturnCode, confirmReturnPickup,
    parcelOffer, checkParcelOffers, acceptParcel, declineParcel, closeParcelOffer, activeParcel, loadActiveParcel,
    summary, summaryError, loadSummary,
    presence, tripSharing, riderLocation, unreadCount, loadUnread, ratePrompt, clearRatePrompt,
  }), [approved, online, toggling, setDuty, licenseExpired, codOutstanding, codBlocked, offer, acceptOffer, declineOffer, expireOffer,
    activeOrder, activeLoaded, restoreActive, startPicking, markArrivedAtStore, confirmPickup, startDelivery, markArrivedAtCustomer, sendDeliveryCode, completeDelivery, cancelActive,
    returnPickups, loadReturnPickups, returnOffer, acceptReturn, declineReturn, expireReturn, sendReturnCode, confirmReturnPickup,
    parcelOffer, checkParcelOffers, acceptParcel, declineParcel, closeParcelOffer, activeParcel, loadActiveParcel,
    summary, summaryError, loadSummary, presence, tripSharing, riderLocation, unreadCount, loadUnread, ratePrompt, clearRatePrompt]);

  return <DutyContext.Provider value={value}>{children}</DutyContext.Provider>;
}
