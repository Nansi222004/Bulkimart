import React, { useEffect, useState } from 'react';
import { navigateTo } from '../navigation/navigationRef';
import { isQuickOrderPush, notificationTarget } from '../utils/notificationRouting';
import { getInitialNotification, onForegroundMessage, onNotificationOpened, onTokenRefresh, syncPushIfEnabled } from '../services/push';
import { stopRingingNow } from '../services/orderAlert';
import { showBanner } from './AppDialog';
import QuickOrderAlert from './QuickOrderAlert';

/**
 * Mounted only inside the approved seller stack, so every target screen exists.
 * - Registers this device for push on sign-in (unless the seller turned it off); follows token refreshes.
 * - Notification tapped (background / app closed) → open the matching screen and stop the tray ringtone.
 * - Foreground message:
 *   - new Quick Commerce order → a pop-up that rings until the seller taps "View order" or "Later";
 *   - anything else → a banner at the top of the screen (tap to open); it hides by itself and never blocks.
 *   Android doesn't show a tray notification while the app is open.
 */
export default function PushManager() {
  const [quickOrder, setQuickOrder] = useState(null);

  useEffect(() => {
    let active = true;
    syncPushIfEnabled().catch(() => {});
    const unsubscribers = [
      onTokenRefresh(),
      onNotificationOpened((message) => { stopRingingNow(); navigateTo(notificationTarget(message?.data)); }),
      onForegroundMessage((message) => {
        const target = notificationTarget(message?.data);
        if (isQuickOrderPush(message?.data)) {
          setQuickOrder({ target, body: message?.notification?.body || '', key: message?.messageId || String(Date.now()) });
          return;
        }
        showBanner({
          title: message?.notification?.title || 'Bulkimart Seller',
          body: message?.notification?.body || '',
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
    />
  );
}
