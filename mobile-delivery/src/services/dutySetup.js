import { NativeModules, PermissionsAndroid as RNPermissions, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { hasLocationPermission, locationDeclinedByRider, requestLocationPermission } from './geo';
import { queuePermission } from './permissionQueue';
import { discloseBackgroundLocation } from './disclosure';
import { requestPushPermission } from './push';

/**
 * Phone settings checked before the rider goes on duty (DutySetupSheet). Without them Android may stop the app
 * while it is minimised and the rider misses orders. Native side: android/.../duty/DutySetupModule.kt.
 * Without the native module (an older build) everything counts as ready, so duty is never blocked.
 */
const PermissionsAndroid = RNPermissions; // read once, like the native module below
const Native = Platform.OS === 'android' ? NativeModules.BulkimartDutySetup ?? null : null;
const AUTOSTART_KEY = 'duty.autostartConfirmed';
const BACKGROUND = PermissionsAndroid.PERMISSIONS.ACCESS_BACKGROUND_LOCATION;
// Android 10+ asks for "Allow all the time" separately; before that, location permission already covers it.
const BACKGROUND_SEPARATE = Platform.OS === 'android' && Platform.Version >= 29;
const needsBackgroundPermission = () => BACKGROUND_SEPARATE;

async function hasBackgroundLocation() {
  if (!needsBackgroundPermission()) return hasLocationPermission();
  try { return await PermissionsAndroid.check(BACKGROUND); } catch { return false; }
}

/**
 * Current state, as rows for the sheet: { key, title, body, ok, manual? }. `ready` is true when every row is ok.
 * Never throws.
 */
export async function readDutySetup() {
  if (!Native) return { supported: false, ready: true, rows: [] };
  let s;
  try { s = await Native.getStatus(); } catch { return { supported: false, ready: true, rows: [] }; }
  const fine = await hasLocationPermission().catch(() => false);
  const background = fine && await hasBackgroundLocation();
  const autostartDone = s.autostart ? (await AsyncStorage.getItem(AUTOSTART_KEY).catch(() => null)) === '1' : true;
  const rows = [
    { key: 'overlay', title: 'Draw over apps', ok: Boolean(s.overlay),
      body: 'Lets a new order open the app by itself, and shows the BulkiMart bubble on your screen.' },
    { key: 'battery', title: 'Battery usage', ok: Boolean(s.battery),
      body: 'Open Battery (App battery usage) and choose “Unrestricted” or “Don’t optimise”, so the phone does not stop the app.' },
    { key: 'location', title: 'Location: Allow all the time', ok: background,
      body: fine ? 'Choose “Allow all the time”, so your location keeps updating while the app is closed.'
        : 'Allow location, then choose “Allow all the time”.' },
    { key: 'notifications', title: 'Notifications', ok: Boolean(s.notifications),
      body: 'New orders ring through notifications. Turn them on for BulkiMart Delivery.' },
  ];
  // Android 14+ keeps "Full screen notifications" off for most apps; without it an order cannot open on a locked phone.
  if (s.sdk >= 34) {
    rows.push({ key: 'fullscreen', title: 'Show orders on lock screen', ok: s.fullScreen !== false,
      body: 'Turn on “Full screen notifications”, so a new order opens even when the phone is locked.' });
  }
  if (s.autostart) {
    rows.push({ key: 'autostart', title: 'Autostart', ok: autostartDone, manual: true,
      body: 'Your phone has its own Autostart switch. Turn it on for BulkiMart Delivery, then tap Done.' });
  }
  return { supported: true, ready: rows.every((r) => r.ok), rows };
}

async function enableLocation() {
  if (!(await requestLocationPermission())) {
    // Refused at the Android prompt before: open the app's settings. Said "No thanks" to our disclosure: respect it.
    if (!locationDeclinedByRider()) await Native.openAppSettings().catch(() => {});
    return false;
  }
  if (!needsBackgroundPermission()) return true;
  if (await hasBackgroundLocation()) return true;
  // Android 11+ opens the location page for this app, where the rider picks "Allow all the time".
  // Play policy: the background-location disclosure, agreed to, immediately before the Android prompt.
  const result = await queuePermission(async () => {
    if (await hasBackgroundLocation()) return PermissionsAndroid.RESULTS.GRANTED;
    if (!(await discloseBackgroundLocation())) return 'declined';
    return PermissionsAndroid.request(BACKGROUND);
  }).catch(() => PermissionsAndroid.RESULTS.DENIED);
  if (result === 'declined') return false;
  if (result === PermissionsAndroid.RESULTS.GRANTED) return true;
  // Asked before and refused: Android shows nothing more, so open the app's settings (Permissions → Location).
  await Native.openAppSettings().catch(() => {});
  return false;
}

/** The Enable button of one row. Settings pages are re-checked when the rider comes back to the app. */
export async function enableDutySetting(key) {
  if (!Native) return false;
  try {
    if (key === 'overlay') return await Native.openOverlaySettings();
    if (key === 'battery') return await Native.openBatterySettings();
    if (key === 'location') return await enableLocation();
    if (key === 'notifications') {
      if (await requestPushPermission()) { const s = await Native.getStatus(); if (s.notifications) return true; }
      return await Native.openNotificationSettings();
    }
    if (key === 'fullscreen') return await Native.openFullScreenSettings();
    if (key === 'autostart') return await Native.openAutostartSettings();
    if (key === 'appinfo') return await Native.openAppSettings();
  } catch { /* the page could not open; the row stays red */ }
  return false;
}

/** Autostart cannot be read on any phone: the rider confirms it. */
export async function confirmAutostart() {
  await AsyncStorage.setItem(AUTOSTART_KEY, '1').catch(() => {});
}
