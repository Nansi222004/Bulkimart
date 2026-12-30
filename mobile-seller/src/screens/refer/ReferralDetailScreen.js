import React, { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import { ErrorView, InlineNotice, LoadingView } from '../../components/StateViews';
import * as referralApi from '../../services/referral.api';
import { fullDate, paiseMoney } from '../../utils/format';
import { colors, radius, spacing, type } from '../../theme';
import { REFERRAL_STATUS } from './ReferScreen';

const STEP_TEXT = { earned: 'Earned', waiting: 'Reached — being checked', locked: 'Not yet', expired: 'Time ran out', reversed: 'Taken back', rejected: 'Not paid' };

/** One referred seller: each step with its reward, on the terms on offer when they joined. */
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
  const steps = Array.isArray(r.steps) ? r.steps : [];
  return (
    <Screen refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }}>
      <View style={styles.head}>
        <Text style={type.heading}>{r.name} <Text style={type.small}>{r.phone}</Text></Text>
        <Text style={type.small}>Joined {fullDate(r.joinedAt)} · {REFERRAL_STATUS[r.status] || r.status} · earned {paiseMoney(r.earnedPaise)} of {paiseMoney(r.upToPaise)}</Text>
      </View>
      {r.status === 'under_review' ? <InlineNotice tone="warning">This referral is being checked by Bulkimart. Rewards wait until it is cleared.</InlineNotice> : null}
      {r.status === 'cancelled' ? <InlineNotice tone="error">This referral was cancelled.</InlineNotice> : null}
      {r.note ? <InlineNotice tone="info">{r.note}</InlineNotice> : null}
      {steps.map((s) => {
        const done = s.state === 'earned';
        return (
          <View key={s.key} style={[styles.box, done && styles.boxDone]}>
            <Text style={styles.title}>{s.label}</Text>
            <Text style={type.small}>You earn {paiseMoney(s.rewardPaise)} · {STEP_TEXT[s.state] || s.state}</Text>
          </View>
        );
      })}
      <Text style={[type.small, styles.foot]}>Rewards follow the terms on offer when your friend joined.</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  head: { gap: 2, marginBottom: spacing.md },
  box: { padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, marginBottom: spacing.md, gap: 2 },
  boxDone: { backgroundColor: colors.successLight, borderColor: colors.success },
  title: { fontSize: 16, fontWeight: '800', color: colors.text },
  foot: { textAlign: 'center', marginTop: spacing.sm },
});
