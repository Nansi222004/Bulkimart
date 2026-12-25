import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, ToastAndroid, View } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import AppInput from '../../components/AppInput';
import DatePickerField from '../../components/DatePickerField';
import { isValidIsoDate, todayIso } from '../../utils/dateFormat';
import { ErrorView, InlineNotice, LoadingView } from '../../components/StateViews';
import useApiResource from '../../hooks/useApiResource';
import ReasonPrompt from '../../components/ReasonPrompt';
import { createShiprocketShipment, dispatchExternalCourier, getFulfillmentOptions, getSellerCancelStanding, selectManualFulfillment, startSelfDelivery } from '../../services/fulfillment.api';
import { getSellerOrder, updateOrderStatus } from '../../services/seller.api';
import { actionsFor, cancelWarning } from '../../utils/orderAmounts';
import { addressText } from '../../utils/format';
import { colors, radius, spacing, type } from '../../theme';
import { confirmDialog, showAlert } from '../../components/AppDialog';

// Native port of the "Choose delivery method" panel in OrdersTab.jsx, opened by a server `setup` action.
// Eligibility, the rider count and the courier quote all come from GET /fulfillment-options; the server re-checks on submit.
// Riders are assigned automatically (fewest orders today first, a few at a time): the seller sees only how many are online.
const DIMENSIONS = ['length', 'breadth', 'height'];

export default function FulfillmentScreen({ route, navigation }) {
  const { orderId, orderNo, channel } = route.params;
  const loader = useCallback(() => getFulfillmentOptions(orderId), [orderId]);
  const { data: options, error, loading, refreshing, refresh, reload } = useApiResource(loader, [loader]);
  const [choice, setChoice] = useState(null);
  const [size, setSize] = useState({ length: '', breadth: '', height: '' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [courier, setCourier] = useState({ courierName: '', awb: '', trackingUrl: '', dispatchDate: new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10) }); // today in India
  const [cancelPrompt, setCancelPrompt] = useState(null); // { version, warning }

  React.useEffect(() => { navigation.setOptions({ title: orderNo ? `Delivery · ${orderNo}` : 'Choose delivery method' }); }, [navigation, orderNo]);
  // Start from the package size saved on the listing (single-item orders only); the seller can still change it.
  const suggested = options?.shiprocket?.suggestedPackage;
  React.useEffect(() => {
    if (!suggested) return;
    setSize((s) => (DIMENSIONS.some((k) => s[k]) ? s : Object.fromEntries(DIMENSIONS.map((k) => [k, String(suggested[k])]))));
  }, [suggested?.length, suggested?.breadth, suggested?.height]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading && !options) return <LoadingView message="Checking delivery eligibility…" />;
  if (!options) return <ErrorView message={error || 'Could not evaluate fulfillment options'} onRetry={reload} />;

  const manual = options.manual || {};
  const ship = options.shiprocket || {};
  const online = Number(manual.onlineRiderCount ?? manual.eligibleRiderCount ?? 0);
  const self = options.selfDelivery || {};
  const isQuick = channel === 'grocery';
  // Self Delivery: rider or the seller's own courier, never Bulkimart's Shiprocket.
  const selfDelivery = options.deliveryMethod === 'self_delivery';
  const external = options.external || {};
  // A Quick order is always carried by a Bulkimart rider: no courier choice.
  const choices = [['manual', 'Bulkimart delivery', 'Bulkimart delivery partners'],
    ...(isQuick ? [] : selfDelivery ? [['external', 'Your own courier', 'You book it; enter tracking']] : [['shiprocket', 'Shiprocket', 'Courier shipment']])];
  const picked = choices.length === 1 ? 'manual' : choice;

  const finish = (body) => {
    ToastAndroid.show(body?.message || 'Delivery method saved', ToastAndroid.LONG);
    if (navigation.isFocused()) navigation.goBack(); // Not when the seller already left. The order detail re-reads the order when it regains focus.
  };

  const confirmManual = async () => {
    setBusy(true); setMessage('');
    try { finish(await selectManualFulfillment(orderId)); }
    catch (e) { setMessage(e.message || 'Could not select manual delivery'); }
    finally { setBusy(false); }
  };

  // No rider took it (or none is online): the store delivers it, and the customer's OTP completes it.
  const confirmSelfDelivery = async () => {
    const yes = await confirmDialog({ title: 'Deliver it yourself?', confirmLabel: 'I will deliver it',
      message: `Riders will stop getting this order. The customer gets a 4-digit delivery code: ask for it at the door and enter it to complete the delivery. You keep the delivery charge.${route.params.paymentMethod === 'cod' ? ' This is cash on delivery: you collect the cash and keep it. Bulkimart’s share comes out of your next payout (or pay it now under Store cash).' : ''}` });
    if (!yes) return;
    setBusy(true); setMessage('');
    try { finish(await startSelfDelivery(orderId)); }
    catch (e) { setMessage(e.message || 'Could not start self delivery'); refresh(); }
    finally { setBusy(false); }
  };

  // No rider took it: the store may cancel it with a reason (counted like any accepted-order cancellation).
  // The server decides whether it still can (a rider may have just accepted), using the order's latest version.
  const startCancel = async () => {
    setBusy(true); setMessage('');
    try {
      const fresh = (await getSellerOrder(orderId))?.data;
      if (!actionsFor(fresh).some((a) => a.reject)) { setMessage('This order can no longer be cancelled here (a rider may have accepted it). Go back to the order to see its status.'); refresh(); return; }
      const standing = await getSellerCancelStanding().catch(() => null);
      setCancelPrompt({ version: fresh.version, warning: cancelWarning(standing) });
    } catch (e) { setMessage(e.message || 'Could not check this order. Please retry.'); }
    finally { setBusy(false); }
  };

  const submitCancel = async ({ reason }) => {
    setBusy(true);
    try { const body = await updateOrderStatus(orderId, 'cancelled', { version: cancelPrompt.version, reason }); setCancelPrompt(null); finish(body); }
    catch (e) { setCancelPrompt(null); setMessage(e.message || 'Could not cancel this order'); refresh(); }
    finally { setBusy(false); }
  };

  const confirmExternal = async () => {
    setMessage('');
    if (courier.courierName.trim().length < 2) return setMessage('Enter the courier company name.');
    if (courier.awb.trim().length < 3) return setMessage('Enter the tracking ID / AWB number.');
    if (!/^https:\/\//i.test(courier.trackingUrl.trim())) return setMessage('Enter the tracking link, starting with https://');
    if (!isValidIsoDate(courier.dispatchDate)) return setMessage('Choose a valid dispatch date.');
    setBusy(true);
    try { finish(await dispatchExternalCourier(orderId, { ...courier, courierName: courier.courierName.trim(), awb: courier.awb.trim(), trackingUrl: courier.trackingUrl.trim() })); }
    catch (e) { setMessage(e.message || 'Could not save the courier hand-off'); }
    finally { setBusy(false); }
  };

  const confirmShiprocket = () => {
    setMessage('');
    if (DIMENSIONS.some((k) => !Number.isFinite(Number(size[k])) || Number(size[k]) <= 0.5 || Number(size[k]) > 500)) {
      setMessage('Enter dimensions greater than 0.5 cm and at most 500 cm'); return;
    }
    showAlert('Create Shiprocket shipment', 'Book a courier for this parcel? Bulkimart pays the courier charge. The customer\'s total stays unchanged.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Create shipment', onPress: async () => {
        setBusy(true);
        try {
          const pkg = Object.fromEntries(DIMENSIONS.map((k) => [k, Number(size[k])]));
          finish(await createShiprocketShipment(orderId, pkg, ship.quote.courierCharge));
        } catch (e) { setMessage(e.message || 'Shipment creation failed'); refresh(); }
        finally { setBusy(false); }
      } },
    ]);
  };

  return (
    <Screen refreshing={refreshing} onRefresh={refresh}>
      <Text style={type.small}>Arrange fulfilment for this order. Eligibility is checked again by the server when you confirm.</Text>
      {choices.length > 1 ? <View style={styles.choices} accessibilityRole="radiogroup">
        {choices.map(([value, title, hint]) => (
          <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: choice === value }} disabled={busy}
            onPress={() => { setChoice(value); setMessage(''); }} style={[styles.choice, choice === value && styles.choiceActive]}>
            <Text style={[type.label, choice === value && styles.activeText]}>{title}</Text>
            <Text style={type.small}>{hint}</Text>
          </Pressable>
        ))}
      </View> : null}

      {picked === 'manual' ? (<>
        <Card title="Bulkimart riders" right={<AppButton small variant="ghost" title="Refresh" onPress={refresh} disabled={busy} />}>
          <View style={styles.countRow}>
            <Text style={styles.count}>{online}</Text>
            <Text style={[type.label, styles.flex]}>{online === 1 ? 'rider online near you' : 'riders online near you'}</Text>
          </View>
          <Text style={type.small}>Riders are chosen automatically: the order goes to a few nearby riders at a time, riders with fewer orders today first. The first to accept picks it up.</Text>
          {manual.notice ? <InlineNotice tone="warning">{manual.notice}</InlineNotice> : null}
          {manual.newRound ? <InlineNotice tone="warning">No rider has taken this order yet. Send it to riders again, deliver it yourself, or cancel it with a reason.</InlineNotice> : null}
          {!manual.available && manual.reason ? <InlineNotice tone="warning">{manual.reason}</InlineNotice> : null}
          <AppButton title={manual.newRound ? 'Send to riders again' : 'Send to riders'} loading={busy} disabled={!manual.available} onPress={confirmManual} />
          <AppButton small variant="ghost" title="Check store pickup location" onPress={() => navigation.navigate('PickupSync')} />
        </Card>
        {self.available ? (
          <Card title="Deliver it yourself">
            <Text style={type.small}>No rider is available. Your store can deliver this order: the customer gets a delivery code, and you enter it at the door to complete the order. You keep the delivery charge.</Text>
            <AppButton variant="outline" title="I will deliver it myself" loading={busy} onPress={confirmSelfDelivery} />
          </Card>
        ) : null}
        {manual.newRound ? (
          <Card title="Cancel this order">
            <Text style={type.small}>Can’t send it again or deliver it yourself? Cancel it with a reason. The customer is told why and refunded if they paid online, and the stock goes back to your shelf.</Text>
            <AppButton variant="danger" title="Cancel order" loading={busy} onPress={startCancel} />
          </Card>
        ) : null}
      </>) : null}

      {picked === 'external' && selfDelivery ? (
        <Card title="Your own courier">
          <Text style={type.small}>You book and pay the courier. Enter its tracking details so the customer can follow the parcel, then update the status as it is delivered.</Text>
          <AppInput label="Courier company" value={courier.courierName} maxLength={60} editable={!busy} onChangeText={(t) => setCourier((c) => ({ ...c, courierName: t }))} />
          <AppInput label="Tracking ID / AWB number" value={courier.awb} maxLength={40} autoCapitalize="characters" editable={!busy} onChangeText={(t) => setCourier((c) => ({ ...c, awb: t }))} />
          <AppInput label="Tracking link (https://…)" value={courier.trackingUrl} maxLength={500} autoCapitalize="none" keyboardType="url" editable={!busy} onChangeText={(t) => setCourier((c) => ({ ...c, trackingUrl: t }))} />
          <DatePickerField label="Dispatch date" value={courier.dispatchDate} maxDate={todayIso()} disabled={busy} onChange={(d) => setCourier((c) => ({ ...c, dispatchDate: d }))} />
          {!external.available && external.reason ? <InlineNotice tone="warning">{external.reason}</InlineNotice> : null}
          <AppButton title="Confirm hand-off to courier" loading={busy} disabled={!external.available} onPress={confirmExternal} />
        </Card>
      ) : null}

      {picked === 'shiprocket' && !selfDelivery && !isQuick ? (
        <Card title="Shiprocket shipment">
          <Text style={type.small}>Pickup from: {addressText(ship.verifiedPickup || options.pickup)}</Text>
          {!ship.pickupLinked ? <AppButton small variant="outline" title="Check or retry pickup registration" onPress={() => navigation.navigate('PickupSync')} /> : null}
          <Text style={type.small}>{ship.reason || 'Serviceability is checked before any shipment is created.'}</Text>
          <Text style={type.small}>Weight from order item snapshots: {ship.packageWeightKg || 'Unavailable'} kg</Text>
          {ship.quote ? (
            <InlineNotice tone="info">Courier charge is paid by Bulkimart. Nothing is deducted from your earnings for it.</InlineNotice>
          ) : null}
          <View style={styles.dims}>
            {DIMENSIONS.map((k) => (
              <AppInput key={k} style={styles.flex} label={`${{ length: 'Length', breadth: 'Width', height: 'Height' }[k]} (cm)`} keyboardType="decimal-pad" value={size[k]} editable={!busy}
                onChangeText={(t) => setSize((s) => ({ ...s, [k]: t.replace(/[^0-9.]/g, '') }))} />
            ))}
          </View>
          {ship.suggestedPackage ? <Text style={type.small}>Filled in from the package size saved on this product. Measure the packed parcel and correct it if needed.</Text> : null}
          <AppButton title="Create Shiprocket shipment" loading={busy}
            disabled={!ship.available || !ship.quote}
            onPress={confirmShiprocket} />
        </Card>
      ) : null}

      {message ? <InlineNotice tone="error">{message}</InlineNotice> : null}

      <ReasonPrompt visible={!!cancelPrompt} busy={busy} title="Cancel this order?" message={cancelPrompt?.warning}
        fields={[{ key: 'reason', label: 'Reason for cancellation', multiline: true }]}
        confirmLabel="Cancel order" confirmVariant="danger" cancelLabel="Keep order"
        onCancel={() => setCancelPrompt(null)} onSubmit={submitCancel} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  choices: { flexDirection: 'row', gap: spacing.md },
  choice: { flex: 1, borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.lg, padding: spacing.lg, backgroundColor: colors.white, gap: 2 },
  choiceActive: { borderColor: colors.primaryDark, backgroundColor: colors.aquaLight },
  activeText: { color: colors.primaryDark },
  countRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  count: { fontSize: 32, fontWeight: '800', color: colors.primaryDark, minWidth: 44 },
  flex: { flex: 1 },
  dims: { flexDirection: 'row', gap: spacing.sm },
});
