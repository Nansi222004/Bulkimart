import 'react-native-get-random-values';
import { AppRegistry } from 'react-native';
import { getMessaging, setBackgroundMessageHandler } from '@react-native-firebase/messaging';
import App from './App';
import { name as appName } from './app.json';

import { stopOrderRing } from './src/services/orderAlert';

// Background/quit-state FCM messages: the system tray shows the notification itself (Quick orders: the native
// QuickOrderMessagingService). Taps are handled in src/components/PushManager.js. The only work here: a Quick order
// that was accepted or cancelled stops any in-app ring still playing after the app went to the background (QA #51).
setBackgroundMessageHandler(getMessaging(), async (message) => {
  if (message?.data?.alert === 'quick_order_ring_stop') stopOrderRing(message.data.orderId);
});

AppRegistry.registerComponent(appName, () => App);
