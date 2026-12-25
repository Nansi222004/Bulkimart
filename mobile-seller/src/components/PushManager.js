import React, { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { navigateTo } from '../navigation/navigationRef';
import { isQuickOrderDelayPush, isQuickOrderPush, isQuickOrderRingStop, isSellerNewOrderPush, notificationTarget } from '../utils/notificationRouting';
import { getInitialNotification, onForegroundMessage, onNotificationOpened, onTokenRefresh, syncPushIfEnabled } from '../services/push';
import { announceDelay, isRingExpired, ringOrder, stopOrderRing, stopRingingNow, takeLaunchOrder, takeOverOrderRing } from '../services/orderAlert';
import { showBanner } from './AppDialog';
import QuickOrderAlert from './QuickOrderAlert';

/**
 * Mounted only inside the approved seller stack, so every target screen exists.
 * - Registers this device for push on sign-in (unless the seller turned it off); follows token refreshes.
 * - Notification tapped (background / app closed) → open the matching screen and stop the tray ringtone.
 * - New Quick order with the app minimised or closed (native QuickOrderMessagingService / QuickOrderLauncher): the
 *   app opens by itself (or the seller taps the alert) → the order pop-up, ringing in the app until the order is
 *   accepted / rejected, cancelled or past its deadline (QA #51). Past the deadline it just opens the order.
 * - Foreground message:
 *   - new seller order → the order pop-up (Accept / Reject right there); Quick Commerce also rings;
 *   - accepted Quick order not packed in time → short ring, "Order … is delayed" said aloud + a pop-up;
 *   - "stop ringing" (accepted / cancelled, maybe on another device) → stop that order's ring;
 *   - anything else → a banner at the top of the screen (tap to open); it hides by itself and never blocks.
 *   Android doesn't show a tray notification while the app is open.
 */
export default function PushManager() {
  const [quickOrder, setQuickOrder] = useState(null);

  useEffect(() => {
    let active = true;
    syncPushIfEnabled().catch(() => {});
    // Opened for a new Quick order (by itself, over the lock screen, or by tapping its notification): while it can
    // still be accepted, show the order pop-up and ring in the app; afterwards just open the order.
    const openLaunchOrder = () => takeLaunchOrder().then((launch) => {
      const orderId = launch?.orderId ? String(launch.orderId) : '';
      if (!active || !orderId) return;
      const until = Number(launch.ringUntil);
      if (Number.isFinite(until) && until > Date.now()) {
        takeOverOrderRing(orderId, until);
        setQuickOrder({
          kind: 'new', orderType: launch.orderType || 'grocery', target: { screen: 'OrderDetail', params: { id: orderId } },
          orderId, ringUntil: String(until), title: launch.title || undefined, body: launch.body || '', key: `launch-${orderId}-${Date.now()}`,
        });
        return;
      }
      setTimeout(() => navigateTo({ screen: 'OrderDetail', params: { id: orderId } }), 300);
    });
    openLaunchOrder();
    const appState = AppState.addEventListener('change', (state) => { if (state === 'active') openLaunchOrder(); });
    const unsubscribers = [
      () => appState.remove(),
      onTokenRefresh(),
      onNotificationOpened((message) => { stopRingingNow(); navigateTo(notificationTarget(message?.data)); }),
      onForegroundMessage((message) => {
        const data = message?.data || {};
        if (isQuickOrderRingStop(data)) {
          stopOrderRing(data.orderId);
          setQuickOrder((current) => (current?.orderId === String(data.orderId) ? null : current));
          return;
        }
        const target = notificationTarget(data);
        const title = message?.notification?.title || data.title;
        const body = message?.notification?.body || data.body || '';
        if (isQuickOrderDelayPush(data)) {
          announceDelay(data.speak || title);
          // A new order's pop-up waiting for Accept is not replaced by a reminder about another order.
          setQuickOrder((current) => (current && current.kind !== 'delayed' && current.orderId !== String(data.orderId) ? current
            : { kind: 'delayed', target, orderId: String(data.orderId || ''), title, body, key: message?.messageId || String(Date.now()) }));
          return;
        }
        // Arrived after its accept deadline: a plain banner (below), no ring and no Accept pop-up.
        if (isQuickOrderPush(data) && !isRingExpired(data.ringUntil)) {
          ringOrder(data.orderId, data.ringUntil);
          setQuickOrder({
            kind: 'new', orderType: data.orderType, target, orderId: String(data.orderId || ''), ringUntil: data.ringUntil, title, body,
            key: message?.messageId || String(Date.now()),
          });
          return;
        }
        if (isSellerNewOrderPush(data) && !isRingExpired(data.ringUntil)) {
          setQuickOrder({ kind: 'new', orderType: data.orderType, target, orderId: String(data.orderId || ''), title, body,
            key: message?.messageId || String(Date.now()) });
          return;
        }
        showBanner({
          title: message?.notification?.title || data.title || 'Bulkimart Seller',
          body: message?.notification?.body || data.body || '',
          onPress: target ? () => navigateTo(target) : undefined,
        });
      }),
    ];
    getInitialNotification().then((message) => {
      if (!active || !message) return;
      stopRingingNow();
      setTimeout(() => navigateTo(notificationTarget(message.data)), 300);
    }).catch(() => {});
    return () => { active = false; unsubscribers.forEach((u) => { try { u?.(); } catch { /* already removed */ } }); };
  }, []);

  return (
    <QuickOrderAlert
      alert={quickOrder}
      onClose={() => setQuickOrder(null)}
      onView={() => { const target = quickOrder?.target; setQuickOrder(null); if (target) navigateTo(target); }}
      // Rejecting needs a reason: open the order with its reason box already shown.
      onReject={() => { const id = quickOrder?.orderId; setQuickOrder(null); if (id) navigateTo({ screen: 'OrderDetail', params: { id, openReject: true } }); }}
    />
  );
}
