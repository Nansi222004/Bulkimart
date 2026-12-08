import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import { EmptyView, ErrorView, InlineNotice, LoadingView } from '../../components/StateViews';
import { showAlert } from '../../components/AppDialog';
import useApiResource from '../../hooks/useApiResource';
import { BRAND_STATUS, getMyBrands, withdrawBrand } from '../../services/brand.api';
import { colors, radius, spacing, type } from '../../theme';

const when = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

/** My brands: registrations with their review status, and the way to register a new brand. */
export default function BrandsScreen({ navigation }) {
  const { data, error, loading, refreshing, reload, refresh } = useApiResource(getMyBrands, []);
  const [busyId, setBusyId] = useState(null);
  // Coming back from the registration form shows the new request.
  useEffect(() => navigation.addListener('focus', () => { if (data) refresh(); }), [navigation, data, refresh]);

  const withdraw = useCallback((b) => showAlert('Withdraw this registration?', `“${b.name}” will no longer be reviewed. You can register it again later.`, [
    { text: 'Keep it', style: 'cancel' },
    { text: 'Withdraw', style: 'destructive', onPress: async () => {
      setBusyId(b._id);
      try { await withdrawBrand(b._id); await refresh(); } catch (e) { showAlert('Could not withdraw', e?.message || 'Please try again.'); } finally { setBusyId(null); }
    } },
  ]), [refresh]);

  if (loading && !data) return <LoadingView message="Loading your brands…" />;
  if (error && !data) return <ErrorView message={error} onRetry={reload} />;
  const rows = data?.rows || [];
  return (
    <Screen refreshing={refreshing} onRefresh={refresh}>
      <Card title="Your own brand">
        <Text style={type.body}>Sell under your own brand name. If you have a trademark — registered (®) or applied for (TM) — register the brand here with the certificate or application receipt.</Text>
        <Text style={[type.small, styles.gap]}>After Bulkimart approves it, the brand appears in the Brand list when you add a product, and only you (and sellers the owner authorised) can use it. No trademark? Keep choosing “Generic / Unbranded”.</Text>
        <AppButton title="Register a brand" onPress={() => navigation.navigate('RegisterBrand')} style={styles.gap} />
      </Card>
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      {!rows.length ? <EmptyView title="No brands yet" message="Brands you register and their review status appear here." /> : rows.map((b) => {
        const st = BRAND_STATUS[b.status] || BRAND_STATUS.pending;
        return (
          <Card key={b._id} title={b.name} right={<View style={[styles.pill, { backgroundColor: st.bg }]}><Text style={[styles.pillText, { color: st.tone }]}>{st.label}</Text></View>}>
            <Text style={type.small}>
              {b.trademarkStatus === 'registered' ? 'Registered trademark ®' : 'Trademark applied for (TM)'} · No. {b.trademarkNumber}{b.trademarkClass ? ` · Class ${b.trademarkClass}` : ''}
            </Text>
            <Text style={type.small}>{b.relation === 'owner' ? 'You own the trademark' : `Authorised by ${b.holderName}`} · sent {when(b.createdAt)}</Text>
            {b.status === 'approved' ? <InlineNotice tone="success">You can choose “{b.name}” as the Brand when you add or edit a product.</InlineNotice> : null}
            {b.reviewNote && ['rejected', 'revoked'].includes(b.status) ? <InlineNotice tone="error">Reason: {b.reviewNote}</InlineNotice> : null}
            {b.status === 'pending' ? <AppButton small variant="outline" title="Withdraw" loading={busyId === b._id} disabled={Boolean(busyId)} onPress={() => withdraw(b)} style={styles.gap} /> : null}
            {['rejected', 'revoked', 'withdrawn'].includes(b.status) ? <AppButton small variant="outline" title="Register again" onPress={() => navigation.navigate('RegisterBrand', { name: b.name })} style={styles.gap} /> : null}
          </Card>
        );
      })}
    </Screen>
  );
}

const styles = StyleSheet.create({
  gap: { marginTop: spacing.sm },
  pill: { paddingHorizontal: spacing.sm, paddingVertical: 3, borderRadius: radius.pill },
  pillText: { fontSize: 11.5, fontWeight: '800', color: colors.text },
});
