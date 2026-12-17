// Route /refer — customer Refer & Earn. Everything shown (rewards, steps, code, share text) comes from
// GET /api/referrals/me; amounts are set by Bulkimart in the admin panel and nothing is fixed in the app.
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Share, StyleSheet, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { request } from '../api/client';
import { useAppTheme } from '../theme/ThemeContext';
import { useUser } from '../context/UserContext';
import { CustomerPage } from '../components/Shell';
import { Text, money } from '../components/ui';
import AccountPageHeader from '../components/AccountPageHeader';
import { useFeedback } from '../lib/feedback';

const paise = p => money((Number(p) || 0) / 100);
const STATUS = { active: 'In progress', completed: 'Finished', under_review: 'Under review', cancelled: 'Cancelled' };
const STEP_TEXT = { earned: 'Earned', waiting: 'Reached — being checked', locked: 'Not yet', expired: 'Time ran out', reversed: 'Taken back', rejected: 'Not paid' };

export default function ReferScreen() {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const ui = useFeedback();
  const { currentUser } = useUser();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(null);

  const load = useCallback(async () => {
    if (!currentUser) return;
    setLoading(true);
    try {
      const { ok, body } = await request('/api/referrals/me');
      if (!ok) throw new Error(body?.message || 'Could not load Refer & Earn.');
      setData(body.data); setError('');
    } catch (e) { setError(e.message || 'Could not load Refer & Earn.'); } finally { setLoading(false); }
  }, [currentUser]);
  useEffect(() => { load(); }, [load]);

  const share = async () => {
    if (!data?.share) return;
    try { await Share.share({ message: data.share.message }); } catch (e) { ui.notify(e.message || 'Could not open sharing', { type: 'error' }); }
  };
  const copy = async () => {
    try { await Clipboard.setStringAsync(data.share.code); ui.notify('Code copied', { type: 'success' }); } catch { ui.notify('Could not copy the code', { type: 'error' }); }
  };

  const steps = data?.offer?.steps || [];
  return <CustomerPage protectedPage nav={false} headerColor={theme.header} background="#f8fafc">
    <AccountPageHeader title="Refer & Earn" />
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 + insets.bottom, gap: 14 }}
      refreshControl={<RefreshControl refreshing={false} onRefresh={load} colors={[theme.primary]} />}>
      {!data ? <View style={styles.card}><Text style={styles.muted}>{loading ? 'Loading Refer & Earn…' : `${error || 'Could not load Refer & Earn.'} Pull down to try again.`}</Text></View> : <>
        <View style={styles.totals}>
          <View style={[styles.total, { backgroundColor: theme.highlight }]}><Text style={styles.small}>Earned</Text><Text style={styles.big}>{paise(data.totals.earnedPaise)}</Text></View>
          <View style={[styles.total, { backgroundColor: theme.highlight }]}><Text style={styles.small}>Waiting</Text><Text style={styles.big}>{paise(data.totals.waitingPaise)}</Text></View>
          <View style={[styles.total, { backgroundColor: theme.highlight }]}><Text style={styles.small}>Friends</Text><Text style={styles.big}>{data.totals.referrals}</Text></View>
        </View>
        {!data.canRefer ? <View style={styles.card}><Text style={styles.muted}>{data.reason || 'Referrals are not open right now.'}</Text></View> : null}
        {data.canRefer ? <View style={styles.card}>
          <Text style={styles.title}>Invite friends, earn up to {paise(data.offer?.upToPaise)} each</Text>
          {steps.map(s => <View key={s.step} style={styles.step}>
            <Text style={{ flex: 1, fontSize: 13, color: '#334155' }}>{s.label}</Text>
            <Text style={{ fontWeight: '800', color: '#0f172a' }}>{paise(s.rewardPaise)}</Text>
          </View>)}
          <Text style={styles.small}>Rewards go to your Bulkimart Wallet. Your friend has {data.offer?.expiryDays} days from joining to finish each step.</Text>
          <Pressable onPress={copy} accessibilityRole="button" accessibilityLabel={`Copy referral code ${data.share?.code}`} style={[styles.codeBox, { borderColor: theme.primary }]}>
            <Text style={styles.small}>Your referral code · tap to copy</Text>
            <Text style={styles.code}>{data.share?.code}</Text>
          </Pressable>
          <Pressable onPress={share} accessibilityRole="button" style={[styles.button, { backgroundColor: theme.action }]}><Text style={{ color: '#fff', fontWeight: '800' }}>Share with friends</Text></Pressable>
          {data.termsNote ? <Text style={styles.small}>{data.termsNote}</Text> : null}
        </View> : null}
        <View style={styles.card}>
          <Text style={styles.title}>Your referrals</Text>
          {!data.referrals.length ? <Text style={styles.muted}>Friends who join with your code appear here with their progress.</Text> : null}
          {data.referrals.map(r => <View key={r._id} style={styles.row}>
            <Pressable onPress={() => setOpen(open === r._id ? null : r._id)} accessibilityRole="button" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: '800', color: '#0f172a' }}>{r.name} <Text style={styles.small}>{r.phone}</Text></Text>
                <Text style={styles.small}>Joined {new Date(r.joinedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} · {STATUS[r.status] || r.status}</Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={{ fontWeight: '800', color: '#16a34a' }}>{paise(r.earnedPaise)}</Text>
                <Text style={styles.small}>of {paise(r.upToPaise)} {open === r._id ? '▴' : '▾'}</Text>
              </View>
            </Pressable>
            {open === r._id ? <View style={{ gap: 6, marginTop: 8 }}>
              {r.status === 'under_review' ? <Text style={[styles.small, { color: '#b45309' }]}>Being checked by Bulkimart. Rewards wait until it is cleared.</Text> : null}
              {r.steps.map(s => <View key={s.key} style={[styles.step, s.state === 'earned' && { backgroundColor: '#dcfce7' }]}>
                <Text style={{ flex: 1, fontSize: 12.5, color: '#334155' }}>{s.label} · {paise(s.rewardPaise)}</Text>
                <Text style={[styles.small, { fontWeight: '700' }]}>{STEP_TEXT[s.state] || s.state}</Text>
              </View>)}
            </View> : null}
          </View>)}
        </View>
      </>}
    </ScrollView>
  </CustomerPage>;
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#fff', padding: 16, borderRadius: 16, borderWidth: 1, borderColor: '#e2e8f0', gap: 10 },
  totals: { flexDirection: 'row', gap: 8 },
  total: { flex: 1, borderRadius: 12, padding: 12, gap: 2 },
  big: { fontSize: 17, fontWeight: '900', color: '#0f172a' },
  small: { fontSize: 11.5, color: '#64748b' },
  muted: { fontSize: 13, color: '#64748b', textAlign: 'center' },
  title: { fontSize: 15, fontWeight: '800', color: '#0f172a' },
  step: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 10, backgroundColor: '#f8fafc' },
  codeBox: { alignItems: 'center', padding: 12, borderRadius: 12, borderWidth: 1.5, borderStyle: 'dashed', gap: 2 },
  code: { fontSize: 24, fontWeight: '900', letterSpacing: 2, color: '#0f172a' },
  button: { alignItems: 'center', paddingVertical: 13, borderRadius: 12 },
  row: { borderTopWidth: 1, borderTopColor: '#f1f5f9', paddingTop: 10 },
});
