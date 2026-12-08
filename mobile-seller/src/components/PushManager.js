import { useEffect } from 'react';
import { navigateTo } from '../navigation/navigationRef';
import { notificationTarget } from '../utils/notificationRouting';
import { getInitialNotification, onForegroundMessage, onNotificationOpened, onTokenRefresh, syncPushIfEnabled } from '../services/push';
import { showBanner } from './AppDialog';

/**
 * Mounted only inside the approved seller stack, so every target screen exists.
 * - Registers this device for push on sign-in (unless the seller turned it off); follows token refreshes.
 * - Notification tapped (background / app closed) → open the matching screen.
 * - Foreground message → a banner at the top of the screen (tap to open); it hides by itself and never blocks the
 *   screen like a dialog would. Android doesn't show a tray notification while the app is open.
 */
export default function PushManager() {
  useEffect(() => {
    let active = true;
    syncPushIfEnabled().catch(() => {});
    const unsubscribers = [
      onTokenRefresh(),
      onNotificationOpened((message) => navigateTo(notificationTarget(message?.data))),
      onForegroundMessage((message) => {
        const target = notificationTarget(message?.data);
        showBanner({
          title: message?.notification?.title || 'Bulkimart Seller',
          body: message?.notification?.body || '',
          onPress: target ? () => navigateTo(target) : undefined,
        });
      }),
    ];
    getInitialNotification().then((message) => {
      if (active && message) setTimeout(() => navigateTo(notificationTarget(message.data)), 300);
    }).catch(() => {});
    return () => { active = false; unsubscribers.forEach((u) => { try { u?.(); } catch { /* already removed */ } }); };
  }, []);
  return null;
}
