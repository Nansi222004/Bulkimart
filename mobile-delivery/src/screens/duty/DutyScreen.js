import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Pressable, StyleSheet, Switch, View } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import { InlineNotice } from '../../components/StateViews';
import { useAuth } from '../../context/AuthContext';
import { useDuty } from '../../context/DutyContext';
import { RateCustomerSheet } from '../../components/RateCustomer';
import * as deliveryApi from '../../services/delivery.api';
import DepositCard from '../../components/DepositCard';
import DutySetupSheet from '../../components/DutySetupSheet';
import { readDutySetup } from '../../services/dutySetup';
import { formatRupees } from '../../utils/money';
import { deliveryCounts } from '../../utils/deliveryCounts';
import { formatTime, ratingSummary } from '../../utils/format';
import { PARCEL_NEXT_STEP, parcelStatus, shortParcelNumber, stageLabel } from '../../utils/status';
import { colors, radius, spacing, type } from '../../theme';

/**
 * Duty tab (web DeliveryDashboardPage). It is always the home page: a delivery in progress shows
 * at the top as a highlighted Ongoing card, and tapping it opens the Current delivery screen.
 * All figures come from the server: today's and total earnings from /earnings/summary and
 * /me, COD custody from /me finance.reportedCodOutstanding.
 */
export default function DutyScreen({ navigation }) {
  const { profile, refreshProfile } = useAuth();
  const duty = useDuty();
  const [refreshing, setRefreshing] = useState(false);
  // Go To (destination) mode status for the home card; reloaded whenever Home comes back into view.
  const [goTo, setGoTo] = useState(null);
  const loadGoTo = useCallback(() => { deliveryApi.getGoTo().then(setGoTo).catch(() => {}); }, []);
  useEffect(() => { loadGoTo(); const t = setInterval(loadGoTo, 60000); const off = navigation.addListener('focus', loadGoTo); return () => { clearInterval(t); off(); }; }, [navigation, loadGoTo]);

  // The Ongoing card follows parcel steps taken on other screens as soon as Home is back in view.
  const { loadActiveParcel } = duty;
  useEffect(() => navigation.addListener('focus', () => { loadActiveParcel(); }), [navigation, loadActiveParcel]);

  // Go-on-duty phone checks (draw over apps, battery, location all the time, notifications, autostart).
  const [setup, setSetup] = useState(null);
  const [sheet, setSheet] = useState(null); // null | 'duty' | 'fix'
  const recheckSetup = useCallback(() => { readDutySetup().then(setSetup).catch(() => {}); }, []);
  useEffect(() => {
    recheckSetup();
    const sub = AppState.addEventListener('change', (next) => { if (next === 'active') recheckSetup(); });
    const off = navigation.addListener('focus', recheckSetup);
    return () => { sub.remove(); off(); };
  }, [navigation, recheckSetup]);

  const { setDuty } = duty;
  const onDutySwitch = useCallback(async (wantOnline) => {
    if (!wantOnline) { setDuty(false); return; }
    const current = await readDutySetup();
    setSetup(current);
    if (current.ready) setDuty(true); else setSheet('duty');
  }, [setDuty]);
  const onSetupReady = useCallback(() => {
    if (sheet === 'duty') setDuty(true);
    setSheet(null);
    recheckSetup();
  }, [sheet, setDuty, recheckSetup]);
  const closeSheet = useCallback(() => { setSheet(null); recheckSetup(); }, [recheckSetup]);
  const missing = setup?.rows?.find((r) => !r.ok);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.allSettled([refreshProfile(), duty.restoreActive(), duty.loadSummary(), duty.loadReturnPickups(), duty.loadActiveParcel()]);
    loadGoTo();
    setRefreshing(false);
  }, [refreshProfile, duty, loadGoTo]);

  const rating = ratingSummary(profile);
  const daily = duty.summary?.daily;
  // From the server, counted once (profile earnings already include newer parcel pay; older servers lack it).
  const lifetimeTotal = Number.isFinite(duty.summary?.lifetimeEarnings) ? duty.summary.lifetimeEarnings
    : (Number(profile?.earnings?.total) || 0) + (Number(duty.summary?.parcels?.lifetimeTotal) || 0);
  const lifetimeTrips = deliveryCounts(profile, duty.summary).total;
  const cashPct = Math.min(100, (duty.codOutstanding / duty.codLimit) * 100);
  const activeReturns = duty.returnPickups.active.length;
  const nextParcelStep = PARCEL_NEXT_STEP[duty.activeParcel?.status]?.label?.replace(/^📍 /, '');

  return (
    <Screen edges={[]} refreshing={refreshing} onRefresh={onRefresh}>
      <View>
        <Text style={type.title}>Hi, {profile?.name || 'Rider'}</Text>
        <Text style={type.small}>{rating.value} · {rating.count}</Text>
      </View>

      {/* Ongoing work first and highlighted, so the rider never has to dig through menus to continue a trip. */}
      {duty.activeOrder || duty.activeParcel || activeReturns ? (
        <View style={styles.ongoing}>
          <Text style={styles.ongoingLabel}>● ONGOING</Text>
          {duty.activeOrder ? (
            <Card title={`🛵 ${duty.activeOrder.orderNo || 'Current order'}`} style={styles.ongoingCard}
              onPress={() => navigation.navigate('ActiveDelivery')}
              right={<Text style={styles.ongoingPill}>{stageLabel(duty.activeOrder.stage)}</Text>}>
              <Text style={type.body} numberOfLines={2}>
                {duty.activeOrder.step === 'transit'
                  ? `Deliver to ${duty.activeOrder.customerName || 'customer'}${duty.activeOrder.customerAddress ? ` · ${duty.activeOrder.customerAddress}` : ''}`
                  : `Pick up from ${duty.activeOrder.merchantName || 'store'}${duty.activeOrder.merchantAddress ? ` · ${duty.activeOrder.merchantAddress}` : ''}`}
              </Text>
              <Text style={styles.ongoingLink}>Open current delivery ›</Text>
            </Card>
          ) : null}
          {duty.activeParcel ? (
            <Card title={`📦 ${shortParcelNumber(duty.activeParcel)}`} style={styles.ongoingCard}
              onPress={() => navigation.navigate('ParcelDetail', { id: duty.activeParcel._id })}
              right={<Text style={styles.ongoingPill}>{parcelStatus(duty.activeParcel.status)}</Text>}>
              <Text style={type.body}>{duty.activeParcel.pickupArea || duty.activeParcel.details?.pickup?.pincode || 'Pickup'} → {duty.activeParcel.dropoffArea || duty.activeParcel.details?.dropoff?.pincode || 'Delivery'}</Text>
              <Text style={styles.ongoingLink}>{nextParcelStep ? `Continue: ${nextParcelStep} ›` : 'Open parcel ›'}</Text>
            </Card>
          ) : null}
          {activeReturns ? (
            <Card title="↩️ Return pickup" style={styles.ongoingCard} onPress={() => navigation.navigate('Returns')}
              right={<Text style={styles.ongoingPill}>{activeReturns} in progress</Text>}>
              <Text style={type.body}>{activeReturns} return pickup{activeReturns === 1 ? '' : 's'} assigned to you.</Text>
              <Text style={styles.ongoingLink}>Continue return pickup ›</Text>
            </Card>
          ) : null}
        </View>
      ) : null}

      <Card style={[styles.dutyCard, duty.online ? styles.onlineCard : styles.offlineCard]}>
        <View style={styles.dutyRow}>
          <View style={styles.flex}>
            <Text style={[styles.dutyTitle, duty.online && styles.onlineText]}>{duty.online ? 'You are ONLINE' : 'You are OFFLINE'}</Text>
            <Text style={type.small}>{duty.online ? 'New orders near you will pop up here.' : 'Go online to receive orders.'}</Text>
          </View>
          <Switch value={duty.online} disabled={duty.toggling} onValueChange={onDutySwitch}
            accessibilityLabel={duty.online ? 'Go offline' : 'Go online'} trackColor={{ true: colors.success, false: colors.border }} thumbColor={colors.white} />
        </View>
      </Card>

      {duty.online && missing ? (
        <Pressable onPress={() => setSheet('fix')} accessibilityRole="button" style={styles.setupBanner}>
          <View style={styles.flex}>
            <Text style={styles.setupTitle}>{MISSING_TEXT[missing.key] || 'A phone setting is off'} – you may miss orders.</Text>
            <Text style={type.small}>Tap to fix it.</Text>
          </View>
          <Text style={styles.setupFix}>Fix</Text>
        </Pressable>
      ) : null}

      <DutySetupSheet visible={Boolean(sheet)} mode={sheet || 'duty'} onReady={onSetupReady} onClose={closeSheet} />
      {/* Right after a shop delivery: rate the customer (private, can be skipped). */}
      <RateCustomerSheet job={duty.ratePrompt} onClose={duty.clearRatePrompt} />

      {/* Suspended for too many ride cancellations, or while the team reviews a booking. */}
      {profile?.suspension?.text ? <InlineNotice tone="error">{profile.suspension.text}</InlineNotice> : null}
      {/* cancellations is null while the admin has the rider cancellation rules switched off. */}
      {!profile?.suspension?.text && profile?.cancellations && profile.cancellations.counted >= (profile.cancellations.warnAt || Infinity) ? (
        <InlineNotice tone="warning">{`You cancelled ${profile.cancellations.counted} rides in the last ${profile.cancellations.windowDays} days. At ${profile.cancellations.suspendDayAt} you are suspended for a day, at ${profile.cancellations.suspendWeekAt} for a week.`}</InlineNotice>
      ) : null}
      {duty.licenseExpired ? (
        <InlineNotice tone="error">Your driving licence has expired. Renew it and contact support to update your profile before accepting orders.</InlineNotice>
      ) : null}

      {duty.online ? (
        // Updates automatically every minute while on duty; no button needed.
        <View style={[styles.presence, duty.presence.state === 'error' && styles.presenceError]} accessibilityRole={duty.presence.state === 'error' ? 'alert' : undefined}>
          <View style={[styles.presenceDot, duty.presence.state === 'error' ? styles.dotError : duty.presence.updatedAt ? styles.dotOk : styles.dotWait]} />
          <View style={styles.flex}>
            <Text style={styles.presenceTitle}>
              {duty.presence.state === 'error' ? 'Live location not updating'
                : duty.presence.updatedAt ? `Live location on · updated ${formatTime(duty.presence.updatedAt)}` : 'Getting your live location…'}
            </Text>
            <Text style={type.small}>
              {duty.presence.state === 'error' ? `${duty.presence.message} It will retry automatically.` : 'Updates automatically while you are online, also with the app minimised.'}
            </Text>
          </View>
        </View>
      ) : null}

      {goTo?.enabled || goTo?.active ? (
        <Card title={goTo.active ? '🧭 Go To is on' : '🧭 Go To'} onPress={() => navigation.navigate('GoTo')}
          style={goTo.active ? styles.goToActive : undefined}
          right={goTo.active ? <Text style={styles.badge}>ON</Text> : <Text style={type.small}>{goTo.remainingToday}/{goTo.dailyLimit} left</Text>}>
          <Text style={type.body}>{goTo.active ? `Going to ${goTo.active.destination.address || 'your destination'}. Only orders on your way will come.` : 'Heading home? Set a destination and get only orders on your way.'}</Text>
          <Text style={styles.link}>{goTo.active ? 'Manage Go To ›' : 'Set destination ›'}</Text>
        </Card>
      ) : null}

      <View style={styles.kpis}>
        <Card style={styles.kpi}>
          <Text style={type.small}>Today’s earnings</Text>
          <Text style={styles.kpiValue}>{daily ? formatRupees(daily.total) : '—'}</Text>
          <Text style={type.small}>{daily ? `${daily.trips} trip${daily.trips === 1 ? '' : 's'} today` : duty.summaryError ? 'Could not load' : 'Loading…'}</Text>
        </Card>
        <Card style={styles.kpi}>
          <Text style={type.small}>Total earnings</Text>
          <Text style={styles.kpiValue}>{profile?.earnings ? formatRupees(Math.round(lifetimeTotal * 100) / 100) : '—'}</Text>
          <Text style={type.small}>{lifetimeTrips} delivered all time</Text>
        </Card>
      </View>

      {/* Shop COD + parcel debt in one place (it replaces the compact wallet "You owe Bulkimart" card here). */}
      <DepositCard navigation={navigation} codBlocked={duty.codBlocked} />

      <Card title="Cash to hand over" onPress={() => navigation.navigate('Cash')} right={<Text style={[styles.badge, duty.codBlocked && styles.badgeBlocked]}>{duty.codBlocked ? 'BLOCKED' : 'ACTIVE'}</Text>}>
        <Text style={styles.cash}>{formatRupees(duty.codOutstanding)}</Text>
        <Text style={type.small}>COD cash you collected for Bulkimart. Limit {formatRupees(duty.codLimit)}.</Text>
        <View style={styles.bar}><View style={[styles.barFill, { width: `${cashPct}%` }, duty.codOutstanding >= 1500 && styles.barWarn, duty.codBlocked && styles.barBlocked]} /></View>
        {duty.codBlocked ? <InlineNotice tone="error">Cash limit reached. Deposit to Bulkimart (UPI unblocks at once) to receive more orders.</InlineNotice>
          : duty.codOutstanding >= 1500 ? <InlineNotice tone="warning">Nearing your cash limit. Hand over the cash soon.</InlineNotice> : null}
        <Text style={styles.link}>Open COD records ›</Text>
      </Card>

      <Card title="Parcel deliveries" onPress={() => navigation.navigate('Parcels')}>
        <Text style={type.body}>Parcel requests and tasks assigned to you.</Text>
        <Text style={styles.link}>Open parcels ›</Text>
      </Card>

      <Card style={styles.listening}>
        <Text style={styles.listeningIcon}>{duty.online ? '📡' : '💤'}</Text>
        <Text style={type.heading}>{duty.online ? 'Ready for orders' : 'You are offline'}</Text>
        <Text style={[type.small, styles.center]}>{duty.online ? (duty.codBlocked ? 'Hand over collected cash to receive more orders.' : 'Keep the app open. You will hear and feel a new request.') : 'Switch on duty to start earning.'}</Text>
      </Card>
    </Screen>
  );
}

// Banner text for the first setting that is off while on duty.
const MISSING_TEXT = {
  overlay: 'Draw over apps is off',
  battery: 'Battery optimisation is on',
  location: 'Location is not set to “Allow all the time”',
  notifications: 'Notifications are off',
  fullscreen: 'Orders cannot open on the lock screen',
  autostart: 'Autostart is not turned on',
};

const styles = StyleSheet.create({
  ongoing: { gap: spacing.sm },
  ongoingLabel: { fontSize: 13, fontWeight: '800', color: colors.orangeDark, letterSpacing: 1 },
  ongoingCard: { borderWidth: 2, borderColor: colors.orange, backgroundColor: colors.orangeLight },
  ongoingPill: { fontSize: 12, fontWeight: '800', color: colors.white, backgroundColor: colors.orangeDark, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill, overflow: 'hidden' },
  ongoingLink: { fontSize: 15, fontWeight: '800', color: colors.orangeDark },
  setupBanner: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: '#fcd34d', backgroundColor: colors.warningLight },
  setupTitle: { fontWeight: '700', color: colors.text },
  setupFix: { color: colors.primaryDark, fontWeight: '800', fontSize: 16 },
  flex: { flex: 1 },
  presence: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.white, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.md },
  presenceError: { backgroundColor: colors.errorLight, borderColor: '#fecaca' },
  presenceDot: { width: 12, height: 12, borderRadius: 6 },
  dotOk: { backgroundColor: colors.success },
  dotWait: { backgroundColor: colors.warning },
  dotError: { backgroundColor: colors.error },
  presenceTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  dutyCard: { borderWidth: 2 },
  onlineCard: { borderColor: colors.success, backgroundColor: colors.successLight },
  offlineCard: { borderColor: colors.border },
  dutyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  dutyTitle: { fontSize: 20, fontWeight: '800', color: colors.text },
  onlineText: { color: '#166534' },
  kpis: { flexDirection: 'row', gap: spacing.md },
  goToActive: { borderWidth: 2, borderColor: colors.success, backgroundColor: colors.successLight },
  kpi: { flex: 1 },
  kpiValue: { fontSize: 24, fontWeight: '800', color: colors.deepBlue },
  cash: { fontSize: 30, fontWeight: '800', color: colors.orangeDark },
  badge: { fontSize: 12, fontWeight: '800', color: '#166534', backgroundColor: colors.successLight, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill },
  badgeBlocked: { color: '#991b1b', backgroundColor: colors.errorLight },
  bar: { height: 10, backgroundColor: colors.surface, borderRadius: radius.pill, overflow: 'hidden', marginVertical: spacing.xs },
  barFill: { height: '100%', backgroundColor: colors.primaryDark },
  barWarn: { backgroundColor: colors.warning },
  barBlocked: { backgroundColor: colors.error },
  link: { fontSize: 15, fontWeight: '700', color: colors.primaryDark },
  listening: { alignItems: 'center', paddingVertical: spacing.xl },
  listeningIcon: { fontSize: 40 },
  center: { textAlign: 'center' },
});
