import React, { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, ToastAndroid, Vibration, View } from 'react-native';
import { Text } from './AppText';
import AppButton from './AppButton';
import { getSellerOrder, updateOrderStatus } from '../services/seller.api';
import { stopOrderRing } from '../services/orderAlert';
import { sellerOrderTotal } from '../utils/orderAmounts';
import { orderMoney } from '../utils/format';
import { colors, radius, spacing, type } from '../theme';

const notify = (message) => ToastAndroid.show(message, ToastAndroid.LONG);

/** Seconds left until `until` (epoch ms), or null without a deadline. */
function useSecondsLeft(until) {
  const deadline = Number(until);
  const left = () => (Number.isFinite(deadline) && deadline > 0 ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) : null);
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    setSeconds(left());
    if (!Number.isFinite(deadline) || deadline <= 0) return undefined;
    const timer = setInterval(() => setSeconds(left()), 1000);
    return () => clearInterval(timer);
  }, [deadline]); // eslint-disable-line react-hooks/exhaustive-deps
  return seconds;
}

const clock = (s) => (s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s}s`);

function itemsText(items = []) {
  const shown = items.slice(0, 3).map((i) => `${i.name} × ${i.qty}`).join(', ');
  return items.length > 3 ? `${shown} +${items.length - 3} more` : shown;
}

/**
 * The seller's order pop-up while the app is open (PushManager), laid out like the rider's "New delivery request".
 *
 * kind 'new': a new Quick Commerce order. Countdown to the accept deadline, the order total and payment, the items
 * and the delivery area, with Accept and Reject right here (Reject opens the order to give a reason). The ring
 * belongs to the order (services/orderAlert ringOrder): closing this keeps it ringing until the order is accepted
 * or rejected, cancelled, or the deadline passes (QA #51).
 * kind 'delayed': an accepted Quick order is not packed in time; the phone has already rung and said so aloud.
 */
export default function QuickOrderAlert({ alert, onView, onClose, onReject }) {
  const [order, setOrder] = useState(null);
  const [busy, setBusy] = useState(false);
  const delayed = alert?.kind === 'delayed';
  const seconds = useSecondsLeft(delayed ? null : alert?.ringUntil);

  useEffect(() => {
    if (!alert) return undefined;
    Vibration.vibrate([0, 600, 400, 600]);
    return () => Vibration.cancel();
  }, [alert]);

  useEffect(() => {
    setOrder(null);
    if (!alert?.orderId) return undefined;
    let alive = true;
    getSellerOrder(alert.orderId).then((body) => { if (alive && body?.data) setOrder(body.data); }).catch(() => {});
    return () => { alive = false; };
  }, [alert?.orderId, alert?.key]);

  // The deadline passed: the server cancels the order, so the pop-up goes.
  useEffect(() => { if (seconds === 0) onClose(); }, [seconds]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!alert) return null;
  const waiting = !delayed && (!order || order.status === 'placed');
  const accept = async () => {
    if (!order) return;
    setBusy(true);
    try {
      const body = await updateOrderStatus(order._id, 'confirmed', { version: order.version });
      stopOrderRing(order._id);
      notify(body?.message || 'Order accepted. Start packing it.');
      onView();
    } catch (e) {
      notify(e.message || 'Could not accept this order');
      if (e.status === 409 || e.status === 404) onClose();
    } finally { setBusy(false); }
  };

  const total = order ? sellerOrderTotal(order) : null;
  const cod = order?.paymentMethod === 'cod';
  const area = [order?.shippingAddress?.city, order?.shippingAddress?.pincode].filter(Boolean).join(' - ');

  return (
    <Modal transparent animationType="slide" visible onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={[styles.badge, delayed && styles.badgeLate]}>{delayed ? '⏰ ORDER DELAYED' : 'NEW QUICK ORDER'}</Text>
            {seconds != null ? <Text style={[styles.timer, seconds <= 60 && styles.timerLow]}>{clock(seconds)}</Text> : null}
          </View>

          <View style={[styles.amountBox, delayed && styles.amountLate]}>
            {delayed ? (
              <>
                <Text style={styles.lateTitle}>{alert.title || 'Quick order is delayed'}</Text>
                {alert.body ? <Text style={[type.body, styles.center]}>{alert.body}</Text> : null}
              </>
            ) : (
              <>
                <Text style={type.small}>{total?.label || 'Order total'}</Text>
                <Text style={styles.amount}>{total ? orderMoney(total.value) : '…'}</Text>
                <Text style={type.small}>{order ? `${order.items?.length || 0} item${order.items?.length === 1 ? '' : 's'}` : alert.body || 'Loading order…'}</Text>
              </>
            )}
          </View>

          {order ? (
            <View style={styles.rows}>
              <Row label="Order" value={order.orderNo} />
              {!delayed ? <Row label="Payment" value={cod ? `Cash on delivery — ${orderMoney(order.pricing?.totalAmount)}` : 'Paid online'} strong tone={cod ? colors.orangeDark : colors.success} /> : null}
              <Row label="Items" value={itemsText(order.items)} />
              {area ? <Row label="Deliver to" value={area} /> : null}
            </View>
          ) : null}

          {waiting ? (
            <View style={styles.buttons}>
              <AppButton title="Reject" variant="danger" onPress={onReject} disabled={busy || !order} style={styles.flex} />
              <AppButton title="Accept" onPress={accept} loading={busy} disabled={!order} style={styles.flex} />
            </View>
          ) : (
            <View style={styles.buttons}>
              <AppButton title="Close" variant="outline" onPress={onClose} style={styles.flex} />
              <AppButton title="Open order" variant={delayed ? 'accent' : 'primary'} onPress={onView} style={styles.flex} />
            </View>
          )}
          {waiting ? (
            <Pressable onPress={onView} accessibilityRole="button" style={styles.link}>
              <Text style={styles.linkText}>View full order ›</Text>
            </Pressable>
          ) : null}
          {waiting ? <Text style={[type.small, styles.center]}>It keeps ringing until you accept or reject.</Text> : null}
        </View>
      </View>
    </Modal>
  );
}

function Row({ label, value, strong, tone }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, strong && styles.rowStrong, tone ? { color: tone } : null]}>{value || '—'}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.white, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: spacing.lg, paddingBottom: spacing.xl, gap: spacing.md },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  badge: { color: colors.orangeDark, fontWeight: '800', fontSize: 16, letterSpacing: 0.5 },
  badgeLate: { color: colors.error },
  timer: { fontSize: 30, fontWeight: '800', color: colors.deepBlue },
  timerLow: { color: colors.error },
  amountBox: { backgroundColor: '#eff8ff', borderRadius: radius.lg, paddingVertical: spacing.lg, paddingHorizontal: spacing.md, alignItems: 'center', gap: 2 },
  amountLate: { backgroundColor: colors.errorLight },
  amount: { fontSize: 36, fontWeight: '800', color: colors.deepBlue },
  lateTitle: { fontSize: 20, fontWeight: '800', color: colors.error, textAlign: 'center' },
  rows: { gap: spacing.sm },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md },
  rowLabel: { fontSize: 15, color: colors.textSecondary },
  rowValue: { flex: 1, fontSize: 15, color: colors.text, textAlign: 'right' },
  rowStrong: { fontWeight: '800' },
  buttons: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.xs },
  flex: { flex: 1 },
  link: { alignSelf: 'center', paddingVertical: spacing.xs },
  linkText: { color: colors.primaryDark, fontWeight: '700', fontSize: 15 },
  center: { textAlign: 'center' },
});
