// Port of components/parcels/ParcelDelivery.jsx (ParcelCustomerEntry + ParcelDelivery), route /parcel-delivery.
// Web paths → params: /parcel-delivery[/book] → view=book · /history → view=history · /track/:id → view=track&id=.
// Tracking and history stay live: parcel notifications, a 10 s poll, app foreground and socket reconnect.
import React, { useEffect, useRef, useState } from 'react';
import { AppState, Modal, Pressable, RefreshControl, ScrollView, Share, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft, Headset, Package, Share2 } from 'lucide-react-native';
import { useSession } from '../context/SessionContext';
import { useUser } from '../context/UserContext';
import { useAppTheme } from '../theme/ThemeContext';
import { boundedFetch } from '../api/client';
import { openRazorpayCheckout } from '../lib/razorpay';
import { socket } from '../lib/socket';
import { on, EVENTS } from '../lib/events';
import { CustomerPage } from '../components/Shell';
import { Spinner, Text, TextInput } from '../components/ui';
import { newIdempotencyKey } from '../components/services/ServicePayment';
import { parcelBookingReady } from '../components/services/ServiceEntries';
import { PBtn, PCard, PSheet, parcelTint, ParcelBookingFlow, ParcelCustomerStatus, ParcelMap, ParcelOrderCard, latestRiderPoint } from '../components/parcels/ParcelUI';
import { bookAgainDraft, parcelCustomerStatus, parcelHeaders, parcelMoney, parcelRequest } from '../components/parcels/parcelLogic';
import { loadParcelCatalogue, savedParcelCatalogue } from '../components/parcels/parcelCatalogue';
import useParcelServiceName from '../components/parcels/useParcelServiceName';
import { ParcelCustomerCharges } from '../components/parcels/ParcelCharges';
import { session } from '../lib/storage';
import { runRefresh, useRefreshHandler } from '../lib/refresh';
import { feedback } from '../lib/feedback';

export const PARCEL_CANCEL_REASONS = ['Driver was not allocated', 'Changed my mind', 'My reason is not listed'];

const ID = /^[a-f\d]{24}$/i;

// Opens as its own page like Legal Services: a theme-coloured title bar with Back, no storefront header/search.
// `refreshable`: only pages that register their own reload (Track, History) get pull-to-refresh. Elsewhere a pull
// would run the screen underneath's handler, and reloading the booking page would discard the form.
function Shell({ children, refreshable = false }) {
  const theme = useAppTheme();
  const router = useRouter();
  const { setActiveNav } = useUser();
  const insets = useSafeAreaInsets();
  const { view } = useLocalSearchParams();
  // Follows the admin's service name (Parcel → e.g. "Book Bulkimart Move"); the default wording stays for "Parcel".
  const serviceNames = useParcelServiceName();
  const renamed = serviceNames.name && serviceNames.name !== 'Parcel';
  const title = view === 'history' ? 'Delivery History' : view === 'track' ? (renamed ? `Track ${serviceNames.shortName || serviceNames.name}` : 'Track Parcel') : (renamed ? `Book ${serviceNames.name}` : 'Send a Parcel');
  const back = () => (router.canGoBack() ? router.back() : setActiveNav('home'));
  const [pulling, setPulling] = useState(false);
  // Pull down to refresh (as on Home) runs the open page's reload; no Refresh buttons.
  const onPull = async () => { setPulling(true); try { await runRefresh(); } finally { setPulling(false); } };
  return <CustomerPage headerColor={theme.header} nav={false}>
    <View style={[styles.appbar, { backgroundColor: theme.header }]}>
      <Pressable onPress={back} accessibilityRole="button" accessibilityLabel="Back" hitSlop={10} style={styles.backBtn}><ArrowLeft size={24} color={theme.headerText || '#fff'} /></Pressable>
      <Text accessibilityRole="header" numberOfLines={1} style={[styles.appbarTitle, { color: theme.headerText || '#fff' }]}>{title}</Text>
    </View>
    {/* scrollsChildToFocus off: tapping the native map moved focus and Android scrolled the page to the top. */}
    <ScrollView keyboardShouldPersistTaps="handled" scrollsChildToFocus={false} style={{ backgroundColor: '#f6f8fb' }} contentContainerStyle={{ paddingTop: 16, paddingHorizontal: 12, paddingBottom: 24 + insets.bottom, flexGrow: 1 }}
      refreshControl={refreshable ? <RefreshControl refreshing={pulling} onRefresh={onPull} colors={[theme.action]} /> : undefined}>
      {children}
    </ScrollView>
  </CustomerPage>;
}

const styles = StyleSheet.create({
  appbar: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 12 },
  backBtn: { padding: 6 },
  appbarTitle: { flex: 1, fontSize: 18, fontWeight: '800' },
});

export default function ParcelDeliveryScreen() {
  const theme = useAppTheme();
  const sessionState = useSession();
  const { setActiveNav } = useUser();
  if (sessionState.verified) return <ParcelDelivery />;
  return <Shell>
    <PCard style={{ borderTopWidth: 3, borderTopColor: '#ff8500' }}>
      <Text style={{ fontSize: 18, fontWeight: '700', marginBottom: 10 }}>Sign in to send a parcel</Text>
      <Text style={{ marginBottom: 12 }}>Sign in to book a parcel or view your private delivery history.</Text>
      {sessionState.loading ? <Spinner /> : <PBtn title="Sign in to Bulkimart" style={{ backgroundColor: theme.action, borderColor: theme.action }} onPress={() => setActiveNav('account')} />}
    </PCard>
  </Shell>;
}

function ParcelDelivery() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams();
  const sessionState = useSession();
  const { setActiveNav } = useUser();
  const view = String(params.view || 'book');
  // ?type=<code>: the booking type chosen on the Parcel page (Home Shifting …); blank = Send Parcel.
  const bookingType = String(params.type || '');
  const track = view === 'track' && ID.test(String(params.id || '')) ? String(params.id) : null;
  const history = view === 'history';
  const invalid = !track && !history && view !== 'book';
  const [justBooked, setJustBooked] = useState(false);
  const [checkoutActive, setCheckoutActive] = useState(false);
  const [flags, setFlags] = useState({}), [policy, setPolicy] = useState(null), [addresses, setAddresses] = useState([]), [booking, setBooking] = useState(null);
  const [rows, setRows] = useState([]), [page, setPage] = useState(1), [meta, setMeta] = useState({}), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [revision, refresh] = useState(0);
  const [readError, setReadError] = useState(''), [loadedKey, setLoadedKey] = useState(''), [addressRev, setAddressRev] = useState(0);
  const [cancelOpen, setCancelOpen] = useState(false), [cancelChoice, setCancelChoice] = useState(''), [cancelComment, setCancelComment] = useState(''), [cancelResult, setCancelResult] = useState('');
  const lock = useRef(false), paymentKey = useRef(newIdempotencyKey());
  const readKey = `${view}:${track || ''}:${history ? page : 1}`;
  const nav = (nextView, id) => router.push({ pathname: '/parcel-delivery', params: { view: nextView, ...(id ? { id } : {}) } });
  const trackingBusy = useRef(false); trackingBusy.current = busy || checkoutActive;

  useEffect(() => {
    if (!track && !history) return undefined;
    const update = () => { if (!trackingBusy.current && AppState.currentState === 'active') refresh(x => x + 1); };
    const notification = n => { if (n?.event === 'PARCEL_UPDATED' && (history || String(n.metadata?.parcelDeliveryId) === track)) update(); };
    socket.on('notification_new', notification); socket.on('connect', update);
    const appState = AppState.addEventListener('change', s => { if (s === 'active') update(); });
    const offOnline = on(EVENTS.ONLINE, update);
    const timer = setInterval(update, 10000);
    return () => { clearInterval(timer); socket.off('notification_new', notification); socket.off('connect', update); appState.remove(); offOnline(); };
  }, [track, history]);

  // The rider's live position, pushed by the server as the rider moves (between the 10 s refreshes).
  const [riderLive, setRiderLive] = useState(null);
  useEffect(() => {
    setRiderLive(null);
    if (!track) return undefined;
    const move = p => { if (String(p?.parcelDeliveryId) === String(track) && Number.isFinite(p.lat) && Number.isFinite(p.lng)) setRiderLive({ lat: p.lat, lng: p.lng, updatedAt: p.at }); };
    socket.on('parcel_location_update', move);
    return () => socket.off('parcel_location_update', move);
  }, [track]);

  useEffect(() => {
    const c = new AbortController();
    // Booking: the vehicles and rules saved from the last visit show at once; a fresh copy follows.
    const saved = !track && !history ? savedParcelCatalogue(bookingType) : null;
    setLoading(track || history ? loadedKey !== readKey : !saved); setReadError(''); setError('');
    if (invalid) { setLoading(false); return () => c.abort(); }
    (async () => {
      if (track || history) {
        const b = await parcelRequest(track ? '/bookings/' + track : '/bookings?page=' + page, { signal: c.signal });
        if (c.signal.aborted) return;
        if (track) {
          if (!b.data) setBooking(null);
          else if (!b.data.details?.pickup || !b.data.details?.dropoff || !b.data.cash || !b.data.refund || !Array.isArray(b.data.history)) throw new Error('Invalid tracking response');
          else setBooking(b.data);
        } else {
          if (!Array.isArray(b.data) || !b.meta) throw new Error('Invalid history response');
          setRows(b.data); setMeta(b.meta);
        }
      } else {
        if (saved) { setFlags(saved.flags); setPolicy(saved.policy); }
        // Shared with the Parcel page's load (both requests at once); prices and checks stay server-side.
        try {
          const fresh = await loadParcelCatalogue(bookingType);
          if (c.signal.aborted) return;
          setFlags(fresh.flags); setPolicy(fresh.policy);
        } catch (e) { if (!saved) throw e; /* offline: keep the saved copy; quotes still ask the server */ }
      }
      setLoadedKey(readKey);
    })().catch(e => { if (!c.signal.aborted && e.name !== 'AbortError') setReadError(e.message); }).finally(() => { if (!c.signal.aborted) setLoading(false); });
    return () => c.abort();
  }, [readKey, invalid, revision, bookingType]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const c = new AbortController();
    boundedFetch('/api/users/addresses', { headers: parcelHeaders(), signal: c.signal }).then(r => r.json()).then(b => { if (!c.signal.aborted) setAddresses(Array.isArray(b.data) ? b.data : []); }).catch(() => {});
    return () => c.abort();
  }, [addressRev]);

  const run = async fn => { if (lock.current) return; lock.current = true; setBusy(true); setError(''); setNotice(''); try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(false); lock.current = false; } };
  const payOnline = b => run(async () => {
    setCheckoutActive(true);
    try {
      const c = await parcelRequest(`/bookings/${b._id}/payment`, { method: 'POST', headers: { 'Idempotency-Key': paymentKey.current }, body: JSON.stringify({ policyVersion: b.policyVersion, acceptTerms: true }) });
      // Checkout is opening: a later try is a new attempt (the server refuses the key of one that failed).
      // A request that never got this far keeps its key, so retrying it cannot start a second payment.
      paymentKey.current = newIdempotencyKey();
      const result = await openRazorpayCheckout(c.data, parcelHeaders());
      if (result.ok) { setJustBooked(b._id); setBooking(previous => (previous?._id === b._id ? { ...previous, paymentStatus: 'paid', status: result.bookingStatus || 'searching_for_driver' } : previous)); }
      setNotice(result.ok ? 'Payment successful. We’re arranging your pickup.' : result.cancelled ? 'Payment was not completed. You can continue when you’re ready.' : result.message);
      refresh(x => x + 1);
    } finally { setCheckoutActive(false); }
  });
  const action = (suffix, data) => run(async () => { await parcelRequest(`/bookings/${track}/${suffix}`, { method: 'POST', body: JSON.stringify(data) }); refresh(x => x + 1); });
  // Cancel Trip: before a partner accepts this cancels at once; afterwards our team reviews it.
  const submitCancel = () => run(async () => {
    const comment = cancelComment.trim();
    const reason = cancelChoice === 'My reason is not listed' ? (comment || cancelChoice) : cancelChoice + (comment ? ': ' + comment : '');
    // After the partner reached the pickup point a cancellation charge applies: the sender agrees to the
    // amount first, and the server re-checks it (it can have grown by a waiting minute meanwhile).
    const send = acceptChargePaise => parcelRequest(`/bookings/${track}/cancellation`, { method: 'POST', body: JSON.stringify({ version: booking.version, reason: reason.slice(0, 500), ...(acceptChargePaise ? { acceptChargePaise } : {}) }) });
    let r;
    try { r = await send(booking.charges?.cancelCharge?.totalPaise); }
    catch (e) {
      if (e.meta?.code !== 'PARCEL_CANCEL_CHARGE') throw e;
      setCancelOpen(false); // the sheet is a modal; the question must not open underneath it
      const parts = [e.meta.dryRunPaise > 0 && `${parcelMoney(e.meta.dryRunPaise)} cancellation fee`, e.meta.waitingPaise > 0 && `${parcelMoney(e.meta.waitingPaise)} waiting charge`].filter(Boolean).join(' + ');
      if (!await feedback.ask({ title: `Cancel for ${parcelMoney(e.meta.chargePaise)}?`, message: `Your delivery partner has already reached the pickup point, so a charge applies${parts ? ` (${parts})` : ''}. ${booking.paymentMethod === 'online' ? 'It is kept from your refund.' : 'It is taken from your Bulkimart wallet, or added to your next booking.'}`, confirmLabel: 'Cancel and pay', cancelLabel: 'Keep booking' })) return;
      r = await send(e.meta.chargePaise);
    }
    setCancelOpen(false); setCancelChoice(''); setCancelComment('');
    if (r.data) setBooking(previous => (previous?._id === r.data._id ? { ...previous, ...r.data } : previous));
    setCancelResult(r.data?.status === 'cancelled' ? 'cancelled' : 'review'); refresh(x => x + 1);
  });
  const decideCharge = async (item, decision) => {
    if (decision === 'decline' && !await feedback.ask({ title: 'Decline this parking charge?', message: `Our team will check the receipt for the ${parcelMoney(item.amountPaise)} parking charge and decide.`, confirmLabel: 'Decline' })) return;
    run(async () => {
      const r = await parcelRequest(`/bookings/${track}/charges/${item.id}`, { method: 'POST', body: JSON.stringify({ version: booking.version, decision }) });
      if (r.data) setBooking(previous => (previous?._id === r.data._id ? { ...previous, ...r.data } : previous));
      setNotice(decision === 'approve' ? 'Parking charge approved.' : 'Parking charge sent to our team to check.'); refresh(x => x + 1);
    });
  };
  const bookAgain = b => { bookAgainDraft(session, sessionState?.profile?._id, b); nav('book'); };
  const shareTrip = b => Share.share({ message: `Parcel ${b.reference}: ${parcelCustomerStatus(b.status)}` }).catch(() => {});
  const sendBoost = body => parcelRequest(`/bookings/${track}/boost`, { method: 'POST', body: JSON.stringify(body) });
  const topUpAndBoost = (rupees, body) => run(async () => {
    const headers = parcelHeaders();
    const res = await boundedFetch('/api/wallet/topup/initiate', { method: 'POST', headers, body: JSON.stringify({ amount: rupees }) });
    const topup = await res.json().catch(() => ({}));
    if (!res.ok || !topup.success) throw new Error(topup.message || 'Could not start wallet payment.');
    const result = await openRazorpayCheckout(topup.data, headers);
    if (!(result.ok && result.verified)) { setNotice(result.cancelled ? 'Wallet top-up was not completed. The fare was not changed.' : result.message || 'Payment has not been confirmed yet. Check your wallet, then try adding to the fare again.'); return; }
    await sendBoost(body);
    setNotice(`₹${rupees} added to your wallet and the fare was raised by ${parcelMoney(body.amountPaise)}.`);
    refresh(x => x + 1);
  });
  const boostFare = amountPaise => {
    const wallet = booking.boost?.funding === 'wallet';
    const body = { amountPaise, version: booking.version, key: newIdempotencyKey() };
    feedback.ask({ title: 'Add to the fare?', message: `Add ${parcelMoney(amountPaise)}? Your new fare will be ${parcelMoney(booking.feePaise + amountPaise)}. ${wallet ? `The extra ${parcelMoney(amountPaise)} is paid from your Bulkimart wallet.` : 'The full fare is paid in cash.'}`, confirmLabel: 'Add ' + parcelMoney(amountPaise) }).then(ok => { if (ok) run(async () => {
        try { await sendBoost(body); }
        catch (e) {
          if (e.meta?.code !== 'WALLET_BALANCE_SHORT') throw e;
          const rupees = Math.max(1, Math.ceil((e.meta.shortPaise || amountPaise) / 100));
          feedback.ask({ title: 'Not enough wallet balance', message: `Your wallet has ${parcelMoney(e.meta.balancePaise)}. Add ₹${rupees} to your wallet to raise the fare?`, confirmLabel: `Add ₹${rupees}` })
            .then(yes => { if (yes) topUpAndBoost(rupees, body); });
          return;
        }
        refresh(x => x + 1);
      }); });
  };
  const retryRead =<PBtn title="Retry" disabled={loading} onPress={() => refresh(x => x + 1)} style={{ alignSelf: 'flex-start' }} />;
  const navBar = (showBook = true, showRefresh = false) => <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 16, marginBottom: 20 }} accessibilityLabel="Parcel navigation">
    {showBook && <PBtn variant={!history ? 'tab-on' : 'tab'} title="New booking" onPress={() => nav('book')} />}
    <PBtn variant={history ? 'tab-on' : 'tab'} title="Delivery history" onPress={() => nav('history')} />
    {showRefresh && <PBtn variant="tab" title="Refresh status" disabled={busy} onPress={() => refresh(x => x + 1)} style={{ marginLeft: 'auto' }} />}
  </View>;
  // Track Parcel and Delivery History: the title bar already names the page and Back returns, so no
  // "Send a Parcel" heading or tabs there. Pull down to refresh replaces the Refresh buttons.
  const listPage = Boolean(track || history);
  const shell = content => <Shell refreshable={listPage}>{content}</Shell>;
  useRefreshHandler(async () => { refresh(x => x + 1); }, listPage);
  const historyRow = b => <ParcelOrderCard key={b._id} booking={b} onOpen={() => nav('track', b._id)} onBookAgain={['delivered', 'cancelled'].includes(b.status) ? () => bookAgain(b) : undefined} />;

  if (checkoutActive) return <Shell><PCard style={{ alignItems: 'center', gap: 8 }}>
    <Spinner size="large" />
    <Text style={{ fontSize: 21, fontWeight: '700' }}>Complete your payment</Text>
    <Text style={{ fontWeight: '700', fontSize: 18 }}>{parcelMoney(booking?.feePaise)}</Text>
    <Text>Opening secure Razorpay checkout…</Text>
    <Text style={{ fontSize: 12.5, color: '#52647b', textAlign: 'center' }}>Your booking will be confirmed after payment is verified. Keep this page open.</Text>
  </PCard></Shell>;
  if (invalid) return shell(<PCard><Text style={{ fontSize: 21, fontWeight: '700' }}>Invalid parcel link</Text><Text>The tracking identifier or parcel page is invalid. Open a delivery from your history.</Text></PCard>);
  if (loading || (loadedKey !== readKey && !readError)) return shell(<Text>{track ? 'Loading parcel tracking…' : history ? 'Loading parcel history…' : 'Loading parcel delivery…'}</Text>);
  if (readError) return shell(<PCard>
    <Text style={{ fontSize: 21, fontWeight: '700' }}>{track ? 'Unable to load parcel tracking' : history ? 'Unable to load parcel history' : 'Unable to load parcel delivery'}</Text>
    <Text accessibilityRole="alert" style={{ color: '#9c243a', backgroundColor: '#fff0f1', padding: 14, borderRadius: 8, marginVertical: 8 }}>{readError}</Text>
    {retryRead}
    {history && loadedKey === readKey && rows.length > 0 && <><Text style={{ marginVertical: 8 }}>Previously loaded deliveries. Refresh failed; statuses may be outdated.</Text>{rows.map(historyRow)}</>}
  </PCard>);
  if (track && !booking) return shell(<PCard><Text style={{ fontSize: 21, fontWeight: '700' }}>Parcel tracking unavailable</Text><Text style={{ marginVertical: 8 }}>This booking is unavailable or could not be found for your account.</Text>{retryRead}</PCard>);

  const bookingReady = parcelBookingReady(flags, policy);
  return <Shell refreshable={listPage}>
    {!listPage && !bookingReady && navBar(false, false)}
    {error ? <Text accessibilityRole="alert" style={{ color: '#9c243a', backgroundColor: '#fff0f1', padding: 14, borderRadius: 8 }}>{error}</Text> : null}
    {notice ? <Text style={{ marginVertical: 6 }}>{notice}</Text> : null}
    {!track && !history && !bookingReady ? <PCard style={{ borderTopWidth: 3, borderTopColor: '#ff8500' }}>
      <Text style={{ fontSize: 18, fontWeight: '700', marginBottom: 10 }}>Parcel booking is currently unavailable</Text>
      <Text>We’re not accepting new parcel deliveries right now. Please check back later.</Text>
      <Text style={{ marginVertical: 8 }}>You can still view and track your existing deliveries from Delivery history.</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <PBtn title="Check availability" onPress={() => refresh(x => x + 1)} />
        <PBtn title="Back to shopping" style={{ backgroundColor: theme.action, borderColor: theme.action }} onPress={() => setActiveNav('home')} />
      </View>
    </PCard>
      : track && booking ? <>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Text style={{ fontSize: 16, fontWeight: '800', flex: 1 }} numberOfLines={1}>Trip {booking.reference}</Text>
          <PBtn variant="outline" accessibilityLabel="Share trip" onPress={() => shareTrip(booking)} style={{ minHeight: 36, paddingVertical: 6, borderColor: theme.action }}><View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><Share2 size={16} color={theme.action} /><Text style={{ color: theme.action, fontWeight: '700' }}>Share</Text></View></PBtn>
        </View>
        <ParcelMap pickup={booking.details.pickup} dropoff={booking.details.dropoff} route={booking.route} rider={booking.partner?.phone ? latestRiderPoint(riderLive, booking.partner.location) : null} riderRoute={booking.partner?.route} vehicleIcon={booking.details?.vehicle?.icon} riderVehicleType={booking.partner?.vehicleType} riderImageUrl={booking.partner?.vehicleImageUrl} riderVehicleIcon={booking.partner?.vehicleIcon} />
        <ParcelCustomerStatus booking={booking} justBooked={justBooked === track} onWallet={() => router.push('/account?section=wallet')} />
        <ParcelCustomerCharges charges={booking.charges} busy={busy} onDecide={decideCharge} />
        {booking.paymentMethod === 'online' && ['payment_pending', 'payment_failed'].includes(booking.status) && <PCard>
          <Text style={{ marginBottom: 8 }}>{busy ? 'Opening secure Razorpay checkout…' : 'Complete your payment securely with Razorpay.'}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <PBtn disabled={busy} title={busy ? 'Payment in progress…' : 'Pay ' + parcelMoney(booking.feePaise) + ' online'} onPress={() => payOnline(booking)} />
            <PBtn disabled={busy} title="Check payment status" onPress={() => action('payment-status', {})} />
          </View>
        </PCard>}
        {booking.boost?.allowed && <PCard style={{ borderColor: '#f5c56b', backgroundColor: '#fffaf0' }}>
          <Text style={{ fontWeight: '700', fontSize: 16, marginBottom: 4 }}>No partner yet? Add to the fare</Text>
          <Text style={{ marginBottom: 8 }}>A higher fare is sent to nearby delivery partners straight away, so someone accepts sooner.{booking.boost.boostedPaise > 0 ? ` You've added ${parcelMoney(booking.boost.boostedPaise)} so far.` : ''}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {booking.boost.options.map(a => <PBtn key={a} disabled={busy} title={'+' + parcelMoney(a)} onPress={() => boostFare(a)} />)}
          </View>
          {booking.boost.funding === 'wallet' && <Text style={{ fontSize: 12.5, color: '#52647b', marginTop: 8 }}>You've already paid online, so the extra amount comes from your Bulkimart wallet. It's included in any refund you're due on this booking.</Text>}
        </PCard>}
        {['picked_up', 'in_transit', 'arrived_at_dropoff'].includes(booking.status) && !booking.canCancel && <PCard><Text>Your parcel has been picked up, so this booking can no longer be cancelled.</Text></PCard>}
        <PCard style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Headset size={20} color="#41526a" /><Text style={{ flex: 1, fontWeight: '700' }}>Facing issues?</Text>
          <Pressable onPress={() => router.push('/support')} accessibilityRole="link" hitSlop={8}><Text style={{ color: theme.action, fontWeight: '700' }}>Contact Support</Text></Pressable>
        </PCard>
        {booking.canCancel && <Pressable onPress={() => setCancelOpen(true)} disabled={busy} accessibilityRole="button" style={{ alignSelf: 'center', padding: 12, marginBottom: 8 }}><Text style={{ color: '#b0233c', fontWeight: '700' }}>Cancel Trip</Text></Pressable>}
        {cancelOpen && <PSheet label="Cancel trip" onClose={() => { if (!busy) setCancelOpen(false); }} footer={<View style={{ flexDirection: 'row', gap: 12, marginTop: 12 }}>
          <PBtn variant="outline" title="Go Back" disabled={busy} onPress={() => setCancelOpen(false)} style={{ flex: 1, borderColor: theme.action }} />
          <PBtn title={busy ? 'Please wait…' : 'Submit'} disabled={busy || !cancelChoice || (cancelChoice === 'My reason is not listed' && !cancelComment.trim())} onPress={submitCancel} style={{ flex: 1 }} />
        </View>}>
          <Text style={{ fontSize: 17, fontWeight: '800', marginBottom: 8 }}>Please choose a reason for cancellation</Text>
          {error ? <Text accessibilityRole="alert" style={{ color: '#9c243a', backgroundColor: '#fff0f1', padding: 12, borderRadius: 8, marginBottom: 8 }}>{error}</Text> : null}
          {PARCEL_CANCEL_REASONS.map(r => <Pressable key={r} onPress={() => setCancelChoice(r)} accessibilityRole="radio" accessibilityState={{ selected: cancelChoice === r }} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 }}>
            <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: cancelChoice === r ? 6 : 2, borderColor: cancelChoice === r ? theme.action : '#64748b' }} /><Text>{r}</Text>
          </Pressable>)}
          <TextInput value={cancelComment} onChangeText={setCancelComment} maxLength={400} multiline placeholder="You can add additional comment to help us improve" placeholderTextColor="#94a3b8" accessibilityLabel="Additional comment"
            style={{ minHeight: 80, textAlignVertical: 'top', padding: 11, marginTop: 8, borderWidth: 1, borderColor: '#bdcddd', borderRadius: 8, backgroundColor: '#fff', fontSize: 15, color: '#172b46' }} />
          <Text style={{ fontSize: 12.5, color: '#52647b', marginTop: 8 }}>{booking.charges?.cancelCharge ? `Your delivery partner has already reached the pickup point, so a cancellation charge of about ${parcelMoney(booking.charges.cancelCharge.totalPaise)} applies${booking.charges.cancelCharge.waitingPaise > 0 ? ' (including waiting time)' : ''}. The booking is cancelled straight away.` : booking.partner ||!['payment_pending', 'payment_failed', 'searching_for_driver', 'needs_admin_assignment'].includes(booking.status) ? 'A delivery partner has accepted, so our team reviews this request.' : 'No partner has accepted yet, so your booking is cancelled straight away. Any amount you paid goes back to your Bulkimart wallet.'}</Text>
        </PSheet>}
        {cancelResult ? <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={() => setCancelResult('')}>
          <View style={{ flex: 1, backgroundColor: 'rgba(11,20,36,0.65)', justifyContent: 'center', padding: 24 }}>
            <View style={{ backgroundColor: '#fff', borderRadius: 16, padding: 22, alignItems: 'center' }} accessibilityViewIsModal>
              <View style={{ width: 52, height: 52, borderRadius: 12, backgroundColor: parcelTint(theme.action), alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: '#e5334b', fontSize: 22, fontWeight: '800' }}>✕</Text></View>
              <Text accessibilityRole="header" style={{ fontSize: 18, fontWeight: '800', marginTop: 12 }}>{cancelResult === 'cancelled' ? 'Booking cancelled' : 'Cancellation requested'}</Text>
              <Text style={{ textAlign: 'center', marginVertical: 10, color: '#41526a' }}>{cancelResult === 'cancelled' ? `Your booking with ${booking.reference} has been cancelled.${booking.refund?.toWallet ? ' The amount you paid is back in your Bulkimart wallet.' : ''}` : 'Our team will review your request. We’ll update you here.'}</Text>
              <PBtn variant="big" title="Okay" onPress={() => { const done = cancelResult === 'cancelled'; setCancelResult(''); if (done) nav('history'); }} />
            </View>
          </View>
        </Modal> : null}
      </>
        : history ? <PCard>
          <Text style={{ fontSize: 21, fontWeight: '700', marginBottom: 12 }}>Your parcel deliveries</Text>
          {!rows.length ? <View style={{ alignItems: 'center', paddingTop: 32, paddingBottom: 20, paddingHorizontal: 16 }}>
            <View style={{ width: 68, height: 68, borderRadius: 34, backgroundColor: '#fdf0f2', borderWidth: 1, borderColor: '#f5c2c9', alignItems: 'center', justifyContent: 'center', marginBottom: 14 }}><Package size={36} color={theme.action} /></View>
            <Text style={{ fontSize: 16, fontWeight: '700', color: '#1e293b', marginBottom: 6 }}>No parcel bookings yet.</Text>
            <Text style={{ fontSize: 13.5, color: '#64748b', maxWidth: 360, marginBottom: 20, lineHeight: 20, textAlign: 'center' }}>When you book a parcel pickup or delivery, its status and tracking will appear here.</Text>
            <PBtn title="Book a parcel →" style={{ backgroundColor: theme.action, borderColor: theme.action }} onPress={() => nav('book')} />
          </View> : <>
            {rows.map(historyRow)}
            {meta.pages > 1 && <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, marginTop: 18 }}>
              <PBtn variant="tab" disabled={page <= 1} title="Previous" onPress={() => setPage(x => x - 1)} />
              <Text> Page {page} </Text>
              <PBtn variant="tab" disabled={page >= meta.pages} title="Next" onPress={() => setPage(x => x + 1)} />
            </View>}
          </>}
        </PCard>
          : <ParcelBookingFlow key={'type:' + (policy?.bookingType?.code || '')} onChooseBookingType={code => router.setParams({ type: code || undefined, vehicle: undefined })} policy={policy} flags={flags} addresses={addresses}
            initialVehicle={String(params.vehicle || '')} onInitialVehicleUsed={() => router.setParams({ vehicle: undefined })} onAddressSaved={() => setAddressRev(n => n + 1)} profile={sessionState?.profile} onOpenHistory={() => nav('history')} onOpenTrip={id => nav('track', id)}
            onBooked={b => { setBooking(b); setJustBooked(b.paymentMethod === 'online' ? false : b._id); router.setParams({ view: 'track', id: b._id }); if (b.paymentMethod === 'online') void payOnline(b); }} />}
  </Shell>;
}
