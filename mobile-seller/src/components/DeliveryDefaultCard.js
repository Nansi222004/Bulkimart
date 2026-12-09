import React, { useState } from 'react';
import { StyleSheet, ToastAndroid, View } from 'react-native';
import { Text } from './AppText';
import Card from './Card';
import AppButton from './AppButton';
import KeyValueRow from './KeyValueRow';
import OptionPicker from './OptionPicker';
import SwitchRow from './SwitchRow';
import { InlineNotice } from './StateViews';
import { useAuth } from '../context/AuthContext';
import { DELIVERY_HINTS } from '../utils/deliveryMethod';
import { getRegistrationDeliveryMethods } from '../services/onboarding.api';
import { changeDeliveryDefault } from '../services/settings.api';
import { describeFbbRates } from '../services/fbb.api';
import { spacing, type } from '../theme';

const STATUS_TEXT = {
  pending_approval: 'Pending approval', setup_pending: 'Setup pending', subscription_required: 'Subscription required',
  area_required: 'Delivery area needed', active: 'Active',
};

/**
 * The default delivery method every new Shop All product inherits (GET /api/sellers/me → deliveryDefault).
 * An approved seller can change it here (PUT /api/sellers/delivery-default): new products only; products already
 * listed keep their method and orders keep theirs. `compact` (Products) shows only a short line unless something
 * is pending (FBB approval, Self Delivery area), in which case the next steps are listed.
 */
export default function DeliveryDefaultCard({ compact = false }) {
  const { deliveryDefault: view, refreshSeller } = useAuth();
  const [editing, setEditing] = useState(false);
  const [info, setInfo] = useState({ state: 'idle', data: null });
  const [choice, setChoice] = useState({ method: '', fbbChargesAccepted: false });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  if (!view) return null;
  const pending = view.status !== 'active';
  if (compact && !pending) return <Text style={type.small}>New products use your default delivery method: {view.label}.</Text>;

  const load = async () => {
    setInfo({ state: 'loading', data: null });
    try { setInfo({ state: 'ready', data: await getRegistrationDeliveryMethods() }); } catch { setInfo({ state: 'error', data: null }); }
  };
  const open = () => { setChoice({ method: view.method, fbbChargesAccepted: false }); setError(null); setEditing(true); load(); };
  const options = info.data?.options || [];
  const chosen = options.find((o) => o.value === choice.method) || null;
  const changed = choice.method && choice.method !== view.method;
  const canSave = changed && (choice.method !== 'fbb' || choice.fbbChargesAccepted) && !saving;

  const save = async () => {
    setSaving(true); setError(null);
    try {
      await changeDeliveryDefault({
        method: choice.method,
        fbbChargesAccepted: choice.fbbChargesAccepted === true,
        acceptedChargeVersion: info.data?.fbbCharges?.current?.version ?? undefined,
      });
      setEditing(false);
      ToastAndroid.show('Default delivery method changed. New products will use it.', ToastAndroid.SHORT);
      await refreshSeller();
    } catch (e) {
      setError(e?.message || 'Could not change the default delivery method');
    } finally { setSaving(false); }
  };

  return (
    <Card title="Default delivery method">
      <KeyValueRow label="Method" value={view.label} />
      <KeyValueRow label="Status" value={STATUS_TEXT[view.status] || view.status} />
      {!compact ? <Text style={type.small}>{DELIVERY_HINTS[view.method]}</Text> : null}
      {view.nextSteps?.length ? (
        <InlineNotice tone={pending ? 'warning' : 'info'}>{view.nextSteps.map((step, i) => `${i + 1}. ${step}`).join('\n')}</InlineNotice>
      ) : null}

      {!compact && editing ? (
        <View style={styles.gap}>
          <Text style={type.small}>Choose the method new products will use. Products you already listed keep their current method, and orders already placed are not affected.</Text>
          {info.state === 'loading' ? <Text style={type.small}>Loading delivery methods…</Text> : null}
          {info.state === 'error' ? <InlineNotice tone="error">Could not load the delivery methods. <Text style={type.small} onPress={load}>Try again</Text></InlineNotice> : null}
          {info.state === 'ready' ? (
            <OptionPicker label="New default" required placeholder="Select a delivery method" value={choice.method}
              options={options.filter((o) => o.available).map((o) => ({ value: o.value, label: o.label, hint: o.summary }))}
              onChange={(method) => { setError(null); setChoice({ method, fbbChargesAccepted: false }); }} />
          ) : null}
          {chosen && changed ? (
            <View style={styles.gap}>
              <Text style={type.small}>Payments: {chosen.cod}</Text>
              <Text style={type.small}>Charges: {chosen.charges}</Text>
            </View>
          ) : null}
          {choice.method === 'self_delivery' && changed ? (
            <InlineNotice tone="info">Self Delivery needs your delivery area (pincodes or states) saved first, in the Self Delivery area card.</InlineNotice>
          ) : null}
          {view.method === 'fbb' && changed ? (
            <InlineNotice tone="warning">Your existing FBB products stay with Fulfilled by Bulkimart and keep selling from the warehouse stock. Only products you add from now on use the new method.</InlineNotice>
          ) : null}
          {choice.method === 'fbb' && changed ? (
            <View style={styles.gap}>
              <Text style={type.small}>{describeFbbRates(info.data?.fbbCharges)}</Text>
              <InlineNotice tone="info">Choosing FBB sends an application to Bulkimart. After approval, buy an FBB Service Subscription before adding FBB products. Products go on sale only after the warehouse receives and verifies your stock.</InlineNotice>
              <SwitchRow label="I accept the Fulfilled by Bulkimart charges" hint="Approval and an active subscription are required before FBB operations start." value={choice.fbbChargesAccepted}
                onValueChange={(v) => setChoice({ method: 'fbb', fbbChargesAccepted: v })} />
            </View>
          ) : null}
          {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
          <View style={styles.row}>
            <AppButton title="Cancel" variant="outline" small onPress={() => setEditing(false)} disabled={saving} style={styles.flex} />
            <AppButton title="Save default" small onPress={save} loading={saving} disabled={!canSave} style={styles.flex} />
          </View>
        </View>
      ) : (
        <View style={styles.gap}>
          <Text style={type.small}>{view.registered ? 'New products use it automatically.' : 'Your store had no registered default, so new products use Easy Ship.'} Changing it affects new products only. To change products you already listed, use "Change delivery method" in Products.</Text>
          {!compact && view.changeable ? <AppButton title="Change default delivery method" variant="outline" small onPress={open} style={styles.gap} /> : null}
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  gap: { marginTop: spacing.xs },
  row: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  flex: { flex: 1 },
});
