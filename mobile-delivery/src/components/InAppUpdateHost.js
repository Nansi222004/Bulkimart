import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from './AppText';
import { colors, radius, spacing } from '../theme';
import { navigationRef } from '../navigation/navigationRef';
import { isRazorpayOpen } from '../services/razorpay';
import {
  DEFAULT_CHECK_COOLDOWN_MS,
  INSTALL_STATUS,
  checkAndEvaluateUpdate,
  clearDismissedUpdate,
  completeFlexibleUpdate,
  dismissFlexibleUpdate,
  isCriticalWorkflow,
  isNativeUpdateSupported,
  startFlexibleUpdate,
  startImmediateUpdate,
  subscribeUpdateState,
} from '../services/inAppUpdate';

function currentRouteName() {
  if (!navigationRef.isReady()) return '';
  return navigationRef.getCurrentRoute()?.name || '';
}

/**
 * Manages Google Play In-App Updates across app launch and foreground transitions for Bulkimart Delivery.
 * - Immediate updates: launches Play's mandatory full-screen UI and blocks app usage if cancelled/failed.
 * - Flexible updates: prompts once per cooldown, shows background download progress, and prompts to restart when downloaded.
 * - Never interrupts active deliveries, pickups, OTP verification, cash collection/handover, or navigation for optional updates.
 */
export default function InAppUpdateHost() {
  const insets = useSafeAreaInsets();

  const [phase, setPhase] = useState('idle'); // idle | flexible_prompt | downloading | downloaded | error | immediate_blocked
  const [versionCode, setVersionCode] = useState(null);
  const [progress, setProgress] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');
  const [deferredAction, setDeferredAction] = useState(null); // null | 'flexible_prompt' | 'downloaded'

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const checkingRef = useRef(false);
  const lastCheckAtRef = useRef(0);

  const runImmediateFlow = useCallback(async () => {
    setErrorMessage('');
    const result = await startImmediateUpdate();
    if (!result.ok || result.outcome === 'canceled') {
      setErrorMessage(
        result.outcome === 'canceled'
          ? 'This update is required to continue using Bulkimart Delivery.'
          : result.message || 'Unable to complete the required update. Please try again.',
      );
      setPhase('immediate_blocked');
      return;
    }
    if (result.outcome === 'accepted') {
      setPhase('idle');
    }
  }, []);

  const runCheck = useCallback(async ({ force = false } = {}) => {
    if (!isNativeUpdateSupported() || checkingRef.current) return;
    const now = Date.now();
    const activePhase = phaseRef.current;
    const shouldBypassCooldown = force || activePhase === 'downloaded' || activePhase === 'immediate_blocked';
    if (!shouldBypassCooldown && now - lastCheckAtRef.current < DEFAULT_CHECK_COOLDOWN_MS) {
      return;
    }

    checkingRef.current = true;
    lastCheckAtRef.current = now;
    try {
      const { decision } = await checkAndEvaluateUpdate({
        routeName: currentRouteName(),
        isPaymentOpen: isRazorpayOpen(),
      });

      if (decision.versionCode) setVersionCode(decision.versionCode);

      switch (decision.action) {
        case 'start_immediate':
          setDeferredAction(null);
          await runImmediateFlow();
          break;
        case 'prompt_install':
          setDeferredAction(null);
          setProgress(100);
          setPhase('idle');
          completeFlexibleUpdate().then((res) => {
            if (!res.ok) setPhase('downloaded');
          });
          break;
        case 'defer_install':
          setProgress(100);
          setDeferredAction('downloaded');
          if (activePhase === 'downloading') {
            setPhase('idle');
          }
          break;
        case 'track_download':
          setProgress(Math.round(decision.progress || 0));
          setPhase('downloading');
          break;
        case 'prompt_flexible':
          if (activePhase === 'idle' || activePhase === 'error') {
            setDeferredAction(null);
            setPhase('flexible_prompt');
          }
          break;
        case 'defer_prompt':
          if (activePhase === 'idle') {
            setDeferredAction('flexible_prompt');
          }
          break;
        default:
          if (activePhase === 'downloading') {
            setPhase('idle');
          }
          break;
      }
    } finally {
      checkingRef.current = false;
    }
  }, [runImmediateFlow]);

  // Initial check on launch + AppState foreground listener.
  useEffect(() => {
    if (Platform.OS !== 'android' || !isNativeUpdateSupported()) return undefined;
    const launchTimer = setTimeout(() => { runCheck({ force: true }); }, 1500);
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        runCheck();
      }
    });
    return () => {
      clearTimeout(launchTimer);
      appStateSub.remove();
    };
  }, [runCheck]);

  // While downloading, poll checkForUpdate() periodically so resumed or missed Play Core events never stick at 100%.
  useEffect(() => {
    if (Platform.OS !== 'android' || !isNativeUpdateSupported() || phase !== 'downloading') return undefined;
    const timer = setInterval(() => { runCheck({ force: true }); }, 3000);
    return () => clearInterval(timer);
  }, [phase, runCheck]);

  // Surface any deferred optional prompt once the rider completes/exits an active delivery workflow.
  useEffect(() => {
    if (!deferredAction) return undefined;
    const tryFlush = () => {
      if (isCriticalWorkflow({ routeName: currentRouteName(), isPaymentOpen: isRazorpayOpen() })) return;
      if (deferredAction === 'downloaded') {
        setDeferredAction(null);
        setPhase('idle');
        completeFlexibleUpdate().then((res) => {
          if (!res.ok) setPhase('downloaded');
        });
      } else if (deferredAction === 'flexible_prompt' && phaseRef.current === 'idle') {
        setDeferredAction(null);
        setPhase('flexible_prompt');
      }
    };
    tryFlush();
    const unsubscribe = navigationRef.addListener('state', tryFlush);
    return unsubscribe;
  }, [deferredAction]);

  // Listen to Play Core Flexible download progress events.
  useEffect(() => {
    if (Platform.OS !== 'android' || !isNativeUpdateSupported()) return undefined;
    return subscribeUpdateState((event) => {
      switch (event.status) {
        case INSTALL_STATUS.PENDING:
        case INSTALL_STATUS.DOWNLOADING:
          setErrorMessage('');
          setProgress(Math.round(Number(event.progress || 0)));
          setPhase('downloading');
          break;
        case INSTALL_STATUS.DOWNLOADED:
          setProgress(100);
          clearDismissedUpdate();
          if (isCriticalWorkflow({ routeName: currentRouteName(), isPaymentOpen: isRazorpayOpen() })) {
            setDeferredAction('downloaded');
            setPhase('idle');
          } else {
            setPhase('idle');
            completeFlexibleUpdate().then((res) => {
              if (!res.ok) setPhase('downloaded');
            });
          }
          break;
        case INSTALL_STATUS.INSTALLING:
        case INSTALL_STATUS.INSTALLED:
          clearDismissedUpdate();
          setPhase('idle');
          break;
        case INSTALL_STATUS.CANCELED:
          setPhase('idle');
          break;
        case INSTALL_STATUS.FAILED:
          setErrorMessage('Update download failed. Please check your connection and try again.');
          setPhase('error');
          break;
        default:
          break;
      }
    });
  }, []);

  const handleStartFlexible = async () => {
    setErrorMessage('');
    setPhase('idle');
    const result = await startFlexibleUpdate();
    if (!result.ok) {
      setErrorMessage(result.message || 'Could not start update download.');
      setPhase('error');
      return;
    }
    if (result.outcome === 'canceled') {
      dismissFlexibleUpdate(versionCode);
      setPhase('idle');
      return;
    }
    setProgress(0);
    setPhase('downloading');
  };

  const handleDismissFlexible = () => {
    dismissFlexibleUpdate(versionCode);
    setPhase('idle');
  };

  const handleCompleteInstall = async () => {
    const result = await completeFlexibleUpdate();
    if (!result.ok) {
      setErrorMessage(result.message || 'Unable to install update right now.');
      setPhase('error');
    }
  };

  return (
    <>
      <Modal
        visible={phase === 'flexible_prompt'}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={handleDismissFlexible}
      >
        <View style={styles.backdrop}>
          <View style={styles.dialog} accessibilityRole="alert" accessibilityViewIsModal>
            <Text style={styles.title}>Update available</Text>
            <Text style={styles.message}>
              A newer version of Bulkimart Delivery is available on Google Play. Update now for the latest improvements and fixes.
            </Text>
            <View style={styles.actions}>
              <Pressable onPress={handleDismissFlexible} style={styles.secondaryBtn} accessibilityRole="button">
                <Text style={styles.secondaryBtnText}>Later</Text>
              </Pressable>
              <Pressable onPress={() => handleStartFlexible()} style={styles.primaryBtn} accessibilityRole="button">
                <Text style={styles.primaryBtnText}>Update Now</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={phase === 'immediate_blocked'}
        transparent={false}
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => {}}
      >
        <View style={styles.blockingScreen} accessibilityRole="alert" accessibilityViewIsModal>
          <View style={styles.blockingCard}>
            <Text style={styles.title}>Update Required</Text>
            <Text style={styles.message}>
              {errorMessage || 'A critical update is required to continue using Bulkimart Delivery.'}
            </Text>
            <Pressable onPress={() => runImmediateFlow()} style={styles.fullBtn} accessibilityRole="button">
              <Text style={styles.primaryBtnText}>{errorMessage ? 'Retry' : 'Update Now'}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {(phase === 'downloading' || phase === 'downloaded' || phase === 'error') && (
        <View style={[styles.bannerWrap, { bottom: Math.max(16, insets.bottom + 12) }]} pointerEvents="box-none">
          <View style={styles.banner}>
            {phase === 'downloading' && (
              <>
                <View style={styles.bannerHeader}>
                  <Text style={styles.bannerTitle}>Downloading update…</Text>
                  <Text style={styles.bannerPercent}>{progress}%</Text>
                </View>
                <View style={styles.progressTrack}>
                  <View style={[styles.progressFill, { width: `${progress}%` }]} />
                </View>
              </>
            )}

            {phase === 'downloaded' && (
              <View style={styles.bannerRow}>
                <View style={styles.bannerBody}>
                  <Text style={styles.bannerTitle}>Update ready</Text>
                  <Text style={styles.bannerSub}>Restart Bulkimart Delivery to finish installing.</Text>
                </View>
                <Pressable onPress={() => setPhase('idle')} style={styles.bannerTextBtn} accessibilityRole="button">
                  <Text style={styles.bannerTextBtnLabel}>Later</Text>
                </Pressable>
                <Pressable onPress={() => handleCompleteInstall()} style={styles.bannerPillBtn} accessibilityRole="button">
                  <Text style={styles.bannerPillBtnText}>Restart & Install</Text>
                </Pressable>
              </View>
            )}

            {phase === 'error' && (
              <View style={styles.bannerRow}>
                <View style={styles.bannerBody}>
                  <Text style={styles.bannerTitle}>Update interrupted</Text>
                  <Text style={styles.bannerSub}>{errorMessage || 'Please try again.'}</Text>
                </View>
                <Pressable onPress={() => setPhase('idle')} style={styles.bannerTextBtn} accessibilityRole="button">
                  <Text style={styles.bannerTextBtnLabel}>Dismiss</Text>
                </Pressable>
                <Pressable onPress={() => handleStartFlexible()} style={styles.bannerPillBtn} accessibilityRole="button">
                  <Text style={styles.bannerPillBtnText}>Retry</Text>
                </Pressable>
              </View>
            )}
          </View>
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  dialog: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    padding: 22,
  },
  blockingScreen: {
    flex: 1,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  blockingCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    padding: spacing.xl,
    borderWidth: 1,
    borderColor: colors.border,
  },
  title: {
    fontSize: 22,
    fontWeight: '800',
    color: colors.text,
    marginBottom: spacing.sm,
  },
  message: {
    fontSize: 16,
    lineHeight: 22,
    color: colors.textSecondary,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.md,
    marginTop: 22,
  },
  secondaryBtn: {
    flex: 1,
    minHeight: 48,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.text,
  },
  primaryBtn: {
    flex: 1,
    minHeight: 48,
    borderRadius: radius.md,
    backgroundColor: colors.deepBlue,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fullBtn: {
    marginTop: 22,
    minHeight: 50,
    borderRadius: radius.md,
    backgroundColor: colors.deepBlue,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.white,
  },
  bannerWrap: {
    position: 'absolute',
    left: 14,
    right: 14,
    zIndex: 20000,
    elevation: 24,
  },
  banner: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#0f172a',
    shadowOpacity: 0.14,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  bannerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  bannerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  bannerBody: {
    flex: 1,
  },
  bannerTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
  },
  bannerPercent: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.deepBlue,
  },
  bannerSub: {
    fontSize: 13,
    color: colors.textSecondary,
    marginTop: 2,
  },
  progressTrack: {
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.border,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  bannerTextBtn: {
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  bannerTextBtnLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  bannerPillBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.sm,
    backgroundColor: colors.deepBlue,
  },
  bannerPillBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.white,
  },
});
