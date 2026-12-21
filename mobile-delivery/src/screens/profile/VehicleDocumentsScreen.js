import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import AppInput from '../../components/AppInput';
import DocumentPhotoField from '../../components/DocumentPhotoField';
import DatePickerField from '../../components/DatePickerField';
import { ErrorView, InlineNotice, LoadingView } from '../../components/StateViews';
import { useToast } from '../../components/Toast';
import { getVehicleDocuments, submitVehicleDocument } from '../../services/delivery.api';
import { formatDate, tomorrowIso } from '../../utils/dateFormat';
import { colors, radius, spacing, type } from '../../theme';

/**
 * Profile → Vehicle documents: RC, insurance and the other documents the rider's vehicle needs
 * (backend services/vehicleCompliance.service.js). Each upload waits for an admin's review; a renewed copy
 * does not stop the earlier approved one from counting. While the server is in warning mode (`enforced` false)
 * missing documents are only flagged, no orders are held back.
 */
const day = (d) => formatDate(d, { fallback: '' });
const tomorrow = () => tomorrowIso();

function statusOf(doc) {
  if (!doc) return { text: 'Not uploaded', tone: 'warning' };
  const s = doc.submission, a = doc.approved;
  const subMeta = [s?.number && `No. ${s.number}`, s?.expiryDate && `expires ${day(s.expiryDate)}`].filter(Boolean).join(' · ');
  if (s?.status === 'pending') return { text: a ? `Renewal waiting for review${subMeta ? ` (${subMeta})` : ''} · current copy valid${a.expiryDate ? ` to ${day(a.expiryDate)}` : ''}` : `Waiting for review${subMeta ? ` · ${subMeta}` : ''}`, tone: 'info' };
  if (s?.status === 'rejected') return { text: `Not accepted: ${s.rejectionReason || 'upload a new copy'}${s.expiryDate ? ` · expiry ${day(s.expiryDate)}` : ''}`, tone: 'error' };
  if (a?.expired) return { text: `Expired on ${day(a.expiryDate)}. Upload the renewed document.`, tone: 'error' };
  if (a) return { text: `Approved${a.expiryDate ? ` · valid to ${day(a.expiryDate)}` : ''}${a.meta?.classes?.length ? ` · ${a.meta.classes.join(', ')}` : ''}`, tone: 'success' };
  return { text: 'Not uploaded', tone: 'warning' };
}

function UploadForm({ type: t, doc, licenceClasses, onDone, onCancel }) {
  const toast = useToast();
  const prev = doc?.submission;
  const [v, setV] = useState({ number: prev?.number || '', expiryDate: '', payloadKg: prev?.meta?.payloadKg ? String(prev.meta.payloadKg) : '', classes: prev?.meta?.classes || [], file: null });
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const isLicence = t.code === 'licence';
  const save = async () => {
    const problem = isLicence ? (!v.classes.length ? 'Choose the vehicle classes printed on your licence.' : '')
      : (t.requiresNumber && !v.number.trim() ? `Enter the ${t.name} number.` : '') || (t.requiresExpiry && !v.expiryDate ? 'Choose the expiry date printed on the document.' : '') || (!v.file ? 'Add a photo of the document.' : '');
    if (problem) { setError(problem); return; }
    setBusy(true); setError('');
    try {
      await submitVehicleDocument({ code: t.code, number: v.number.trim(), expiryDate: v.expiryDate, payloadKg: v.payloadKg, classes: v.classes, file: v.file });
      toast?.show('Sent for review. We will let you know once it is checked.', 'success');
      await onDone();
    } catch (e) { setError(e.message || 'The document could not be sent.'); }
    finally { setBusy(false); }
  };
  return <View style={styles.form}>
    {isLicence ? <>
      <Text style={type.small}>Tick every vehicle class printed on your driving licence. We check it against the licence photo you already gave us.</Text>
      <View style={styles.chips}>{licenceClasses.map((c) => { const on = v.classes.includes(c.code); return <Pressable key={c.code} accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={() => setV((s) => ({ ...s, classes: on ? s.classes.filter((x) => x !== c.code) : [...s.classes, c.code] }))} style={[styles.chip, on && styles.chipActive]}><Text style={[styles.chipText, on && styles.chipTextActive]}>{c.code}</Text><Text style={type.small}>{c.name}</Text></Pressable>; })}</View>
    </> : <>
      {t.requiresNumber ? <AppInput label={`${t.name} number`} required value={v.number} onChangeText={(x) => setV((s) => ({ ...s, number: x }))} autoCapitalize="characters" /> : null}
      {t.requiresExpiry ? <DatePickerField label="Valid until" value={v.expiryDate} minDate={tomorrow()} onChange={(d) => setV((s) => ({ ...s, expiryDate: d }))} hint="The expiry date printed on the document." /> : null}
      {t.code === 'rc' ? <AppInput label="Payload on the RC (kg, optional)" value={v.payloadKg} onChangeText={(x) => setV((s) => ({ ...s, payloadKg: x.replace(/[^\d.]/g, '') }))} keyboardType="decimal-pad" /> : null}
      <DocumentPhotoField label={`${t.name} photo`} required value={v.file} onChange={(f) => setV((s) => ({ ...s, file: f }))} />
    </>}
    {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
    <View style={styles.row}>
      <AppButton title="Send for review" style={styles.flex} loading={busy} onPress={save} />
      <AppButton title="Cancel" variant="outline" style={styles.flex} disabled={busy} onPress={onCancel} />
    </View>
  </View>;
}

export default function VehicleDocumentsScreen({ navigation }) {
  const [view, setView] = useState(null), [error, setError] = useState(''), [open, setOpen] = useState(''), [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => {
    setError('');
    try { setView(await getVehicleDocuments()); }
    catch (e) { setError(e.message || 'Could not load your documents.'); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => navigation.addListener('focus', load), [navigation, load]);
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };
  if (error && !view) return <ErrorView message={error} onRetry={load} />;
  if (!view) return <LoadingView message="Loading your documents…" />;

  const byCode = new Map(view.documents.map((d) => [d.code, d]));
  // Required documents first; the licence-classes entry only when a vehicle asks for it or it was uploaded.
  const types = view.documentTypes.filter((t) => t.required || byCode.has(t.code) || (t.code !== 'licence' && (view.vehicleMotor ?? view.vehicleType !== 'bicycle')))
    .sort((a, b) => Number(b.required) - Number(a.required));
  const problems = view.vehicles.filter((v) => !v.eligible);
  return <Screen refreshing={refreshing} onRefresh={onRefresh}>
    <Card title="Your work">
      {view.vehicles.length ? view.vehicles.map((v) => <View key={v.id} style={styles.workRow}>
        <Text style={type.bodyStrong || type.body}>{v.eligible ? '✅' : '⚠️'} {v.name}</Text>
        {!v.eligible ? (v.problems || []).map((p) => <Text key={p.reason} style={type.small}>• {p.message}</Text>) : <Text style={type.small}>All documents in order.</Text>}
      </View>) : <Text style={type.small}>No vehicle work is open for your vehicle yet.</Text>}
      {problems.length > 0 && !view.enforced ? <InlineNotice tone="warning">You can still take orders for now, but please upload the missing documents soon. Orders will need them later.</InlineNotice> : null}
      {view.licence && (view.vehicleMotor ?? view.vehicleType !== 'bicycle') && view.licence.required !== false && !view.licence.onFile ? <InlineNotice tone="error">Add your driving licence under Profile → Change vehicle.</InlineNotice> : null}
      <Text style={type.small}>Vehicle: {view.vehicleLabel || view.vehicleType || '—'} {view.vehicleNo || ''}. If you change your vehicle, upload the documents for the new one.</Text>
    </Card>
    {types.map((t) => {
      const doc = byCode.get(t.code), st = statusOf(doc);
      return <Card key={t.code} title={`${t.name}${t.required ? '' : ' (optional)'}`}>
        {t.description ? <Text style={type.small}>{t.description}</Text> : null}
        <InlineNotice tone={st.tone}>{st.text}</InlineNotice>
        {open === t.code
          ? <UploadForm type={t} doc={doc} licenceClasses={view.licenceClasses || []} onCancel={() => setOpen('')} onDone={async () => { setOpen(''); await load(); }} />
          : <AppButton small variant="outline" title={doc ? (t.code === 'licence' ? 'Update licence classes' : 'Upload a new copy') : (t.code === 'licence' ? 'Add licence classes' : 'Upload')} onPress={() => setOpen(t.code)} />}
      </Card>;
    })}
  </Screen>;
}

const styles = StyleSheet.create({
  form: { marginTop: spacing.sm, gap: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginVertical: spacing.sm },
  chip: { minHeight: 44, paddingHorizontal: spacing.md, paddingVertical: spacing.xs, justifyContent: 'center', borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.white, maxWidth: '100%' },
  chipActive: { borderColor: colors.primaryDark, backgroundColor: colors.aquaLight },
  chipText: { fontSize: 15, fontWeight: '700', color: colors.text },
  chipTextActive: { color: colors.deepBlue },
  row: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  flex: { flex: 1 },
  workRow: { marginBottom: spacing.sm },
});
