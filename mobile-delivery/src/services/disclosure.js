import { PermissionsAndroid, Platform } from 'react-native';
import { launchCamera } from 'react-native-image-picker';
import { confirmDialog } from '../components/AppDialog';

/**
 * Google Play "Prominent disclosure and consent": every Android permission prompt is immediately preceded by
 * our own screen that says what is collected, why, and (for location) that it continues while the app is
 * closed. The rider must tap Agree; "No thanks" means the Android prompt is never shown.
 * Shown each time just before an Android prompt (only when the permission is not granted yet).
 */
const LOCATION_TEXT =
  'BulkiMart Delivery collects your location data to send you nearby orders and parcels, to show your live position ' +
  'to the customer and the store during a delivery, and to check that you have reached the pickup or delivery address — ' +
  'even when the app is closed or not in use, while you are on duty or carrying an order.\n\nYour location is not collected when you are off duty. It is shared only with the customer, ' +
  'the store and BulkiMart support for the order you are handling, and is never sold.';

const BACKGROUND_TEXT =
  'BulkiMart Delivery collects your location data even when the app is closed or not in use, while you are on duty, ' +
  'so that new orders near you keep reaching you, and the customer can follow your live position until the ' +
  'delivery is complete.\n\nOn the next screen choose “Allow all the time”. Location is not collected when you are ' +
  'off duty, and you can change this any time in your phone settings.';

const NOTIFICATION_TEXT =
  'BulkiMart Delivery uses notifications to ring for new orders and parcel requests, and to tell you about order ' +
  'updates, payments and messages from support. No personal data is read from your phone for this.';

const CAMERA_TEXT =
  'BulkiMart Delivery uses your camera only when you tap "Take photo": for your licence, ID and profile photos, ' +
  'parking receipts, photos of delivered parcels and photos you send to support. Photos are uploaded to BulkiMart only for that purpose.';

const ask = (title, message) => confirmDialog({ title, message, confirmLabel: 'Agree', cancelLabel: 'No thanks' });

export const discloseLocation = () => ask('Location use', LOCATION_TEXT);
export const discloseBackgroundLocation = () => ask('Location while the app is closed', BACKGROUND_TEXT);
export const discloseNotifications = () => ask('Notifications', NOTIFICATION_TEXT);
export const discloseCamera = () => ask('Camera use', CAMERA_TEXT);

/**
 * launchCamera from react-native-image-picker, with the camera disclosure first when the permission is not
 * granted yet. Same arguments and result; "No thanks" answers like a cancelled photo ({ didCancel: true }).
 */
export async function launchCameraDisclosed(options, callback) {
  if (Platform.OS === 'android') {
    const granted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA).catch(() => false);
    if (!granted) {
      if (!(await discloseCamera())) {
        const cancelled = { didCancel: true };
        callback?.(cancelled);
        return cancelled;
      }
      // The image picker does not ask Android for the camera permission itself (the app declares CAMERA in its
      // manifest), so ask here, right after our own notice. Refused: the same answer the picker gives.
      const answer = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA).catch(() => null);
      if (answer !== PermissionsAndroid.RESULTS.GRANTED) {
        const refused = { errorCode: 'permission', errorMessage: 'Camera permission refused' };
        callback?.(refused);
        return refused;
      }
    }
  }
  return launchCamera(options, callback);
}
