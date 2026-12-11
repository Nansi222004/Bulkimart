import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Image, Pressable, Share, StyleSheet, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import AppButton from '../../components/AppButton';
import { ErrorView, InlineNotice, LoadingView } from '../../components/StateViews';
import { useToast } from '../../components/Toast';
import * as referralApi from '../../services/referral.api';
import { formatRupees } from '../../utils/money';
import { formatDate } from '../../utils/format';
import { colors, radius, spacing, type } from '../../theme';

const formatPaise = (paise) => formatRupees((Number(paise) || 0) / 100);

/** Picture for a scheme: its first vehicle. */
export const VEHICLE_IMAGE = {
  bicycle: require('../../assets/vehicles/bicycle.webp'),
  bike: require('../../assets/vehicles/bike.webp'),
  auto: require('../../assets/vehicles/three_wheeler.webp'),
  car: require('../../assets/vehicles/car.webp'),
  van: require('../../assets/vehicles/eeco.webp'),
  truck: require('../../assets/vehicles/tata_ace.webp'),
};
const STATUS = { active: 'In progress', completed: 'Finished', under_review: 'Under review', cancelled: 'Cancelled' };

/**
 * Refer tab: "Who are you referring?" (the admin's schemes by vehicle, each "Earn up to ₹X per rider"), share the
 * code for the chosen one, and the riders brought in so far. Tapping a rider opens their step timeline.
 * Everything shown comes from GET /api/referrals/me; nothing here is fixed in the app.
 */
export default function ReferScreen({ navigation }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [picked, setPicked] = useState(null);

  const load = useCallback(async () => {
    try { setData(await referralApi.getMyReferrals()); setError(''); }
    catch (e) { setError(e.message || 'Could not load Refer & Earn.'); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const schemes = useMemo(() => data?.offer?.schemes || [], [data]);
  useEffect(() => { if (!picked && schemes.length) setPicked(schemes[0].key); }, [picked, schemes]);

  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const share = async () => {
    const scheme = schemes.find((s) => s.key === picked);
    if (!data?.share || !scheme) return;
    const message = `Earn with Bulkimart as a ${scheme.vehicleLabels.join(' / ')} delivery partner! `
      + `Sign up with my referral code ${data.share.code}.\nDownload: ${data.share.appLink}`;
    try { await Share.share({ message }); }
    catch (e) { toast.show(e.message || 'Could not open sharing', 'error'); }
  };

  if (error && !data) return <ErrorView message={error} onRetry={load} />;
  if (!data) return <LoadingView message="Loading Refer & Earn…" />;

  return (
    <Screen refreshing={refreshing} onRefresh={onRefresh}>
      <View style={styles.totals}>
        <View style={styles.total}><Text style={type.small}>Earned</Text><Text style={styles.money}>{formatPaise(data.totals.earnedPaise)}</Text></View>
        <View style={styles.total}><Text style={type.small}>Waiting</Text><Text style={styles.money}>{formatPaise(data.totals.waitingPaise)}</Text></View>
        <View style={styles.total}><Text style={type.small}>Riders referred</Text><Text style={styles.money}>{data.totals.referrals}</Text></View>
      </View>

      {!data.canRefer ? <InlineNotice tone="info">{data.reason || 'Referrals are not open right now.'}</InlineNotice> : null}

      {data.canRefer && schemes.length ? (
        <View style={styles.section}>
          <Text style={type.heading}>Who are you referring?</Text>
          {schemes.map((s) => {
            const on = picked === s.key;
            return (
              <Pressable key={s.key} onPress={() => setPicked(s.key)} accessibilityRole="radio" accessibilityState={{ selected: on }}
                style={[styles.option, on && styles.optionOn]}>
                <Image source={VEHICLE_IMAGE[s.vehicleTypes[0]] || VEHICLE_IMAGE.bike} style={styles.vehicle} resizeMode="contain" />
                <View style={styles.grow}>
                  <Text style={styles.optionTitle}>{s.name}</Text>
                  <Text style={type.body}>Earn up to <Text style={styles.bold}>{formatPaise(s.upToPaise)}</Text> per rider</Text>
                  <Text style={type.small}>{s.vehicleLabels.join(', ')}</Text>
                </View>
                <View style={[styles.radio, on && styles.radioOn]}>{on ? <View style={styles.radioDot} /> : null}</View>
              </Pressable>
            );
          })}
          {picked ? <SchemeSteps scheme={schemes.find((s) => s.key === picked)} /> : null}
          <View style={styles.codeBox}>
            <Text style={type.small}>Your referral code</Text>
            <Text style={styles.code} selectable>{data.share?.code}</Text>
          </View>
          <AppButton title="Continue — share with a friend" onPress={share} />
          {data.termsNote ? <Text style={type.small}>{data.termsNote}</Text> : null}
        </View>
      ) : null}

      <View style={styles.section}>
        <Text style={type.heading}>Your referrals</Text>
        {!data.referrals.length ? <Text style={type.small}>Riders who join with your code appear here with their progress.</Text> : null}
        {data.referrals.map((r) => (
          <Pressable key={r._id} onPress={() => navigation.navigate('ReferralDetail', { id: r._id, name: r.name })} accessibilityRole="button"
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface }]}>
            <View style={styles.grow}>
              <Text style={styles.optionTitle}>{r.name} <Text style={type.small}>{r.phone}</Text></Text>
              <Text style={type.small}>Joined {formatDate(r.joinedAt)} · {STATUS[r.status] || r.status}{r.schemeName ? ` · ${r.schemeName}` : ''}</Text>
            </View>
            <View style={styles.end}>
              <Text style={[styles.bold, { color: colors.success }]}>{formatPaise(r.earnedPaise)}</Text>
              <Text style={type.small}>of {formatPaise(r.upToPaise)} ›</Text>
            </View>
          </Pressable>
        ))}
      </View>
    </Screen>
  );
}

function SchemeSteps({ scheme }) {
  if (!scheme) return null;
  return (
    <View style={styles.steps}>
      <Text style={type.label}>Your friend's targets</Text>
      {scheme.milestones.map((m, i) => (
        <Text key={i} style={type.small}>You earn {formatPaise(m.rewardPaise)} when they complete {m.deliveries} deliveries within {m.days} day{m.days === 1 ? '' : 's'} of approval</Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  totals: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md },
  total: { flex: 1, backgroundColor: colors.aquaLight, borderRadius: radius.md, padding: spacing.md, gap: 2 },
  money: { fontSize: 18, fontWeight: '800', color: colors.deepBlue },
  section: { backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.md, gap: spacing.md, marginBottom: spacing.md },
  option: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.white },
  optionOn: { borderColor: colors.primaryDark, backgroundColor: colors.aquaLight },
  vehicle: { width: 72, height: 56 },
  optionTitle: { fontSize: 16, fontWeight: '800', color: colors.text },
  bold: { fontWeight: '800', color: colors.text },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.textMuted, alignItems: 'center', justifyContent: 'center' },
  radioOn: { borderColor: colors.primaryDark },
  radioDot: { width: 11, height: 11, borderRadius: 6, backgroundColor: colors.primaryDark },
  steps: { gap: 4, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surface },
  codeBox: { alignItems: 'center', gap: 2, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.primaryDark },
  code: { fontSize: 24, fontWeight: '800', letterSpacing: 2, color: colors.deepBlue },
  grow: { flex: 1 },
  end: { alignItems: 'flex-end' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border },
});
