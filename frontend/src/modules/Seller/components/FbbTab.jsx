import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl } from '../../../utils/api';
import { boundedFetch } from '../../../utils/portalRequests';
import { getPortalToken } from '../../../utils/portalSession';
import { openRazorpayCheckout } from '../../../utils/razorpayCheckout';
import { FbbChargeSummary } from './DeliveryMethodField';
import './SellerFbb.css';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { trackEvent } from '../../../utils/tracking';
import DateInput from '../../../components/DateInput';
import { formatDate } from '../../../utils/dateFormat';

/**
 * Fulfilled by Bulkimart — the seller's view.
 *
 * FBB Service Subscription: the seller buys a service plan (Razorpay; GET/POST /api/sellers/fbb/subscriptions…) and
 * may use included pickups for inbound stock (POST /api/sellers/fbb/pickups). Bulkimart schedules the rider, collects the stock and
 * counts it at the warehouse; the seller never picks a courier or marks anything shipped. The subscription fee is
 * separate from the FBB storage / packaging / fulfilment charges shown below, which work exactly as before.
 *
 * Read only for the seller: warehouse stock, receipts (with damaged, rejected or missing units), charges and what is
 * owed. What is owed can be paid in advance (otherwise it is deducted from earnings before payout).
 */
const headers = (json = true) => {
  const token = getPortalToken('seller');
  if (!token) throw new Error('Sign in to your seller account again.');
  return { Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : {}) };
};
const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const CHARGE_LABEL = { storage: 'Storage', packaging: 'Packaging', fulfillment: 'Fulfilment' };
const date = (d) => formatDate(d);
const isoDay = (iso) => formatDate(iso);
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const istPlusDays = (n) => new Date(Date.now() + 330 * 60000 + n * 86400000).toISOString().slice(0, 10);

const loadFbb = async () => {
  const response = await boundedFetch(apiUrl('/api/sellers/fbb'), { headers: headers() });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || 'Could not load Fulfilled by Bulkimart');
  return body.data;
};

/** Show the FBB nav item only when FBB is open, or the seller already has FBB stock, receipts or charges. */
export function useFbbNavigation() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let alive = true;
    loadFbb().then((data) => { if (alive) setVisible(Boolean(data?.active)); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  return visible;
}

const STAGES = {
  waiting_for_stock: ['Waiting for stock', 'is-warn', 'Not in the warehouse yet. Request a stock pickup.'],
  pickup_booked: ['Pickup booked', 'is-info', 'Bulkimart will collect it from you.'],
  on_the_way: ['On the way', 'is-info', ''],
  being_checked: ['Being checked', 'is-info', 'The warehouse received it and is counting it.'],
  on_sale: ['On sale', 'is-good', ''],
  out_of_stock: ['Out of stock', 'is-bad', 'Everything sold. Request a pickup of more stock.'],
};
const SHIPMENT_STATUS = {
  pickup_requested: ['Pickup requested', 'is-warn'], pickup_scheduled: ['Pickup scheduled', 'is-info'], in_transit: ['On the way', 'is-info'],
  received: ['Received', 'is-good'], cancelled: ['Cancelled', 'is-bad'],
};
const SUB_STATE = { active: ['Active', 'is-good'], scheduled: ['Starts later', 'is-info'], expired: ['Expired', 'is-bad'], cancelled: ['Cancelled', 'is-bad'], pending_payment: ['Awaiting payment', 'is-warn'], payment_failed: ['Payment failed', 'is-bad'], abandoned: ['Not completed', ''] };
const STEPS = [
  ['Choose FBB', 'Add a product with “Fulfilled by Bulkimart” (or switch an existing product to it).'],
  ['Activate an FBB subscription', 'Choose a plan to enable new FBB products and stock operations. Included pickups are one plan benefit.'],
  ['Request a pickup', 'Tell us what to collect, how many boxes, and when. Keep the invoice or challan with the boxes.'],
  ['Bulkimart collects', 'We schedule a rider or driver and tell you who is coming and when.'],
  ['Warehouse checks', 'The warehouse counts what arrived. You get a notification and see it under Receipts.'],
  ['On sale', 'Accepted units go on sale. Bulkimart packs and ships every order for you.'],
];
const newKey = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `fbb-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const postJson = async (path, payload) => {
  const response = await boundedFetch(apiUrl(path), { method: 'POST', headers: headers(), body: JSON.stringify(payload || {}) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || 'That did not work. Try again.');
  return body;
};
const pickupsLabel = (p) => (p.unlimitedPickups || p.includedPickups == null ? 'Unlimited pickups' : `${p.includedPickups} pickup${p.includedPickups === 1 ? '' : 's'}`);
const durationLabel = (days) => ({ 30: '1 month', 90: '3 months', 365: '1 year' }[days] || `${days} days`);
const lineText = (l) => `${l.qty} × ${l.productName}${l.variantName && l.variantName !== 'Default' ? ` (${l.variantName})` : ''}`;

/* ------------------------------------------------------------------ packages & subscription ---------------------- */

/** Package cards with Buy. Payment goes through Razorpay; the server activates only after verifying it. */
function PackagePicker({ plans, renewing, onBought }) {
  const [busyId, setBusyId] = useState('');
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const messageRef = useRef(null);
  // The result shows above the package cards; bring it into view so a click never looks like it did nothing.
  useEffect(() => { if (message) messageRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' }); }, [message]);
  const ui = useFeedback();
  useEffect(() => { trackEvent('seller', 'fbb_screen_view'); }, []);
  const buy = async (plan) => {
    trackEvent('seller', 'fbb_buy_clicked', { planId: plan._id, planName: plan.name });
    const ok = await ui.ask({ title: `Buy ${plan.name}?`, confirmLabel: `Pay ${money(plan.price)}`, cancelLabel: 'Not now',
      message: `${durationLabel(plan.durationDays)} · ${pickupsLabel(plan)}${plan.maxWeightKgPerPickup ? ` · up to ${plan.maxWeightKgPerPickup} kg per pickup` : ''}.${renewing ? ' Its pickups can be used as soon as your current pickups run out; its days start when your current package ends, so you lose no days.' : ''} This fee is separate from FBB storage, packaging and fulfilment charges.` });
    if (!ok) return;
    setBusyId(plan._id); setMessage(''); setFailed(false);
    try {
      const { data } = await postJson('/api/sellers/fbb/subscriptions/checkout', { planId: plan._id, idempotencyKey: newKey() });
      if (data.checkout) {
        const result = await openRazorpayCheckout(data.checkout, headers());
        setFailed(!result.ok);
      setMessage(result.ok ? 'Payment verified. Your FBB subscription is active.' : result.message || 'Payment not confirmed yet. If money left your account, it will be confirmed shortly; do not pay twice.');
      } else { setFailed(data.status !== 'paid'); setMessage(data.status === 'paid' ? 'This package is already paid.' : 'This payment cannot continue. Start again.'); }
      await onBought();
    } catch (e) { setFailed(true); setMessage(e.message); } finally { setBusyId(''); }
  };
  if (!plans.length) return <p>No FBB subscription plans are available right now. Contact Bulkimart support.</p>;
  return (
    <>
      {message && <p ref={messageRef} role={failed ? 'alert' : 'status'} className={`sfbb-notice${failed ? ' is-error' : ''}`}>{message}</p>}
      <div className="sfbb-plans">
        {plans.map((plan) => (
          <div key={plan._id} className="sfbb-plan">
            <strong>{plan.name}</strong>
            <span className="sfbb-price">{money(plan.price)} <small>/ {durationLabel(plan.durationDays)}</small></span>
            <span>{pickupsLabel(plan)}{plan.maxWeightKgPerPickup ? ` · up to ${plan.maxWeightKgPerPickup} kg each` : ''}</span>
            {plan.description && <span className="sfbb-muted">{plan.description}</span>}
            {plan.benefits?.length > 0 && <ul>{plan.benefits.map((b) => <li key={b}>{b}</li>)}</ul>}
            {plan.terms && <details><summary>Terms</summary><p className="sfbb-muted">{plan.terms}</p></details>}
            <button type="button" className="primary-onboarding-btn" disabled={Boolean(busyId)} onClick={() => buy(plan)}>{busyId === plan._id ? 'Opening payment…' : renewing ? 'Buy this package' : 'Buy package'}</button>
          </div>
        ))}
      </div>
    </>
  );
}

function SubscriptionPanel({ pickup, onChanged }) {
  const [showPlans, setShowPlans] = useState(false);
  const { current, upcoming = [], pending, plans = [] } = pickup;
  return (
    <>
      <h3>Bulkimart FBB Service Subscription</h3>
      {!pickup.eligible && <p role="status">{pickup.applicationStatus === 'pending' ? 'Your FBB application is awaiting Bulkimart approval. You can review stock and account history here, but FBB operations are not available yet.' : pickup.applicationStatus === 'rejected' ? 'Your FBB application was not approved. Contact Bulkimart support if you need a review.' : 'FBB is not approved for this store yet.'}</p>}
      {pickup.eligible && !current && <p role="status">An active subscription is required before adding FBB products or requesting new stock pickups. Existing stock, orders, receipts and charges remain available.</p>}
      {!pickup.enabled && <p role="status">Bulkimart Pickup is paused right now{pickup.pausedReason ? `: ${pickup.pausedReason}` : ''}. New pickups and subscription purchases will open again soon. Your stock, orders and charges continue as usual.</p>}
      {current ? (
        <div className="sfbb-sub">
          <div className="sfbb-sub-head"><strong>{current.plan?.name}</strong> <span className={`sfbb-badge ${SUB_STATE.active[1]}`}>Active FBB subscription</span></div>
          <dl className="sfbb-facts">
            <div><dt>Started</dt><dd>{isoDay(current.firstDay)}</dd></div>
            <div><dt>Expires</dt><dd>{isoDay(current.lastDay)}</dd></div>
            <div><dt>Days left</dt><dd>{current.remainingDays}</dd></div>
            <div><dt>Pickups</dt><dd>{current.unlimitedPickups ? 'Unlimited' : current.pickupsIncluded}</dd></div>
            <div><dt>Used</dt><dd>{current.pickupsUsed}</dd></div>
            <div><dt>Left</dt><dd>{current.unlimitedPickups ? 'Unlimited' : current.pickupsRemaining}</dd></div>
          </dl>
        </div>
      ) : <p>{pickup.blockedReason}</p>}
      {upcoming.map((u) => (
        <p key={u._id} className="sfbb-muted">Next: <b>{u.plan?.name}</b> from {isoDay(u.firstDay)} to {isoDay(u.lastDay)} ({u.unlimitedPickups ? 'unlimited pickups' : `${u.pickupsIncluded} pickups`}).</p>
      ))}
      {pending && <p role="status" className="sfbb-muted">Payment for {pending.plan?.name} is not confirmed yet. If you paid, it will be confirmed shortly. Buying the same package again continues that payment.</p>}
      {pickup.canPurchase && (current || upcoming.length ? (
        showPlans ? <PackagePicker plans={plans} renewing onBought={async () => { setShowPlans(false); await onChanged(); }} />
          : <button type="button" className="sfbb-link" onClick={() => setShowPlans(true)}>Buy another package (its pickups are usable as soon as yours run out; no days lost)</button>
      ) : <PackagePicker plans={plans} onBought={onChanged} />)}
    </>
  );
}

/* ------------------------------------------------------------------ pickup request ------------------------------ */

function PickupForm({ data, onDone, onClose }) {
  const products = data.products || [];
  const warehouses = data.warehouses || [];
  const { address, slots = [], current } = data.pickup;
  const blank = () => ({ productId: '', variantId: '', qty: '' });
  const [form, setForm] = useState(() => ({ key: newKey(), warehouseId: warehouses[0]?._id || '', lines: [blank()], boxes: '', totalWeightKg: '', lengthCm: '', widthCm: '', heightCm: '',
    preferredPickupDate: istPlusDays(1), preferredSlot: slots[0]?.value || '', invoiceNo: '', note: '' }));
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setLine = (i, k, v) => setForm((f) => ({ ...f, lines: f.lines.map((l, j) => {
    if (j !== i) return l;
    if (k !== 'productId') return { ...l, [k]: v };
    const options = products.find((p) => p._id === v)?.variantOptions || [];
    return { ...l, productId: v, variantId: options.length === 1 ? options[0]._id : '' };
  }) }));
  const whole = (v) => Number.isInteger(Number(v)) && Number(v) > 0;
  const dims = [form.lengthCm, form.widthCm, form.heightCm];
  const limit = current?.plan?.maxWeightKgPerPickup;
  const missing = !form.warehouseId ? 'Choose the warehouse.' : form.lines.some((l) => !l.productId) ? 'Choose the product.' : form.lines.some((l) => !l.variantId) ? 'Choose the variant.'
    : form.lines.some((l) => !whole(l.qty)) ? 'Enter the quantity (1 or more).' : !whole(form.boxes) ? 'Enter the number of boxes.'
      : !(Number(form.totalWeightKg) > 0) ? 'Enter the approximate total weight.' : limit && Number(form.totalWeightKg) > limit ? `Your package allows up to ${limit} kg per pickup.`
        : dims.some((d) => d !== '') && dims.some((d) => !(Number(d) > 0)) ? 'Enter all three box sizes, or none.'
          : !form.preferredPickupDate ? 'Choose a pickup date.' : !form.preferredSlot ? 'Choose a time slot.' : !form.invoiceNo.trim() ? 'Enter the invoice or challan number.'
            : !file ? 'Attach the invoice or challan.' : null;
  const pickFile = (f) => {
    setError('');
    if (f && !['application/pdf', 'image/jpeg', 'image/png'].includes(f.type)) { setFile(null); setError('Attach a PDF, JPG or PNG.'); return; }
    if (f && f.size > 5 * 1024 * 1024) { setFile(null); setError('The file must be 5 MB or smaller.'); return; }
    setFile(f || null);
  };
  const submit = async () => {
    setBusy(true); setError('');
    try {
      const payload = { idempotencyKey: form.key, warehouseId: form.warehouseId, lines: form.lines.map((l) => ({ productId: l.productId, variantId: l.variantId, qty: Number(l.qty) })),
        boxes: Number(form.boxes), totalWeightKg: Number(form.totalWeightKg), ...(dims.every((d) => d !== '') ? { lengthCm: Number(form.lengthCm), widthCm: Number(form.widthCm), heightCm: Number(form.heightCm) } : {}),
        preferredPickupDate: form.preferredPickupDate, preferredSlot: form.preferredSlot, invoiceNo: form.invoiceNo.trim(), note: form.note };
      const body = new FormData();
      body.append('payload', JSON.stringify(payload));
      body.append('invoice', file);
      const response = await boundedFetch(apiUrl('/api/sellers/fbb/pickups'), { method: 'POST', headers: headers(false), body });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || 'Could not request the pickup. Try again.');
      await onDone(result.message || 'Pickup requested.');
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const warehouse = warehouses.find((w) => w._id === form.warehouseId);
  return (
    <div className="sfbb-form">
      <h4>Pickup from</h4>
      <div className="sfbb-warehouse">
        <strong>{address.storeName}</strong>
        <span>{[address.line, address.city, address.state, address.pincode].filter(Boolean).join(', ')}</span>
        <span>{address.contactName} · {address.phone}</span>
        <span className="sfbb-hint">This is your store address. To change it, edit your store profile before requesting.</span>
      </div>
      <label className="sfbb-field">Deliver to warehouse<select value={form.warehouseId} onChange={(e) => set('warehouseId', e.target.value)} disabled={busy}>
        {warehouses.map((w) => <option key={w._id} value={w._id}>{w.name} ({w.address?.city})</option>)}</select></label>
      {warehouse && <span className="sfbb-muted">Write “{data.sellerName}” and warehouse code {warehouse.code} on every box.</span>}

      <h4>What to collect</h4>
      {form.lines.map((l, i) => {
        const product = products.find((p) => p._id === l.productId);
        return (
          <div key={i} className="sfbb-line">
            <label className="sfbb-field">Product<select value={l.productId} onChange={(e) => setLine(i, 'productId', e.target.value)} disabled={busy}>
              <option value="">Choose…</option>{products.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}</select></label>
            {(product?.variantOptions?.length || 0) > 1 && (
              <label className="sfbb-field">Variant<select value={l.variantId} onChange={(e) => setLine(i, 'variantId', e.target.value)} disabled={busy}>
                <option value="">Choose…</option>{product.variantOptions.map((v) => <option key={v._id} value={v._id}>{v.name}</option>)}</select></label>
            )}
            <label className="sfbb-field sfbb-qty">Quantity<input type="number" min="1" step="1" inputMode="numeric" value={l.qty} onChange={(e) => setLine(i, 'qty', e.target.value)} disabled={busy} placeholder="Units" /></label>
            {form.lines.length > 1 && <button type="button" className="sfbb-link" onClick={() => set('lines', form.lines.filter((_, j) => j !== i))} disabled={busy}>Remove</button>}
          </div>
        );
      })}
      {form.lines.length < products.length && <button type="button" className="sfbb-link" onClick={() => set('lines', [...form.lines, blank()])} disabled={busy}>+ Add another product</button>}

      <h4>Packages</h4>
      <div className="sfbb-grid">
        <label className="sfbb-field">Number of boxes<input type="number" min="1" step="1" inputMode="numeric" value={form.boxes} onChange={(e) => set('boxes', e.target.value)} disabled={busy} /></label>
        <label className="sfbb-field">Approx. total weight (kg){limit ? <span className="sfbb-optional">max {limit} kg</span> : null}<input type="number" min="0.1" step="0.1" inputMode="decimal" value={form.totalWeightKg} onChange={(e) => set('totalWeightKg', e.target.value)} disabled={busy} /></label>
      </div>
      <span className="sfbb-optional">Largest box (optional, cm)</span>
      <div className="sfbb-grid">
        {[['lengthCm', 'Length'], ['widthCm', 'Width'], ['heightCm', 'Height']].map(([k, label]) => (
          <label key={k} className="sfbb-field">{label}<input type="number" min="1" step="1" inputMode="numeric" value={form[k]} onChange={(e) => set(k, e.target.value)} disabled={busy} /></label>
        ))}
      </div>

      <h4>When</h4>
      <div className="sfbb-grid">
        <label className="sfbb-field">Preferred date<DateInput value={form.preferredPickupDate} min={istToday()} max={istPlusDays(30)} onChange={(e) => set('preferredPickupDate', e.target.value)} disabled={busy} /></label>
        <label className="sfbb-field">Preferred time<select value={form.preferredSlot} onChange={(e) => set('preferredSlot', e.target.value)} disabled={busy}>
          {slots.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select></label>
      </div>
      <span className="sfbb-optional">Bulkimart confirms the actual date and time when it schedules the pickup.</span>

      <h4>Invoice or delivery challan</h4>
      <div className="sfbb-grid">
        <label className="sfbb-field">Invoice / challan number<input value={form.invoiceNo} maxLength={80} onChange={(e) => set('invoiceNo', e.target.value)} disabled={busy} /></label>
        <label className="sfbb-field">File (PDF, JPG or PNG, up to 5 MB)<input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => pickFile(e.target.files?.[0])} disabled={busy} /></label>
      </div>
      <label className="sfbb-field">Note for the rider (optional)<input value={form.note} maxLength={300} onChange={(e) => set('note', e.target.value)} disabled={busy} placeholder="e.g. Shop shutter opens at 10" /></label>
      {missing && <p className="sfbb-optional" style={{ margin: 0 }}>To continue: {missing}</p>}
      {error && <p role="alert" className="sfbb-error">{error}</p>}
      <div className="sfbb-actions">
        <button type="button" className="primary-onboarding-btn" onClick={submit} disabled={busy || Boolean(missing)}>{busy ? 'Requesting…' : 'Request pickup'}</button>
        <button type="button" className="order-action-btn-sm" onClick={onClose} disabled={busy}>Cancel</button>
      </div>
      <span className="sfbb-optional">Uses 1 pickup from your package{current?.unlimitedPickups ? ' (unlimited)' : current ? ` (${current.pickupsRemaining} left)` : ''}. If you cancel before it is collected, you get it back.</span>
    </div>
  );
}

const SLOT = { '09-12': '9 AM – 12 PM', '12-15': '12 PM – 3 PM', '15-18': '3 PM – 6 PM', '18-21': '6 PM – 9 PM' };
const courierText = (d) => (d?.method === 'courier' ? ` · Courier ${d.courierName} · AWB ${d.awbNumber}` : '');
/** One line of the tracking timeline for a pickup (or an old self-sent shipment). */
const trackText = (s) => {
  if (s.pickupMode !== 'bulkimart_pickup') return `Sent ${date(s.createdAt)} with your own courier${s.courier ? ` · ${s.courier}` : ''}${s.trackingNo ? ` ${s.trackingNo}` : ''}`;
  const d = s.pickupDispatch;
  if (s.status === 'pickup_requested') return `Requested ${date(s.createdAt)} · preferred ${isoDay(s.preferredPickupDate)}, ${SLOT[s.preferredSlot] || ''}. Waiting for Bulkimart to schedule it.`;
  if (s.status === 'pickup_scheduled') return d?.method === 'courier' ? `Scheduled for ${isoDay(d.pickupDate)}, ${SLOT[d.slot] || ''}${courierText(d)}` : `Scheduled for ${isoDay(d?.pickupDate)}, ${SLOT[d?.slot] || ''} · ${d?.method === 'rider' ? 'Rider' : 'Driver'} ${d?.driverName}${d?.driverPhone ? ` (${d.driverPhone})` : ''}${d?.vehicleNo ? ` · ${d.vehicleNo}` : ''}`;
  if (s.status === 'in_transit') return `Collected ${date(s.pickedUpAt)} · on the way to the warehouse${courierText(d)}${s.receiptId ? ' · being counted' : ''}`;
  if (s.status === 'received') return `Received ${date(s.receivedAt)}${s.receiptId?.receiptNo ? ` · receipt ${s.receiptId.receiptNo}` : ''} · see Receipts for what was accepted`;
  return `Cancelled ${date(s.cancelledAt)}${s.cancellation?.reason ? ` · ${s.cancellation.reason}` : ''}${s.allowanceRestoredAt ? ' · pickup added back to your package' : ''}`;
};

function PickupSection({ data, onChanged }) {
  const products = data.products || [];
  const shipments = data.shipments || [];
  const pickup = data.pickup;
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [noticeFailed, setNoticeFailed] = useState(false);
  const [busyId, setBusyId] = useState('');
  const ui = useFeedback();
  const waiting = products.filter((p) => p.stage === 'waiting_for_stock' || p.stage === 'out_of_stock');
  const cancel = async (s) => {
    const reason = await ui.collect('Bulkimart will not come to collect it. The pickup is added back to your package.', { title: `Cancel pickup ${s.shipmentNo}?`, inputLabel: 'Reason (optional)', required: false, destructive: true, confirmLabel: 'Cancel pickup', cancelLabel: 'Keep pickup' });
    if (typeof reason !== 'string') return;
    setBusyId(s._id); setNotice(''); setNoticeFailed(false);
    try { const res = await postJson(`/api/sellers/fbb/pickups/${s._id}/cancel`, { reason }); setNotice(res.message || 'Pickup cancelled.'); await onChanged(); }
    catch (e) { setNoticeFailed(true); setNotice(e.message); } finally { setBusyId(''); }
  };
  const canOpen = pickup && data.available && pickup.canRequestPickup && pickup.addressComplete && products.length > 0 && (data.warehouses || []).length > 0;
  const why = !pickup ? 'Bulkimart Pickup is not available yet. Refresh later.' : !data.available ? 'FBB application approval and an active subscription are required for new stock operations.' : !pickup.canRequestPickup ? pickup.blockedReason : !products.length ? 'Add an FBB product first.'
    : !(data.warehouses || []).length ? 'No Bulkimart warehouse is open right now.' : !pickup.canRequestPickup ? pickup.blockedReason
      : !pickup.addressComplete ? `Add your store ${pickup.addressMissing.join(', ')} in your profile first.` : null;
  return (
    <>
      <h3>How it works</h3>
      <ol className="sfbb-steps">
        {STEPS.map(([title, text], i) => <li key={title}><span className="sfbb-num">{i + 1}</span><div><strong>{title}</strong><p>{text}</p></div></li>)}
      </ol>

      {pickup && <SubscriptionPanel pickup={pickup} onChanged={onChanged} />}

      <h3>Request stock pickup</h3>
      {open && canOpen
        ? <PickupForm data={data} onClose={() => setOpen(false)} onDone={async (msg) => { setOpen(false); setNoticeFailed(false); setNotice(msg); await onChanged(); }} />
        : <>
          {why && <p>{why}</p>}
          <button type="button" className="primary-onboarding-btn sfbb-send-btn" disabled={!canOpen} onClick={() => { setOpen(true); setNotice(''); }}>🚚 Request stock pickup</button>
        </>}
      {notice && <p role={noticeFailed ? 'alert' : 'status'} className={`sfbb-notice${noticeFailed ? ' is-error' : ''}`}>{notice}</p>}

      {shipments.length > 0 && (
        <>
          <h3>Your pickups</h3>
          <div className="sfbb-products">
            {shipments.map((s) => {
              const [label, tone] = SHIPMENT_STATUS[s.status] || [s.status, ''];
              return (
                <div key={s._id} className="sfbb-product">
                  <div className="sfbb-product-body">
                    <strong>{s.shipmentNo} · {s.warehouseId?.name}</strong>
                    <span>{s.lines.map(lineText).join(', ')}</span>
                    <span>{trackText(s)}</span>
                  </div>
                  <span className={`sfbb-badge ${tone}`}>{label}</span>
                  {['pickup_requested', 'pickup_scheduled'].includes(s.status) && <button type="button" className="sfbb-link" disabled={busyId === s._id} onClick={() => cancel(s)}>Cancel</button>}
                </div>
              );
            })}
          </div>
        </>
      )}

      <h3>Your FBB products {waiting.length > 0 && <span className="sfbb-badge is-warn">{waiting.length} need stock</span>}</h3>
      {products.length === 0 ? <p>You have no FBB products yet. Add a product and choose “Fulfilled by Bulkimart” as the delivery method.</p> : (
        <div className="sfbb-products">
          {products.map((p) => {
            const [label, tone, help] = STAGES[p.stage] || [p.stage, '', ''];
            return (
              <div key={p._id} className="sfbb-product">
                {p.image ? <img src={p.image} alt="" /> : <span className="sfbb-ph" aria-hidden="true">📦</span>}
                <div className="sfbb-product-body">
                  <strong>{p.name}</strong>
                  <span>{p.variants.join(', ') || 'Single variant'} · added {date(p.addedAt)}{p.listing === 'pending' ? ' · waiting for listing approval' : p.listing === 'draft' ? ' · draft' : ''}</span>
                  {p.stage === 'on_sale' ? <span>{p.forSale} for sale{p.reserved ? ` · ${p.reserved} in orders` : ''}{p.onTheWay ? ` · ${p.onTheWay} on the way` : ''}</span>
                    : p.stage === 'on_the_way' ? <span>{p.onTheWay} units on the way to the warehouse</span> : help && <span>{help}</span>}
                </div>
                <span className={`sfbb-badge ${tone}`}>{label}</span>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

export default function FbbTab() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [amount, setAmount] = useState('');
  const [message, setMessage] = useState('');
  const [payFailed, setPayFailed] = useState(false);

  const refresh = useCallback(async () => {
    setError('');
    try { setData(await loadFbb()); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  const pay = async () => {
    setBusy(true); setMessage(''); setPayFailed(false);
    try {
      const response = await boundedFetch(apiUrl('/api/sellers/fbb/payments'), { method: 'POST', headers: headers(), body: JSON.stringify({ amount: Number(amount) }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || 'Could not start the payment');
      if (body.data.status !== 'paid') {
        const result = await openRazorpayCheckout(body.data.checkout, headers());
        setPayFailed(!result.ok);
        setMessage(result.ok ? 'Payment verified.' : result.message || 'Payment pending. Check again before retrying.');
      }
      setAmount('');
      await refresh();
    } catch (e) { setPayFailed(true); setMessage(e.message); } finally { setBusy(false); }
  };

  if (error) return <section className="seller-tab-panel"><h2>Fulfilled by Bulkimart</h2><p role="alert">{error}</p><button type="button" className="order-action-btn-sm" onClick={refresh}>Try again</button></section>;
  if (!data) return <section className="seller-tab-panel"><h2>Fulfilled by Bulkimart</h2><p>Loading…</p></section>;
  const { obligation, stock, receipts, charges, rates } = data;
  const outstanding = Number(obligation.outstanding || 0);

  return (
    <section className="seller-tab-panel" aria-label="Fulfilled by Bulkimart">
      <h2>Fulfilled by Bulkimart</h2>
      <p>Bulkimart stores, packs and ships your FBB orders. An approved, active FBB subscription is required for new FBB products and stock pickups. Existing stock, orders, receipts and charges remain available after expiry.</p>
      {data.applicationStatus === 'pending' && <p role="status">FBB application pending: Bulkimart must approve your store before you can purchase a subscription or start FBB operations.</p>}
      {data.applicationStatus === 'rejected' && <p role="status">FBB application not approved. Contact Bulkimart support if you need a review.</p>}
      {data.applicationStatus === 'approved' && data.pickup?.current?.state !== 'active' && <p role="status">FBB approved. Purchase an FBB subscription to add products or request new stock pickups.</p>}
      {data.pickup?.latest?.state === 'expired' && <p role="status">Your FBB subscription has expired. Renew to add FBB products or request new stock; existing stock and orders continue normally.</p>}
      {!(data.programmeOpen ?? data.available) && <p role="status">Fulfilled by Bulkimart is closed to new listings and orders right now. Existing stock, orders and charges continue as usual.</p>}

      <PickupSection data={data} onChanged={refresh} />

      <h3>What you owe</h3>
      <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
        {[['Charged', obligation.charged], ['Reversed', obligation.reversed], ['Paid in advance', obligation.paidInAdvance], ['Deducted from earnings', obligation.settledFromEarnings], ['Outstanding', obligation.outstanding], ['Advance credit', obligation.advanceCredit]]
          .map(([label, value]) => <div key={label}><dt style={{ fontSize: 12 }}>{label}</dt><dd style={{ fontWeight: 700 }}>{money(value)}</dd></div>)}
      </dl>
      <p style={{ fontSize: 12 }}>Anything outstanding is deducted from your eligible earnings before your next payout. You can also pay it now. FBB subscription fees are paid separately and are not included here.</p>
      {outstanding > 0 && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <label>Amount (₹) <input type="number" min="1" max={outstanding} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={busy} /></label>
          <button type="button" className="order-action-btn-sm" onClick={() => setAmount(String(outstanding))} disabled={busy}>Full amount</button>
          <button type="button" className="primary-onboarding-btn" onClick={pay} disabled={busy || !(Number(amount) > 0) || Number(amount) > outstanding}>{busy ? 'Processing…' : 'Pay now'}</button>
        </div>
      )}
      {message && <p role={payFailed ? 'alert' : 'status'} className={`sfbb-notice${payFailed ? ' is-error' : ''}`} style={{ marginTop: 8 }}>{message}</p>}

      <h3>Current rates</h3>
      <FbbChargeSummary preview={rates} />

      <h3>Warehouse stock</h3>
      {stock.length === 0 ? <p>No stock in the warehouse yet.</p> : (
        <table className="seller-table"><thead><tr><th>Product</th><th>Variant</th><th>Warehouse</th><th>For sale</th><th>Reserved for orders</th><th>Returned, awaiting inspection</th><th>Damaged</th></tr></thead>
          <tbody>{stock.map((row) => <tr key={`${row.productId}:${row.variantId}:${row.warehouse?._id}`}><td>{row.productName}</td><td>{row.variantName || '—'}</td><td>{row.warehouse?.name}</td><td>{row.sellable}</td><td>{row.reserved}</td><td>{row.quarantine || 0}</td><td>{row.damaged}</td></tr>)}</tbody>
        </table>
      )}

      <h3>Receipts</h3>
      {receipts.length === 0 ? <p>No receipts yet.</p> : receipts.map((receipt) => (
        <details key={receipt._id} style={{ marginBottom: 6 }}>
          <summary>{receipt.receiptNo} · {receipt.status === 'posted' ? `received ${date(receipt.postedAt)}` : 'being checked'} · {receipt.warehouseId?.name}</summary>
          <table className="seller-table"><thead><tr><th>Product</th><th>Expected</th><th>Received</th><th>Accepted</th><th>Damaged</th><th>Rejected</th><th>Missing</th><th>Note</th></tr></thead>
            <tbody>{receipt.lines.map((line) => <tr key={line._id}><td>{line.productName} {line.variantName ? `(${line.variantName})` : ''}</td><td>{line.expectedQty}</td><td>{line.receivedQty}</td><td>{line.acceptedQty}</td><td>{line.damagedQty}</td><td>{line.rejectedQty}</td><td>{line.missingQty}</td><td>{line.note || ''}</td></tr>)}</tbody>
          </table>
          <p style={{ fontSize: 12 }}>Only accepted units are for sale and charged storage.</p>
        </details>
      ))}

      <h3>Charges</h3>
      {charges.rows.length === 0 ? <p>No charges yet.</p> : (
        <table className="seller-table"><thead><tr><th>Date</th><th>Charge</th><th>For</th><th>Qty</th><th>Rate</th><th>Amount</th><th>Status</th></tr></thead>
          <tbody>{charges.rows.map((row) => <tr key={row._id}><td>{date(row.createdAt)}</td><td>{CHARGE_LABEL[row.type] || row.type}</td><td>{row.orderId?.orderNo || row.receiptId?.receiptNo || '—'}</td><td>{row.qty}</td><td>{money(row.rate)}</td><td>{money(row.amount)}</td><td>{row.status === 'reversed' ? 'Reversed' : 'Charged'}</td></tr>)}</tbody>
        </table>
      )}
    </section>
  );
}
