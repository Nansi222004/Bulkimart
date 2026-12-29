import AsyncStorage from '@react-native-async-storage/async-storage';
import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';
import {
  DEFAULT_CHECK_COOLDOWN_MS,
  DEFAULT_PROMPT_COOLDOWN_MS,
  INSTALL_STATUS,
  UPDATE_AVAILABILITY,
  evaluateUpdateCheck,
  isCriticalWorkflow,
} from './inAppUpdatePolicy';

const Native = Platform.OS === 'android' ? NativeModules.BulkimartInAppUpdate ?? null : null;
const EVENT_STATE = 'BulkimartInAppUpdate:state';
const DISMISS_STORAGE_KEY = 'bm_delivery:in_app_update_dismissed';

export {
  DEFAULT_CHECK_COOLDOWN_MS,
  DEFAULT_PROMPT_COOLDOWN_MS,
  INSTALL_STATUS,
  UPDATE_AVAILABILITY,
  isCriticalWorkflow,
};

export function isNativeUpdateSupported() {
  return Boolean(Native);
}

export async function getDismissedUpdate() {
  try {
    const raw = await AsyncStorage.getItem(DISMISS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function dismissFlexibleUpdate(versionCode) {
  if (!versionCode) return;
  try {
    const previous = await getDismissedUpdate();
    const count = previous && Number(previous.versionCode) === Number(versionCode)
      ? Number(previous.dismissCount || 0) + 1
      : 1;
    await AsyncStorage.setItem(
      DISMISS_STORAGE_KEY,
      JSON.stringify({
        versionCode: Number(versionCode),
        dismissedAt: Date.now(),
        dismissCount: count,
      }),
    );
  } catch {
    // Storage failures are non-fatal.
  }
}

export async function clearDismissedUpdate() {
  try {
    await AsyncStorage.removeItem(DISMISS_STORAGE_KEY);
  } catch {
    // Storage failures are non-fatal.
  }
}

export async function checkForUpdateRaw() {
  if (!Native) {
    return { supported: false, reason: 'PLATFORM_UNSUPPORTED' };
  }
  try {
    return await Native.checkForUpdate();
  } catch (error) {
    return {
      supported: false,
      reason: error?.code || 'E_CHECK_FAILED',
      errorMessage: error?.message || 'Unable to check for updates.',
    };
  }
}

export async function checkAndEvaluateUpdate({ routeName, isPaymentOpen } = {}) {
  const [info, dismissedRecord] = await Promise.all([
    checkForUpdateRaw(),
    getDismissedUpdate(),
  ]);
  const isCritical = isCriticalWorkflow({ routeName, isPaymentOpen });
  const decision = evaluateUpdateCheck(info, { dismissedRecord, isCritical });
  return { info, decision, isCritical };
}

export async function startFlexibleUpdate() {
  if (!Native) return { ok: false, reason: 'PLATFORM_UNSUPPORTED' };
  try {
    const result = await Native.startUpdate('flexible');
    return { ok: true, outcome: result?.outcome || 'accepted' };
  } catch (error) {
    return {
      ok: false,
      reason: error?.code || 'E_START_FAILED',
      message: error?.message || 'Could not start the update download.',
    };
  }
}

export async function startImmediateUpdate() {
  if (!Native) return { ok: false, reason: 'PLATFORM_UNSUPPORTED' };
  try {
    const result = await Native.startUpdate('immediate');
    return { ok: true, outcome: result?.outcome || 'accepted' };
  } catch (error) {
    return {
      ok: false,
      reason: error?.code || 'E_START_FAILED',
      message: error?.message || 'Could not complete the required update.',
    };
  }
}

export async function completeFlexibleUpdate() {
  if (!Native) return { ok: false, reason: 'PLATFORM_UNSUPPORTED' };
  try {
    await Native.completeUpdate();
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      reason: error?.code || 'E_COMPLETE_FAILED',
      message: error?.message || 'Could not install the downloaded update.',
    };
  }
}

export function subscribeUpdateState(listener) {
  if (!Native) return () => {};
  const sub = DeviceEventEmitter.addListener(EVENT_STATE, (event) => {
    if (event) listener(event);
  });
  return () => sub.remove();
}
