// Pure decision logic for Google Play In-App Updates (no React Native dependencies so it can be unit-tested directly).

export const UPDATE_AVAILABILITY = {
  UNKNOWN: 0,
  UPDATE_NOT_AVAILABLE: 1,
  UPDATE_AVAILABLE: 2,
  DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS: 3,
};

export const INSTALL_STATUS = {
  UNKNOWN: 0,
  PENDING: 1,
  DOWNLOADING: 2,
  DOWNLOADED: 3,
  INSTALLING: 4,
  INSTALLED: 5,
  FAILED: 6,
  CANCELED: 7,
};

export const IMMEDIATE_PRIORITY_THRESHOLD = 4;
export const DEFAULT_PROMPT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_CHECK_COOLDOWN_MS = 30 * 60 * 1000;

const CRITICAL_ROUTE_PREFIXES = [
  '/checkout',
  '/wholesale-cart',
  '/parcel-delivery',
  '/legal-services',
  '/services',
  '/order/',
];

/**
 * Returns true when the user is in an active payment, checkout, or order-tracking flow
 * that must not be interrupted by optional (Flexible) update prompts or restarts.
 */
export function isCriticalWorkflow({ pathname = '/', isPaymentOpen = false } = {}) {
  if (isPaymentOpen) return true;
  const clean = String(pathname || '/').split(/[?#]/)[0];
  return CRITICAL_ROUTE_PREFIXES.some((prefix) =>
    prefix.endsWith('/') ? clean.startsWith(prefix) : clean === prefix || clean.startsWith(`${prefix}/`),
  );
}

/**
 * Chooses 'immediate' or 'flexible' dynamically from Google Play's AppUpdateInfo.
 * Never hardcodes a version number.
 */
export function selectUpdateMode(info) {
  if (!info?.supported) return null;

  if (info.updateAvailability === UPDATE_AVAILABILITY.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS) {
    return info.immediateAllowed ? 'immediate' : null;
  }

  if (info.updateAvailability !== UPDATE_AVAILABILITY.UPDATE_AVAILABLE) {
    return null;
  }

  const priority = Number(info.updatePriority ?? 0);
  if (priority >= IMMEDIATE_PRIORITY_THRESHOLD && info.immediateAllowed) {
    return 'immediate';
  }

  if (info.flexibleAllowed) return 'flexible';
  if (info.immediateAllowed) return 'immediate';
  return null;
}

/**
 * Suppresses repeated Flexible update prompts for the same availableVersionCode
 * within the cooldown window. A newer versionCode always bypasses suppression.
 */
export function shouldSuppressFlexiblePrompt(
  dismissedRecord,
  availableVersionCode,
  now = Date.now(),
  cooldownMs = DEFAULT_PROMPT_COOLDOWN_MS,
) {
  if (!dismissedRecord || !availableVersionCode) return false;
  if (Number(dismissedRecord.versionCode) !== Number(availableVersionCode)) return false;
  const elapsed = now - Number(dismissedRecord.dismissedAt || 0);
  return elapsed >= 0 && elapsed < cooldownMs;
}

/**
 * Evaluates a Play Core checkForUpdate() payload into a concrete UI/flow action.
 */
export function evaluateUpdateCheck(info, {
  dismissedRecord = null,
  isCritical = false,
  now = Date.now(),
  cooldownMs = DEFAULT_PROMPT_COOLDOWN_MS,
} = {}) {
  if (!info?.supported) {
    return { action: 'none', reason: info?.reason || 'UNSUPPORTED' };
  }

  if (info.installStatus === INSTALL_STATUS.DOWNLOADED) {
    return {
      action: isCritical ? 'defer_install' : 'prompt_install',
      versionCode: info.availableVersionCode || null,
    };
  }

  if (
    info.installStatus === INSTALL_STATUS.PENDING ||
    info.installStatus === INSTALL_STATUS.DOWNLOADING
  ) {
    const total = Number(info.totalBytesToDownload || 0);
    const downloaded = Number(info.bytesDownloaded || 0);
    const progress = total > 0 ? Math.min(100, Math.max(0, (downloaded / total) * 100)) : 0;
    return {
      action: 'track_download',
      versionCode: info.availableVersionCode || null,
      progress,
    };
  }

  const mode = selectUpdateMode(info);
  if (!mode) {
    return { action: 'none', reason: info.updateAvailabilityName || 'NO_UPDATE' };
  }

  if (mode === 'immediate') {
    return {
      action: 'start_immediate',
      versionCode: info.availableVersionCode || null,
      resuming: info.updateAvailability === UPDATE_AVAILABILITY.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS,
    };
  }

  if (shouldSuppressFlexiblePrompt(dismissedRecord, info.availableVersionCode, now, cooldownMs)) {
    return {
      action: 'suppressed',
      versionCode: info.availableVersionCode || null,
    };
  }

  if (isCritical) {
    return {
      action: 'defer_prompt',
      versionCode: info.availableVersionCode || null,
    };
  }

  return {
    action: 'prompt_flexible',
    versionCode: info.availableVersionCode || null,
  };
}
