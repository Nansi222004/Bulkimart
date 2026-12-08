import React, { useState } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import Card from '../../components/Card';
import AppInput from '../../components/AppInput';
import AppButton from '../../components/AppButton';
import OptionPicker from '../../components/OptionPicker';
import DocumentField from '../../components/DocumentField';
import KeyValueRow from '../../components/KeyValueRow';
import { InlineNotice } from '../../components/StateViews';
import { cancelFbbPickup, cancelFbbShipment, pickupFormIssue, requestFbbPickup, startFbbSubscriptionCheckout } from '../../services/fbb.api';
import { openRazorpayCheckout } from '../../services/razorpay';
import { money } from '../../utils/format';
import { colors, radius, spacing, type } from '../../theme';
import { showAlert } from '../../components/AppDialog';

// Native port of the Bulkimart Pickup part of frontend/src/modules/Seller/components/FbbTab.jsx.
// Data: GET /api/sellers/fbb → products (stage, variantOptions), warehouses, shipments, sellerName and `pickup`
// (packages, current / upcoming / pending subscription, canRequestPickup, store address, slots).
const BLUE = [colors.infoLight, '#1e40af'];
const STAGES = {
  waiting_for_stock: ['Waiting for stock', colors.orangeLight, '#b45309', 'Not in the warehouse yet. Request a stock pickup.'],
  pickup_booked: ['Pickup booked', ...BLUE, 'Bulkimart will collect it from you.'],
  on_the_way: ['On the way', ...BLUE, ''],
  being_checked: ['Being checked', ...BLUE, 'The warehouse received it and is counting it.'],
  on_sale: ['On sale', colors.successLight, '#166534', ''],
  out_of_stock: ['Out of stock', colors.errorLight, '#991b1b', 'Everything sold. Request a pickup of more stock.'],
};
const SHIPMENT_STATUS = {
  pickup_requested: ['Requested', colors.orangeLight, '#b45309'], pickup_scheduled: ['Scheduled', ...BLUE], in_transit: ['On the way', ...BLUE],
  received: ['Received', colors.successLight, '#166534'], cancelled: ['Cancelled', colors.errorLight, '#991b1b'],
};
const STEPS = [
  ['Choose FBB', 'Add a product with “Fulfilled by Bulkimart” (or switch an existing product to it).'],
  ['Activate an FBB subscription', 'Choose a plan to enable new FBB products and stock operations. Included pickups are one plan benefit.'],
  ['Request a pickup', 'Tell us what to collect, how many boxes and when. Keep the invoice or challan with the boxes.'],
  ['Bulkimart collects', 'We schedule a rider or driver and tell you who is coming and when.'],
  ['Warehouse checks', 'The warehouse counts what arrived. You see it under Receipts.'],
  ['On sale', 'Accepted units go on sale. Bulkimart packs and ships every order for you.'],
];
const SLOT = { '09-12': '9 AM – 12 PM', '12-15': '12 PM – 3 PM', '15-18': '3 PM – 6 PM', '18-21': '6 PM – 9 PM' };
const day = (d) => (d ? new Date(d).toLocaleDateString('en-IN') : '—');
const isoDay = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const istPlusDays = (n) => new Date(Date.now() + 330 * 60000 + n * 86400000).toISOString().slice(0, 10);
const newKey = () => `fbb-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
const lineText = (l) => `${l.qty} × ${l.productName}${l.variantName && l.variantName !== 'Default' ? ` (${l.variantName})` : ''}`;
const pickupsLabel = (p) => (p.unlimitedPickups || p.includedPickups == null ? 'Unlimited pickups' : `${p.includedPickups} pickup${p.includedPickups === 1 ? '' : 's'}`);
const durationLabel = (days) => ({ 30: '1 month', 90: '3 months', 365: '1 year' }[days] || `${days} days`);
const DATE_OPTIONS = () => Array.from({ length: 15 }, (_, i) => {
  const iso = istPlusDays(i);
  return { value: iso, label: `${i === 0 ? 'Today, ' : i === 1 ? 'Tomorrow, ' : ''}${isoDay(iso)}` };
});

const Pill = ({ label, bg, fg }) => (
  <View style={[styles.pill, { backgroundColor: bg }]}><Text style={[styles.pillText, { color: fg }]}>{label}</Text></View>
);

const courierText = (d) => (d?.method === 'courier' ? ` · Courier ${d.courierName} · AWB ${d.awbNumber}` : '');
/** One line describing where a pickup (or an old self-sent shipment) is. */
const trackText = (s) => {
  if (s.pickupMode !== 'bulkimart_pickup') return `Sent ${day(s.createdAt)} with your own courier${s.courier ? ` · ${s.courier}` : ''}${s.trackingNo ? ` ${s.trackingNo}` : ''}${s.receivedAt ? ` · received ${day(s.receivedAt)}` : ''}`;
  const d = s.pickupDispatch;
  if (s.status === 'pickup_requested') return `Requested ${day(s.createdAt)} · preferred ${isoDay(s.preferredPickupDate)}, ${SLOT[s.preferredSlot] || ''}. Waiting for Bulkimart to schedule it.`;
  if (s.status === 'pickup_scheduled') return d?.method === 'courier' ? `Scheduled for ${isoDay(d.pickupDate)}, ${SLOT[d.slot] || ''}${courierText(d)}` : `Scheduled for ${isoDay(d?.pickupDate)}, ${SLOT[d?.slot] || ''} · ${d?.method === 'rider' ? 'Rider' : 'Driver'} ${d?.driverName || ''}${d?.driverPhone ? ` (${d.driverPhone})` : ''}${d?.vehicleNo ? ` · ${d.vehicleNo}` : ''}`;
  if (s.status === 'in_transit') return `Collected ${day(s.pickedUpAt)} · on the way to the warehouse${courierText(d)}${s.receiptId ? ' · being counted' : ''}`;
  if (s.status === 'received') return `Received ${day(s.receivedAt)}${s.receiptId?.receiptNo ? ` · receipt ${s.receiptId.receiptNo}` : ''}`;
  return `Cancelled ${day(s.cancelledAt)}${s.cancellation?.reason ? ` · ${s.cancellation.reason}` : ''}${s.allowanceRestoredAt ? ' · pickup added back to your package' : ''}`;
};

/** Package cards. Payment goes through Razorpay; the server activates the package only after verifying it. */
function Packages({ plans, renewing, onBought }) {
  const [busyId, setBusyId] = useState('');
  const [message, setMessage] = useState('');
  const buy = async (plan) => {
    setBusyId(plan._id); setMessage('');
    try {
      const started = await startFbbSubscriptionCheckout(plan._id, newKey());
      if (started?.checkout) {
        const result = await openRazorpayCheckout(started.checkout);
        setMessage(result.ok ? 'Payment verified. Your FBB subscription is active.' : result.message || 'Payment not confirmed yet. If money left your account it will be confirmed shortly; do not pay twice.');
      } else setMessage(started?.status === 'paid' ? 'This package is already paid.' : 'This payment cannot continue. Start again.');
      await onBought?.();
    } catch (e) { setMessage(e.message || 'Could not start the payment'); } finally { setBusyId(''); }
  };
  const confirm = (plan) => showAlert(`Buy ${plan.name}?`,
    `${money(plan.price)} · ${durationLabel(plan.durationDays)} · ${pickupsLabel(plan)}${plan.maxWeightKgPerPickup ? ` · up to ${plan.maxWeightKgPerPickup} kg per pickup` : ''}.${renewing ? '\n\nIts pickups can be used straight away once your current pickups run out. Its days start when your current package ends, so you lose no days.' : ''}\n\nThis fee is separate from FBB storage, packaging and fulfilment charges.`,
    [{ text: 'Not now', style: 'cancel' }, { text: `Pay ${money(plan.price)}`, onPress: () => buy(plan) }]);
  if (!plans.length) return <Text style={type.small}>No FBB subscription plans are available right now. Contact Bulkimart support.</Text>;
  return (
    <View style={styles.form}>
      {plans.map((plan) => (
        <View key={plan._id} style={styles.plan}>
          <Text style={type.label}>{plan.name}</Text>
          <Text style={styles.price}>{money(plan.price)} <Text style={type.small}>/ {durationLabel(plan.durationDays)}</Text></Text>
          <Text style={type.small}>{pickupsLabel(plan)}{plan.maxWeightKgPerPickup ? ` · up to ${plan.maxWeightKgPerPickup} kg each` : ''}</Text>
          {plan.description ? <Text style={type.small}>{plan.description}</Text> : null}
          {(plan.benefits || []).map((b) => <Text key={b} style={type.small}>• {b}</Text>)}
          {plan.terms ? <Pressable onPress={() => showAlert('Terms', plan.terms)} accessibilityRole="button"><Text style={styles.link}>Terms</Text></Pressable> : null}
          <AppButton title={busyId === plan._id ? 'Opening payment…' : renewing ? 'Buy this package' : 'Buy package'} small loading={busyId === plan._id} disabled={Boolean(busyId)} onPress={() => confirm(plan)} />
        </View>
      ))}
      {message ? <InlineNotice tone="info">{message}</InlineNotice> : null}
    </View>
  );
}

function SubscriptionCard({ pickup, onChanged }) {
  const [showPlans, setShowPlans] = useState(false);
  const { current, upcoming = [], pending, plans = [] } = pickup;
  return (
    <Card title="Bulkimart FBB Service Subscription">
      {!pickup.eligible ? <InlineNotice tone="info">{pickup.applicationStatus === 'pending' ? 'Your FBB application is awaiting Bulkimart approval. You can review existing records here, but FBB operations are not available yet.' : pickup.applicationStatus === 'rejected' ? 'Your FBB application was not approved. Contact Bulkimart support if you need a review.' : 'FBB is not approved for this store yet.'}</InlineNotice> : null}
      {pickup.eligible && !current ? <InlineNotice tone="info">An active subscription is required before adding FBB products or requesting new stock pickups. Existing stock, orders, receipts and charges remain available.</InlineNotice> : null}
      {!pickup.enabled ? <InlineNotice tone="info">{`Bulkimart Pickup is paused right now${pickup.pausedReason ? `: ${pickup.pausedReason}` : ''}. New pickups and subscription purchases will open again soon. Your stock, orders and charges continue as usual.`}</InlineNotice> : null}
      {current ? (
        <View style={styles.sub}>
          <View style={styles.row}><Text style={[type.label, styles.flex]}>{current.plan?.name}</Text><Pill label="Active FBB subscription" bg={colors.successLight} fg="#166534" /></View>
          <KeyValueRow label="Started" value={isoDay(current.firstDay)} />
          <KeyValueRow label="Expires" value={isoDay(current.lastDay)} />
          <KeyValueRow label="Days left" value={String(current.remainingDays)} />
          <KeyValueRow label="Pickups used" value={current.unlimitedPickups ? `${current.pickupsUsed} (unlimited)` : `${current.pickupsUsed} of ${current.pickupsIncluded}`} />
          <KeyValueRow label="Pickups left" value={current.unlimitedPickups ? 'Unlimited' : String(current.pickupsRemaining)} />
        </View>
      ) : <Text style={type.small}>{pickup.blockedReason}</Text>}
      {upcoming.map((u) => (
        <Text key={u._id} style={type.small}>Next package: {u.plan?.name}, {isoDay(u.firstDay)} to {isoDay(u.lastDay)} · {u.unlimitedPickups ? 'unlimited pickups' : `${u.pickupsRemaining} of ${u.pickupsIncluded} pickups left`} (usable now once your current pickups run out).</Text>
      ))}
      {current && upcoming.length > 0 && pickup.pickupsAvailable != null ? <KeyValueRow label="Pickups you can request now" value={String(pickup.pickupsAvailable)} /> : null}
      {pending ? <InlineNotice tone="warning">Payment for {pending.plan?.name} is not confirmed yet. If you paid, it will be confirmed shortly. Buying the same package again continues that payment.</InlineNotice> : null}
      {pickup.canPurchase ? (current || upcoming.length ? (
        showPlans ? <Packages plans={plans} renewing onBought={async () => { setShowPlans(false); await onChanged?.(); }} />
          : (
            <>
              <Text style={type.small}>Need more pickups? Buy another package: you can use its pickups as soon as these run out, and its days start after your current package ends.</Text>
              <AppButton title="Buy another package" variant="outline" small onPress={() => setShowPlans(true)} />
            </>
          )
      ) : <Packages plans={plans} onBought={onChanged} />) : null}
    </Card>
  );
}

function PickupForm({ data, onDone, onClose }) {
  const products = data.products || [];
  const warehouses = data.warehouses || [];
  const { address, slots = [], current } = data.pickup;
  const limit = current?.plan?.maxWeightKgPerPickup;
  const blank = () => ({ productId: '', variantId: '', qty: '' });
  const [form, setForm] = useState(() => ({ key: newKey(), warehouseId: warehouses[0]?._id ? String(warehouses[0]._id) : '', lines: [blank()], boxes: '', totalWeightKg: '',
    lengthCm: '', widthCm: '', heightCm: '', preferredPickupDate: istPlusDays(1), preferredSlot: slots[0]?.value || '', invoiceNo: '', invoice: null, note: '' }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const digits = (t) => t.replace(/\D/g, '');
  const decimal = (t) => t.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1');
  const setLine = (i, k, v) => setForm((f) => ({
    ...f,
    lines: f.lines.map((l, j) => {
      if (j !== i) return l;
      if (k !== 'productId') return { ...l, [k]: v };
      const options = products.find((p) => String(p._id) === v)?.variantOptions || [];
      return { ...l, productId: v, variantId: options.length === 1 ? String(options[0]._id) : '' };
    }),
  }));
  const missing = pickupFormIssue(form, { maxWeightKg: limit });
  const submit = async () => {
    setBusy(true); setError('');
    try {
      const body = await requestFbbPickup(form);
      await onDone(body?.message || 'Pickup requested.');
    } catch (e) { setError(e.message || 'Could not request the pickup. Try again.'); } finally { setBusy(false); }
  };
  const warehouse = warehouses.find((w) => String(w._id) === form.warehouseId);
  return (
    <Card title="Request stock pickup">
      <View style={styles.form}>
        <View style={styles.warehouse}>
          <Text style={type.label}>Pickup from {address.storeName}</Text>
          <Text style={type.body}>{[address.line, address.city, address.state, address.pincode].filter(Boolean).join(', ')}</Text>
          <Text style={type.small}>{address.contactName} · {address.phone}</Text>
          <Text style={styles.hint}>This is your store address. To change it, edit your store profile first.</Text>
        </View>
        <OptionPicker label="Deliver to warehouse" required value={form.warehouseId} disabled={busy} onChange={(v) => set('warehouseId', v)}
          options={warehouses.map((w) => ({ value: String(w._id), label: `${w.name}${w.address?.city ? ` (${w.address.city})` : ''}` }))} />
        {warehouse ? <Text style={type.small}>Write “{data.sellerName}” and warehouse code {warehouse.code} on every box.</Text> : null}

        {form.lines.map((l, i) => {
          const product = products.find((p) => String(p._id) === l.productId);
          return (
            <View key={i} style={styles.line}>
              <OptionPicker label={`Product ${form.lines.length > 1 ? i + 1 : ''}`.trim()} required value={l.productId} disabled={busy} onChange={(v) => setLine(i, 'productId', v)}
                options={products.map((p) => ({ value: String(p._id), label: p.name }))} />
              {(product?.variantOptions?.length || 0) > 1 ? (
                <OptionPicker label="Variant" required value={l.variantId} disabled={busy} onChange={(v) => setLine(i, 'variantId', v)}
                  options={product.variantOptions.map((v) => ({ value: String(v._id), label: v.name }))} />
              ) : null}
              <AppInput label="Quantity" required keyboardType="number-pad" placeholder="Units" value={l.qty} editable={!busy} onChangeText={(t) => setLine(i, 'qty', digits(t))} />
              {form.lines.length > 1 ? <AppButton title="Remove product" variant="outline" small disabled={busy} onPress={() => set('lines', form.lines.filter((_, j) => j !== i))} /> : null}
            </View>
          );
        })}
        {form.lines.length < products.length ? <AppButton title="+ Add another product" variant="outline" small disabled={busy} onPress={() => set('lines', [...form.lines, blank()])} /> : null}

        <AppInput label="Number of boxes" required keyboardType="number-pad" value={form.boxes} editable={!busy} onChangeText={(t) => set('boxes', digits(t))} />
        <AppInput label={`Approx. total weight (kg)${limit ? ` · max ${limit}` : ''}`} required keyboardType="decimal-pad" value={form.totalWeightKg} editable={!busy} onChangeText={(t) => set('totalWeightKg', decimal(t))} />
        <Text style={type.small}>Largest box (optional, cm)</Text>
        <View style={styles.row}>
          {[['lengthCm', 'Length'], ['widthCm', 'Width'], ['heightCm', 'Height']].map(([k, label]) => (
            <View key={k} style={styles.flex}><AppInput label={label} keyboardType="number-pad" value={form[k]} editable={!busy} onChangeText={(t) => set(k, digits(t))} /></View>
          ))}
        </View>

        <OptionPicker label="Preferred date" required value={form.preferredPickupDate} disabled={busy} onChange={(v) => set('preferredPickupDate', v)} options={DATE_OPTIONS()} />
        <OptionPicker label="Preferred time" required value={form.preferredSlot} disabled={busy} onChange={(v) => set('preferredSlot', v)} options={slots} />
        <Text style={type.small}>Bulkimart confirms the actual date and time when it schedules the pickup.</Text>

        <AppInput label="Invoice / challan number" required value={form.invoiceNo} maxLength={80} editable={!busy} onChangeText={(t) => set('invoiceNo', t)} />
        <DocumentField label="Invoice or challan" hint="PDF, JPG or PNG, up to 5 MB" required value={form.invoice} disabled={busy} onChange={(doc) => set('invoice', doc)}
          error={form.invoice && missing === 'Attach the invoice as a PDF, JPG or PNG.' ? missing : null} />
        <AppInput label="Note for the rider (optional)" placeholder="e.g. Shop shutter opens at 10" value={form.note} maxLength={300} editable={!busy} onChangeText={(t) => set('note', t)} />

        {missing ? <Text style={type.small}>To continue: {missing}</Text> : null}
        {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
        <AppButton title={busy ? 'Requesting…' : 'Request pickup'} loading={busy} disabled={busy || Boolean(missing)} onPress={submit} />
        <AppButton title="Cancel" variant="outline" disabled={busy} onPress={onClose} />
        <Text style={type.small}>Uses 1 pickup from your package{current?.unlimitedPickups ? ' (unlimited)' : current ? ` (${current.pickupsRemaining} left)` : ''}. If you cancel before it is collected, you get it back.</Text>
      </View>
    </Card>
  );
}

export default function FbbSendStock({ data, onChanged }) {
  const products = data?.products || [];
  const warehouses = data?.warehouses || [];
  const shipments = data?.shipments || [];
  const pickup = data?.pickup;
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');
  const needStock = products.filter((p) => p.stage === 'waiting_for_stock' || p.stage === 'out_of_stock').length;
  const canOpen = Boolean(pickup && data?.available && pickup.canRequestPickup && pickup.addressComplete && products.length && warehouses.length);
  const why = !pickup ? 'Bulkimart Pickup is not available in this version yet. Update the app or try again later.' : !data?.available ? 'FBB application approval and an active subscription are required for new stock operations.' : !pickup.canRequestPickup ? pickup.blockedReason : !products.length ? 'Add an FBB product first.'
    : !warehouses.length ? 'No Bulkimart warehouse is open right now.' : !pickup.canRequestPickup ? pickup.blockedReason
      : !pickup.addressComplete ? `Add your store ${(pickup.addressMissing || []).join(', ')} in your profile first.` : null;

  const run = async (s, fn, done) => {
    setBusyId(s._id); setNotice('');
    try { await fn(); setNotice(done); await onChanged?.(); } catch (e) { setNotice(e.message || 'Could not cancel'); } finally { setBusyId(''); }
  };
  const cancel = (s) => (s.pickupMode === 'bulkimart_pickup'
    ? showAlert('Cancel pickup', `Cancel ${s.shipmentNo}? Bulkimart will not come to collect it, and the pickup is added back to your package.`, [
      { text: 'Keep pickup', style: 'cancel' },
      { text: 'Cancel pickup', style: 'destructive', onPress: () => run(s, () => cancelFbbPickup(s._id), 'Pickup cancelled.') },
    ])
    : showAlert('Cancel shipment', `Cancel ${s.shipmentNo}? Only do this if you did not send it.`, [
      { text: 'Keep', style: 'cancel' },
      { text: 'Cancel shipment', style: 'destructive', onPress: () => run(s, () => cancelFbbShipment(s._id), 'Shipment cancelled.') },
    ]));
  const cancellable = (s) => (s.pickupMode === 'bulkimart_pickup' ? ['pickup_requested', 'pickup_scheduled'].includes(s.status) : s.status === 'in_transit' && !s.receiptId);

  return (
    <>
      <Card title="How it works">
        {STEPS.map(([title, text], i) => (
          <View key={title} style={styles.step}>
            <View style={styles.num}><Text style={styles.numText}>{i + 1}</Text></View>
            <View style={styles.flex}><Text style={type.label}>{title}</Text><Text style={type.small}>{text}</Text></View>
          </View>
        ))}
      </Card>

      {pickup ? <SubscriptionCard pickup={pickup} onChanged={onChanged} /> : null}

      {open && canOpen ? (
        <PickupForm data={data} onClose={() => setOpen(false)} onDone={async (msg) => { setOpen(false); setNotice(msg); await onChanged?.(); }} />
      ) : (
        <Card title="Request stock pickup">
          {why ? <Text style={type.small}>{why}</Text> : null}
          <AppButton title="🚚 Request stock pickup" disabled={!canOpen} onPress={() => { setOpen(true); setNotice(''); }} />
        </Card>
      )}
      {notice ? <InlineNotice tone="success">{notice}</InlineNotice> : null}

      {shipments.length ? (
        <Card title="Your pickups">
          {shipments.map((s) => {
            const [label, bg, fg] = SHIPMENT_STATUS[s.status] || [s.status, colors.surface, colors.textSecondary];
            return (
              <View key={s._id} style={styles.product}>
                <View style={styles.flex}>
                  <Text style={type.label}>{s.shipmentNo}{s.warehouseId?.name ? ` · ${s.warehouseId.name}` : ''}</Text>
                  <Text style={type.small}>{s.lines.map(lineText).join(', ')}</Text>
                  <Text style={type.small}>{trackText(s)}</Text>
                  {cancellable(s) ? (
                    <Pressable onPress={() => cancel(s)} disabled={busyId === s._id} accessibilityRole="button"><Text style={styles.cancel}>{s.pickupMode === 'bulkimart_pickup' ? 'Cancel pickup' : 'Cancel shipment'}</Text></Pressable>
                  ) : null}
                </View>
                <Pill label={label} bg={bg} fg={fg} />
              </View>
            );
          })}
        </Card>
      ) : null}

      <Card title={needStock ? `Your FBB products · ${needStock} need stock` : 'Your FBB products'}>
        {!products.length ? <Text style={type.small}>You have no FBB products yet. Add a product and choose “Fulfilled by Bulkimart” as the delivery method.</Text> : products.map((p) => {
          const [label, bg, fg, help] = STAGES[p.stage] || [p.stage, colors.surface, colors.textSecondary, ''];
          const detail = p.stage === 'on_sale' ? `${p.forSale} for sale${p.reserved ? ` · ${p.reserved} in orders` : ''}${p.onTheWay ? ` · ${p.onTheWay} on the way` : ''}`
            : p.stage === 'on_the_way' ? `${p.onTheWay} units on the way to the warehouse` : help;
          return (
            <View key={p._id} style={styles.product}>
              {p.image ? <Image source={{ uri: p.image }} style={styles.thumb} /> : <View style={[styles.thumb, styles.thumbEmpty]}><Text>📦</Text></View>}
              <View style={styles.flex}>
                <Text style={type.label} numberOfLines={2}>{p.name}</Text>
                <Text style={type.small}>{(p.variants || []).join(', ') || 'Single variant'} · added {day(p.addedAt)}{p.listing === 'pending' ? ' · awaiting approval' : p.listing === 'draft' ? ' · draft' : ''}</Text>
                {detail ? <Text style={type.small}>{detail}</Text> : null}
              </View>
              <Pill label={label} bg={bg} fg={fg} />
            </View>
          );
        })}
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, gap: 2 },
  row: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  form: { gap: spacing.md },
  line: { gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  step: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start', paddingVertical: spacing.xs },
  num: { width: 26, height: 26, borderRadius: 13, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  numText: { color: colors.white, fontWeight: '800', fontSize: 13 },
  warehouse: { gap: 4, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.aquaLight, borderWidth: 1, borderColor: '#bae6fd' },
  plan: { gap: 4, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.white },
  price: { fontSize: 20, fontWeight: '800', color: colors.text },
  sub: { gap: 2, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.successLight, marginBottom: spacing.sm },
  link: { color: colors.primaryDark, fontWeight: '700', fontSize: 14 },
  hint: { fontSize: 12, color: '#0369a1', marginTop: 4 },
  cancel: { color: colors.error, fontWeight: '700', fontSize: 13, marginTop: 4 },
  product: { flexDirection: 'row', gap: spacing.md, alignItems: 'center', paddingVertical: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border },
  thumb: { width: 46, height: 46, borderRadius: radius.sm, backgroundColor: colors.surface },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 4 },
  pillText: { fontSize: 11, fontWeight: '700' },
});
