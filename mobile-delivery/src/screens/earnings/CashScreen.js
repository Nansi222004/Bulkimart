import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import AppInput from '../../components/AppInput';
import StatusPill from '../../components/StatusPill';
import { InlineNotice, LoadingView } from '../../components/StateViews';
import { useAuth } from '../../context/AuthContext';
import * as deliveryApi from '../../services/delivery.api';
import { codReportLimitPaise, formatPaise, rupeesToPaise } from '../../utils/money';
import { formatDateTime } from '../../utils/format';
import { CASH_LABEL, CASH_TONE, LEDGER_BUCKET, LEDGER_BUCKET_SHORT } from '../../utils/status';
import { colors, radius, spacing, type } from '../../theme';

/**
 * COD cash and verified earnings (web DeliveryFinancePanel). Rider-scoped by the server.
 *   GET  /finances/cod, /finances/ledger, /finances/deliveries   (paginated)
 *   POST /orders/:id/cod/collect | remit { amount, method:'cash', reference, reason }
 * A report is a claim; Bulkimart verifies it. Cash stays "with you" until an admin confirms receipt.
 * Laid out as three tabs (COD cash, Earnings, Trips) so each list reads as rows, not paragraphs.
 */
const TABS = [['cod', 'COD cash'], ['ledger', 'Earnings'], ['trips', 'Trips']];

const words = (value) => (value ? String(value).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '');

function Stat({ label, value, tone }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel} numberOfLines={2}>{label}</Text>
      <Text style={[styles.statValue, tone ? { color: tone } : null]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
    </View>
  );
}

export default function CashScreen() {
  const { profile, refreshProfile } = useAuth();
  const [page, setPage] = useState(1);
  const [tab, setTab] = useState('cod');
  const [howOpen, setHowOpen] = useState(false);
  const [state, setState] = useState({ loading: true, error: '', cod: [], ledger: [], balances: [], trips: [], pages: 1, enabled: false });
  const [selected, setSelected] = useState(null);
  const [form, setForm] = useState({ amount: '', reference: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const generation = useRef(0);

  const load = useCallback(async (p) => {
    const g = ++generation.current;
    setState((s) => ({ ...s, loading: true, error: '' }));
    try {
      const [cod, ledger, trips] = await Promise.all([deliveryApi.getCodOrders(p), deliveryApi.getLedger(p), deliveryApi.getDeliveryFinance(p)]);
      if (g !== generation.current) return;
      const l = ledger.data || {};
      const flags = l.flags || {};
      setState({
        loading: false, error: '', cod: cod.data || [], ledger: l.rows || [], balances: l.balances || [], trips: trips.data || [],
        pages: Math.max(1, cod.meta?.pages || 1, trips.meta?.pages || 1, Math.ceil((l.total || 0) / (l.limit || 1))),
        enabled: Boolean(flags.operations && flags.policyApproved && flags.testsApproved),
      });
    } catch (e) {
      if (g === generation.current) setState((s) => ({ ...s, loading: false, error: e.message || 'Financial records unavailable' }));
    }
  }, []);

  useEffect(() => { load(page); }, [page, load]);

  const isHandover = selected?.cash?.status === 'collected';
  const limitPaise = selected ? codReportLimitPaise(selected.cash) : 0;
  const amountPaise = rupeesToPaise(form.amount);
  const overLimit = form.amount !== '' && amountPaise !== null && amountPaise > limitPaise;
  const invalidAmount = form.amount !== '' && (amountPaise === null || amountPaise <= 0);
  const canSubmit = selected && amountPaise > 0 && !overLimit && form.reference.trim().length >= 4 && form.reason.trim().length >= 5;

  const submit = async () => {
    if (!canSubmit || busy) return;
    setBusy(true); setNotice(null);
    const order = selected;
    try {
      await deliveryApi.reportCod(order._id, isHandover ? 'remit' : 'collect', { amount: amountPaise / 100, reference: form.reference.trim(), reason: form.reason.trim() });
      setSelected(null);
      setNotice({ tone: 'success', text: isHandover
        ? `Handover of ${formatPaise(amountPaise)} for ${order.orderNo} sent to Bulkimart. You will be notified once they confirm receipt.`
        : `Collection of ${formatPaise(amountPaise)} for ${order.orderNo} recorded. Hand the cash over and report it next.` });
      await Promise.allSettled([load(page), refreshProfile()]);
    } catch (e) {
      setNotice({ tone: 'error', text: e.message || 'Could not submit the report.' });
    } finally { setBusy(false); }
  };

  // The server's total across every order (the list is 25 orders a page, so adding up one page undercounts).
  const serverOutstanding = Number(profile?.finance?.reportedCodOutstanding);
  const pageOutstanding = state.cod.reduce((sum, row) => sum + (Number(row.cash?.outstandingPaise) || 0), 0);
  const outstanding = Number.isFinite(serverOutstanding) ? Math.round(serverOutstanding * 100) : pageOutstanding;

  const empty = (text) => (!state.loading && !state.error ? <Text style={styles.empty}>{text}</Text> : null);

  return (
    <Screen refreshing={state.loading && !state.cod.length} onRefresh={() => { load(page); refreshProfile(); }}>
      <View style={styles.hero}>
        <Text style={styles.heroLabel}>{Number.isFinite(serverOutstanding) ? 'Cash in hand' : 'Cash in hand (this page)'}</Text>
        <Text style={styles.heroAmount}>{formatPaise(outstanding)}</Text>
        <Text style={styles.heroNote}>{outstanding > 0 ? 'Hand this to Bulkimart. You can withdraw earnings once it is cleared.' : 'No COD cash with you. Your earnings can be withdrawn.'}</Text>
        {/* QA #52: the chips are the rider's EARNINGS, a separate ledger from the COD cash above; never added to it. */}
        {state.balances.length ? <Text style={styles.heroChipsTitle}>Your earnings (separate from this cash)</Text> : null}
        {state.balances.length ? (
          <View style={styles.heroChips}>
            {state.balances.map((b) => (
              <View key={b._id?.bucket} style={styles.heroChip}>
                <Text style={styles.heroChipLabel} numberOfLines={2}>{LEDGER_BUCKET_SHORT[b._id?.bucket] || words(b._id?.bucket)}</Text>
                <Text style={styles.heroChipValue}>{formatPaise(Math.round(Number(b.amount) * 100))}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>

      <Pressable onPress={() => setHowOpen((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: howOpen }} style={styles.how}>
        <Text style={styles.howTitle}>How COD cash works</Text>
        <Text style={styles.howToggle}>{howOpen ? 'Hide' : 'Show'}</Text>
      </Pressable>
      {howOpen ? (
        <View style={styles.steps}>
          {['Collect the cash from the customer at the door.', 'Report what the customer paid.', 'Hand the cash to Bulkimart and report the deposit or receipt reference.', 'Once Bulkimart confirms it, you can withdraw your earnings.'].map((s, i) => (
            <View key={s} style={styles.step}><Text style={styles.stepNo}>{i + 1}</Text><Text style={[type.body, styles.flex]}>{s}</Text></View>
          ))}
          <Text style={type.small}>COD cash belongs to Bulkimart; it is not your earning.</Text>
        </View>
      ) : null}

      {!state.enabled && !state.loading && !state.error ? <InlineNotice tone="warning">Cash reporting is awaiting policy approval. Contact operations for existing cash obligations.</InlineNotice> : null}
      {state.error ? <InlineNotice tone="error">{state.error}</InlineNotice> : null}
      {notice ? <InlineNotice tone={notice.tone}>{notice.text}</InlineNotice> : null}

      <View style={styles.tabs} accessibilityRole="tablist">
        {TABS.map(([key, label]) => (
          <Pressable key={key} onPress={() => setTab(key)} accessibilityRole="tab" accessibilityState={{ selected: tab === key }} style={[styles.tab, tab === key && styles.tabActive]}>
            <Text style={[styles.tabText, tab === key && styles.tabTextActive]}>{label}</Text>
          </Pressable>
        ))}
      </View>

      {state.loading && !state.cod.length ? <LoadingView message="Loading records…" /> : null}

      {tab === 'cod' && selected ? (
        <Card title={isHandover ? 'Report cash handover' : 'Report cash collection'}>
          <Text style={type.small}>{selected.orderNo}</Text>
          <AppInput label="Amount (₹)" value={form.amount} keyboardType="decimal-pad" onChangeText={(t) => setForm((f) => ({ ...f, amount: t.replace(/[^\d.]/g, '') }))}
            error={overLimit ? `Cannot be more than ${formatPaise(limitPaise)} — the ${isHandover ? 'cash you collected' : 'order amount'}.` : invalidAmount ? 'Enter an amount with at most two decimals.' : ''}
            hint={isHandover ? `The cash you are handing over (you collected ${formatPaise(selected.cash.collectedPaise)}).` : `The exact cash collected from the customer (${formatPaise(selected.cash.duePaise ?? selected.cash.expectedPaise)}).`} />
          <AppInput label="Evidence reference" value={form.reference} maxLength={200} onChangeText={(t) => setForm((f) => ({ ...f, reference: t }))}
            hint={isHandover ? 'Bank deposit slip number, UPI transaction ID or hub receipt number.' : 'A note that identifies this payment, e.g. the order number or OTP time.'} />
          <AppInput label="Details" value={form.reason} maxLength={1000} multiline onChangeText={(t) => setForm((f) => ({ ...f, reason: t }))}
            hint={isHandover ? 'Where and to whom you handed it over.' : 'Anything unusual about this payment.'} />
          <View style={styles.row}>
            <AppButton title="Submit report" style={styles.flex} loading={busy} disabled={!canSubmit} onPress={submit} />
            <AppButton title="Cancel" variant="outline" style={styles.flex} disabled={busy} onPress={() => setSelected(null)} />
          </View>
        </Card>
      ) : null}

      {tab === 'cod' ? (
        <>
          {state.cod.map((row) => {
            const cash = row.cash || {};
            const withYou = Number(cash.outstandingPaise) || 0;
            return (
              <View key={row._id} style={styles.item}>
                <View style={styles.itemHead}>
                  <View style={styles.flex}>
                    <Text style={styles.itemTitle}>{row.orderNo}</Text>
                    {row.createdAt ? <Text style={type.small}>{formatDateTime(row.createdAt)}</Text> : null}
                  </View>
                  <Text style={styles.itemAmount}>{formatPaise(cash.duePaise ?? cash.expectedPaise)}</Text>
                </View>
                <StatusPill tone={CASH_TONE[cash.status] || 'neutral'} label={CASH_LABEL[cash.status] || words(cash.status)} />
                <View style={styles.grid}>
                  <Stat label="You collected" value={formatPaise(cash.collectedPaise)} />
                  <Stat label="You handed over" value={formatPaise(cash.reportedPaise)} />
                  <Stat label="Bulkimart received" value={formatPaise(cash.verifiedPaise)} tone={colors.success} />
                  <Stat label="Still with you" value={formatPaise(withYou)} tone={withYou > 0 ? colors.orangeDark : undefined} />
                </View>
                {row.status === 'delivered' && ['expected', 'collected'].includes(cash.status) ? (
                  <AppButton small disabled={busy || !state.enabled} title={cash.status === 'collected' ? 'Report cash handover' : 'Report cash collection'}
                    onPress={() => { setSelected(row); setNotice(null); setForm({ amount: '', reference: '', reason: '' }); }} />
                ) : null}
              </View>
            );
          })}
          {!state.cod.length ? empty('No COD orders on this page.') : null}
        </>
      ) : null}

      {tab === 'ledger' ? (
        <View style={styles.list}>
          {state.ledger.map((e) => {
            const credit = e.direction === 'credit';
            return (
              <View key={e._id} style={styles.entry}>
                <View style={[styles.entryIcon, { backgroundColor: credit ? colors.successLight : colors.errorLight }]}>
                  <Text style={[styles.entryIconText, { color: credit ? colors.success : colors.error }]}>{credit ? '+' : '−'}</Text>
                </View>
                <View style={styles.flex}>
                  <Text style={type.label} numberOfLines={2}>{e.description || words(e.type)}</Text>
                  <Text style={type.small}>{LEDGER_BUCKET[e.bucket] || words(e.bucket)}{e.createdAt ? ` · ${formatDateTime(e.createdAt)}` : ''}</Text>
                  {e.reference || e.entryNo ? <Text style={styles.ref} numberOfLines={1}>Ref {e.reference || e.entryNo}</Text> : null}
                </View>
                <Text style={[styles.entryAmount, { color: credit ? colors.success : colors.error }]}>{credit ? '+' : '−'}{formatPaise(Math.round(Number(e.amount) * 100))}</Text>
              </View>
            );
          })}
          {!state.ledger.length ? empty('No earning or payout entries on this page.') : null}
        </View>
      ) : null}

      {tab === 'trips' ? (
        <View style={styles.list}>
          {state.trips.map((t) => {
            const earned = Number.isFinite(t.partnerEarnings);
            return (
              <View key={t._id} style={styles.entry}>
                <View style={styles.flex}>
                  <Text style={type.label}>{words(t.status)}{t.endTime ? ` · ${formatDateTime(t.endTime)}` : ''}</Text>
                  {t.ratesUsed?.rateId ? (
                    <Text style={type.small}>
                      Base {formatPaise(Math.round(t.ratesUsed.base * 100))} + {formatPaise(Math.round(t.ratesUsed.perKm * 100))}/km × {Number.isFinite(t.route?.distanceKm) ? `${t.route.distanceKm.toFixed(2)} km` : 'distance pending'}
                    </Text>
                  ) : <Text style={type.small}>Rate details are being checked.</Text>}
                  <Text style={styles.ref}>{words(t.financialEarningStatus) || 'Older record — being checked'}</Text>
                </View>
                <Text style={[styles.entryAmount, { color: earned ? colors.success : colors.textMuted }]}>{earned ? formatPaise(Math.round(t.partnerEarnings * 100)) : '—'}</Text>
              </View>
            );
          })}
          {!state.trips.length ? empty('No delivery records on this page.') : null}
        </View>
      ) : null}

      {state.pages > 1 ? (
        <View style={styles.row}>
          <AppButton small variant="outline" style={styles.flex} title="Previous" disabled={state.loading || page <= 1} onPress={() => setPage((p) => p - 1)} />
          <Text style={[type.body, styles.pageText]}>Page {page} of {state.pages}</Text>
          <AppButton small variant="outline" style={styles.flex} title="Next" disabled={state.loading || page >= state.pages} onPress={() => setPage((p) => p + 1)} />
        </View>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  pageText: { textAlign: 'center', minWidth: 110 },
  hero: { backgroundColor: colors.deepBlue, borderRadius: radius.lg, padding: spacing.lg, gap: spacing.xs },
  heroLabel: { fontSize: 14, fontWeight: '600', color: '#bfe9fb' },
  heroAmount: { fontSize: 34, fontWeight: '800', color: colors.white },
  heroNote: { fontSize: 13, lineHeight: 18, color: '#dbeafe' },
  heroChipsTitle: { color: 'rgba(255,255,255,0.85)', fontSize: 12, fontWeight: '700', marginTop: spacing.md },
  heroChips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm },
  heroChip: { flexGrow: 1, flexBasis: '45%', backgroundColor: 'rgba(255,255,255,0.12)', borderRadius: radius.md, padding: spacing.sm },
  heroChipLabel: { fontSize: 12, color: '#bfe9fb' },
  heroChipValue: { fontSize: 16, fontWeight: '800', color: colors.white },
  how: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: colors.aquaLight, borderRadius: radius.md, paddingHorizontal: spacing.lg, minHeight: 48 },
  howTitle: { fontSize: 15, fontWeight: '700', color: colors.deepBlue },
  howToggle: { fontSize: 14, fontWeight: '700', color: colors.primaryDark },
  steps: { backgroundColor: colors.white, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: spacing.lg, gap: spacing.sm },
  step: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  stepNo: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.primaryDark, color: colors.white, textAlign: 'center', fontWeight: '800', lineHeight: 24, fontSize: 13 },
  tabs: { flexDirection: 'row', backgroundColor: colors.surface, borderRadius: radius.pill, padding: 4, borderWidth: 1, borderColor: colors.border },
  tab: { flex: 1, minHeight: 44, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  tabActive: { backgroundColor: colors.deepBlue },
  tabText: { fontSize: 15, fontWeight: '700', color: colors.textSecondary },
  tabTextActive: { color: colors.white },
  item: { backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.lg, gap: spacing.sm },
  itemHead: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  itemTitle: { fontSize: 16, fontWeight: '800', color: colors.text },
  itemAmount: { fontSize: 20, fontWeight: '800', color: colors.deepBlue },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  stat: { flexGrow: 1, flexBasis: '45%', backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.sm },
  statLabel: { fontSize: 12, color: colors.textSecondary },
  statValue: { fontSize: 16, fontWeight: '800', color: colors.text },
  list: { backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, paddingHorizontal: spacing.lg },
  entry: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border },
  entryIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  entryIconText: { fontSize: 20, fontWeight: '800' },
  entryAmount: { fontSize: 16, fontWeight: '800' },
  ref: { fontSize: 12, color: colors.textMuted },
  empty: { ...type.small, textAlign: 'center', paddingVertical: spacing.lg },
});
