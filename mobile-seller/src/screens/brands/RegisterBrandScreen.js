import React, { useState } from 'react';
import { StyleSheet } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import AppInput from '../../components/AppInput';
import OptionPicker from '../../components/OptionPicker';
import DocumentField from '../../components/DocumentField';
import { InlineNotice } from '../../components/StateViews';
import { showAlert } from '../../components/AppDialog';
import { brandFormIssue, registerBrand } from '../../services/brand.api';
import { spacing, type } from '../../theme';

const RELATIONS = [
  { value: 'owner', label: 'I own this trademark', hint: 'The certificate or application is in my or my company’s name' },
  { value: 'authorised', label: 'I am authorised by the owner', hint: 'Distributor or reseller with a letter from the trademark owner' },
];
const STATUSES = [
  { value: 'registered', label: 'Registered (®)', hint: 'You have the registration certificate' },
  { value: 'applied', label: 'Applied for (TM)', hint: 'You have the application receipt; registration is pending' },
];

/** Register a brand with trademark proof. Bulkimart reviews it; the seller is notified of the decision. */
export default function RegisterBrandScreen({ navigation, route }) {
  const [form, setForm] = useState(() => ({ name: route?.params?.name || '', relation: 'owner', trademarkStatus: 'registered', trademarkNumber: '', trademarkClass: '', holderName: '', proof: null, authorisation: null, note: '' }));
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const issue = brandFormIssue(form);

  const submit = async () => {
    setTried(true);
    if (issue) return;
    setBusy(true);
    try {
      await registerBrand(form);
      showAlert('Brand sent for review', `We will check the trademark proof for “${form.name.trim()}” and notify you. Once approved, it appears in the Brand list when you add a product.`,
        [{ text: 'OK', onPress: () => navigation.goBack() }]);
    } catch (e) {
      showAlert('Could not send', e?.message || 'Please check the details and try again.');
    } finally { setBusy(false); }
  };

  return (
    <Screen>
      <Card title="Brand">
        <AppInput label="Brand name" required value={form.name} maxLength={60} editable={!busy} onChangeText={(t) => set('name', t)} hint="Exactly as customers should see it, e.g. Neelam Herbals" />
        <OptionPicker label="Your relation to the trademark" required value={form.relation} options={RELATIONS} disabled={busy} onChange={(v) => set('relation', v)} />
      </Card>
      <Card title="Trademark">
        <OptionPicker label="Trademark status" required value={form.trademarkStatus} options={STATUSES} disabled={busy} onChange={(v) => set('trademarkStatus', v)} />
        <AppInput label={form.trademarkStatus === 'applied' ? 'Application number' : 'Registration number'} required value={form.trademarkNumber} maxLength={30} autoCapitalize="characters" editable={!busy} onChangeText={(t) => set('trademarkNumber', t)} />
        <AppInput label="Class (optional)" value={form.trademarkClass} maxLength={2} keyboardType="number-pad" editable={!busy} onChangeText={(t) => set('trademarkClass', t.replace(/\D/g, ''))} hint="1–45, as on the certificate (e.g. 3 for cosmetics, 30 for food)" />
        <AppInput label="Trademark holder’s name" required value={form.holderName} maxLength={120} editable={!busy} onChangeText={(t) => set('holderName', t)} hint="The person or company named on the certificate or application" />
      </Card>
      <Card title="Documents">
        <DocumentField label={form.trademarkStatus === 'applied' ? 'Application receipt' : 'Registration certificate'} hint="PDF, JPG or PNG, up to 5 MB" required value={form.proof} disabled={busy} onChange={(d) => set('proof', d)} />
        {form.relation === 'authorised' ? (
          <DocumentField label="Authorisation letter from the owner" hint="On the owner’s letterhead, naming your business" required value={form.authorisation} disabled={busy} onChange={(d) => set('authorisation', d)} />
        ) : null}
        <AppInput label="Note for the reviewer (optional)" value={form.note} maxLength={500} multiline editable={!busy} onChangeText={(t) => set('note', t)} />
      </Card>
      {tried && issue ? <InlineNotice tone="error">{issue}</InlineNotice> : null}
      <Text style={[type.small, styles.gap]}>Documents are kept private and seen only by the Bulkimart team reviewing your brand.</Text>
      <AppButton title="Send for review" loading={busy} disabled={busy} onPress={submit} style={styles.gap} />
    </Screen>
  );
}

const styles = StyleSheet.create({ gap: { marginTop: spacing.md } });
