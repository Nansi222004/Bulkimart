import React, { useCallback, useState } from 'react';
import { Pressable, Share, StyleSheet, ToastAndroid, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import AppButton from '../../components/AppButton';
import { ErrorView, InlineNotice, LoadingView } from '../../components/StateViews';
import * as referralApi from '../../services/referral.api';
import { fullDate, paiseMoney } from '../../utils/format';
import { colors, radius, spacing, type } from '../../theme';

export const REFERRAL_STATUS = { active: 'In progress', completed: 'Finished', under_review: 'Under review', cancelled: 'Cancelled' };

/**
 * Menu → Refer & Earn: invite other sellers with your code. What you earn (on sign-up and/or once Bulkimart approves
 * their store) is set by Bulkimart and comes from GET /api/referrals/me; nothing is fixed in the app.
 */
export default function ReferScreen({ navigation }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try { setData(await referralApi.getMyReferrals()); setError(''); }
    catch (e) { setError(e.message || 'Could not load Refer & Earn.'); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const share = async () => {
    if (!data?.share) return;
    try { await Share.share({ message: data.share.message }); }
    catch (e) { ToastAndroid.show(e.message || 'Could not open sharing', ToastAndroid.SHORT); }
  };

  if (error && !data) return <ErrorView message={error} onRetry={load} />;
  if (!data) return <LoadingView message="Loading Refer & Earn…" />;
  const totals = data.totals || {};
  const steps = Array.isArray(data.offer?.steps) ? data.offer.steps : [];
  const referrals = Array.isArray(data.referrals) ? data.referrals : [];

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      <View style={styles.totals}>
        <View style={styles.total}><Text style={type.small}>Earned</Text><Text style={styles.money}>{paiseMoney(totals.earnedPaise)}</Text></View>
        <View style={styles.total}><Text style={type.small}>Waiting</Text><Text style={styles.money}>{paiseMoney(totals.waitingPaise)}</Text></View>
        <View style={styles.total}><Text style={type.small}>Sellers referred</Text><Text style={styles.money}>{totals.referrals ?? '—'}</Text></View>
      </View>

      {!data.canRefer ? <InlineNotice tone="info">{data.reason || 'Referrals are not open right now.'}</InlineNotice> : null}

      {data.canRefer ? (
        <View style={styles.section}>
          <Text style={type.heading}>Invite a seller, earn up to {paiseMoney(data.offer?.upToPaise)}</Text>
          {steps.map((s) => (
            <View key={s.step} style={styles.stepRow}>
              <Text style={[type.body, styles.grow]}>{s.label}</Text>
              <Text style={styles.bold}>{paiseMoney(s.rewardPaise)}</Text>
            </View>
          ))}
          {data.offer?.expiryDays ? <Text style={type.small}>Your friend has {data.offer.expiryDays} days from joining to finish each step.</Text> : null}
          <View style={styles.codeBox}>
            <Text style={type.small}>Your referral code</Text>
            <Text style={styles.code} selectable>{data.share?.code}</Text>
          </View>
          <AppButton title="Share with a seller friend" onPress={share} />
          {data.termsNote ? <Text style={type.small}>{data.termsNote}</Text> : null}
        </View>
      ) : null}

      <View style={styles.section}>
        <Text style={type.heading}>Your referrals</Text>
        {!referrals.length ? <Text style={type.small}>Sellers who join with your code appear here with their progress.</Text> : null}
        {referrals.map((r) => (
          <Pressable key={r._id} onPress={() => navigation.navigate('ReferralDetail', { id: r._id })} accessibilityRole="button"
            style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
            <View style={styles.grow}>
              <Text style={styles.name}>{r.name} <Text style={type.small}>{r.phone}</Text></Text>
              <Text style={type.small}>Joined {fullDate(r.joinedAt)} · {REFERRAL_STATUS[r.status] || r.status}</Text>
            </View>
            <View style={styles.end}>
              <Text style={[styles.bold, styles.earned]}>{paiseMoney(r.earnedPaise)}</Text>
              <Text style={type.small}>of {paiseMoney(r.upToPaise)} ›</Text>
            </View>
          </Pressable>
        ))}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  totals: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md },
  total: { flex: 1, backgroundColor: colors.aquaLight, borderRadius: radius.md, padding: spacing.md, gap: 2 },
  money: { fontSize: 18, fontWeight: '800', color: colors.deepBlue },
  section: { backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.md, gap: spacing.md, marginBottom: spacing.md },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surface },
  codeBox: { alignItems: 'center', gap: 2, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.primaryDark },
  code: { fontSize: 24, fontWeight: '800', letterSpacing: 2, color: colors.deepBlue },
  name: { fontSize: 16, fontWeight: '800', color: colors.text },
  bold: { fontWeight: '800', color: colors.text },
  earned: { color: colors.success },
  grow: { flex: 1 },
  end: { alignItems: 'flex-end' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border },
  rowPressed: { backgroundColor: colors.surface },
});
