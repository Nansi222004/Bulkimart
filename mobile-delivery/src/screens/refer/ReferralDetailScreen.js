import React, { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import { ErrorView, InlineNotice, LoadingView } from '../../components/StateViews';
import * as referralApi from '../../services/referral.api';
import { formatRupees } from '../../utils/money';
import { formatDate } from '../../utils/format';
import { colors, radius, spacing, type } from '../../theme';

const formatPaise = (paise) => formatRupees((Number(paise) || 0) / 100);

const STEP_TEXT = { earned: 'Earned', waiting: 'Reached — being checked', locked: 'Locked', expired: 'Time ran out', reversed: 'Taken back', rejected: 'Not paid' };

/**
 * Referral Details: one referred rider's timeline — Onboarded (approved), Started doing orders, then each step
 * "You earn ₹X · <name>'s target: N orders | D days". The steps are the ones on offer when the friend joined.
 */
export default function ReferralDetailScreen({ route }) {
  const { id } = route.params || {};
  const [r, setR] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => {
    try { setR(await referralApi.getMyReferral(id)); setError(''); }
    catch (e) { setError(e.message || 'Could not load this referral.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (error && !r) return <ErrorView message={error} onRetry={load} />;
  if (!r) return <LoadingView />;
  const items = [
    { key: 'onboarded', title: 'Onboarded', note: r.startedAt ? `Approved ${formatDate(r.startedAt)}` : 'Waiting for Bulkimart to approve them', done: r.onboarded },
    { key: 'started', title: 'Started doing orders', note: r.onboarded ? `${r.deliveries || 0} deliveries so far` : null, done: r.startedOrders },
    ...r.steps.map((s) => ({
      key: s.key, title: `You earn ${formatPaise(s.rewardPaise)}`,
      note: `${r.name}'s target: ${s.deliveries} orders | ${s.days} days${s.endsAt && s.state === 'locked' ? ` · until ${formatDate(s.endsAt)}` : ''}`,
      done: s.state === 'earned', state: s.state,
    })),
  ];
  return (
    <Screen refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }}>
      <View style={styles.head}>
        <Text style={type.heading}>{r.name} <Text style={type.small}>{r.phone}</Text></Text>
        <Text style={type.small}>Joined {formatDate(r.joinedAt)}{r.schemeName ? ` · ${r.schemeName}` : ''} · earned {formatPaise(r.earnedPaise)} of {formatPaise(r.upToPaise)}</Text>
      </View>
      {r.status === 'under_review' ? <InlineNotice tone="warning">This referral is being checked by Bulkimart. Rewards wait until it is cleared.</InlineNotice> : null}
      {r.status === 'cancelled' ? <InlineNotice tone="error">This referral was cancelled.</InlineNotice> : null}
      {r.note ? <InlineNotice tone="info">{r.note}</InlineNotice> : null}
      {!r.steps.length && r.onboarded ? <Text style={type.small}>Rewards for this friend depend on their vehicle; there is no reward for it right now.</Text> : null}
      <View style={styles.timeline}>
        {items.map((it, i) => (
          <View key={it.key} style={styles.item}>
            <View style={styles.rail}>
              <View style={[styles.dot, it.done && styles.dotDone, it.state === 'expired' && styles.dotExpired]}>
                <Text style={styles.dotText}>{it.done ? '✓' : it.state === 'expired' ? '✕' : '🔒'}</Text>
              </View>
              {i < items.length - 1 ? <View style={[styles.line, it.done && styles.lineDone]} /> : null}
            </View>
            <View style={[styles.box, it.done && styles.boxDone]}>
              <Text style={styles.title}>{it.title}</Text>
              {it.note ? <Text style={type.small}>{it.note}</Text> : null}
              {it.state && it.state !== 'locked' ? <Text style={[type.small, styles.state]}>{STEP_TEXT[it.state] || it.state}</Text> : null}
            </View>
          </View>
        ))}
      </View>
      <Text style={[type.small, styles.foot]}>Rewards follow the terms on offer when your friend joined.</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  head: { gap: 2, marginBottom: spacing.md },
  timeline: { gap: 0 },
  item: { flexDirection: 'row', gap: spacing.md },
  rail: { width: 32, alignItems: 'center' },
  dot: { width: 30, height: 30, borderRadius: 15, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  dotDone: { backgroundColor: colors.successLight, borderColor: colors.success },
  dotExpired: { backgroundColor: colors.errorLight, borderColor: colors.error },
  dotText: { fontSize: 13 },
  line: { flex: 1, width: 2, backgroundColor: colors.border, minHeight: 18 },
  lineDone: { backgroundColor: colors.success },
  box: { flex: 1, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, marginBottom: spacing.md, gap: 2 },
  boxDone: { backgroundColor: colors.successLight, borderColor: colors.success },
  title: { fontSize: 16, fontWeight: '800', color: colors.text },
  state: { fontWeight: '700' },
  foot: { textAlign: 'center', marginTop: spacing.sm },
});
