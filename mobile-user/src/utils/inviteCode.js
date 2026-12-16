import { NativeModules, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Refer & Earn invite link → sign-up code, with nothing to type.
// A shared link opens the Play Store with &referrer=ref%3DCODE (backend referral.service shareFor). After install,
// Google Play hands that "ref=CODE" to the app (android/.../referral/InstallReferrerModule.kt), and the sign-up
// screen fills in the code. The friend can still change or clear it. Installs from an APK file or another store
// carry no referrer, so the field just stays empty, as before.

const KEY = 'bulkimart.inviteCode';
const TIMEOUT_MS = 5000;
const Native = Platform.OS === 'android' ? NativeModules.BulkimartInstallReferrer ?? null : null;

/** "ref=BMAB12CD" (or with utm_ parts, URL-encoded) → "BMAB12CD"; anything else → null. */
export function parseInviteCode(referrer) {
  if (!referrer || typeof referrer !== 'string') return null;
  let raw = referrer;
  try { raw = decodeURIComponent(referrer); } catch { /* keep as is */ }
  const match = raw.match(/(?:^|[&?])ref=([A-Za-z0-9]{4,16})(?=$|&)/);
  return match ? match[1].toUpperCase() : null;
}

let pending = null;
/**
 * The invite code this install came with, or null. Google Play is asked once; the answer (code or none) is kept,
 * so later screens do not ask again. A Play service that does not answer in time is asked again next launch.
 */
export function getInviteCode() {
  if (!pending) {
    pending = (async () => {
      const saved = await AsyncStorage.getItem(KEY).catch(() => null);
      if (saved !== null) return saved || null;
      if (!Native?.getReferrer) return null;
      let timer;
      const referrer = await Promise.race([
        Native.getReferrer().catch(() => null),
        new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), TIMEOUT_MS); }),
      ]).finally(() => clearTimeout(timer));
      if (referrer === undefined) { pending = null; return null; }
      const code = parseInviteCode(referrer);
      await AsyncStorage.setItem(KEY, code || '').catch(() => {});
      return code;
    })();
  }
  return pending;
}

/** Hint under the referral field when it holds the code from the invite link. */
export const INVITE_CODE_HINT = 'Added from your invite link. You can change it.';

const REGISTER_KEY = 'bulkimart.inviteRegisterShown';
/**
 * True once per install, and only when it came from a friend's invite link: the sign-in screen then opens on
 * Register (where the code is filled in) instead of Login. Later visits open on Login as usual.
 */
export async function shouldOpenRegister() {
  const code = await getInviteCode();
  if (!code) return false;
  const shown = await AsyncStorage.getItem(REGISTER_KEY).catch(() => null);
  if (shown) return false;
  await AsyncStorage.setItem(REGISTER_KEY, '1').catch(() => {});
  return true;
}
