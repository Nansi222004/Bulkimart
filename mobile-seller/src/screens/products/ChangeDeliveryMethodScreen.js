import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import SwitchRow from '../../components/SwitchRow';
import { InlineNotice } from '../../components/StateViews';
import { bulkChangeDeliveryMethod, changeDeliveryMethod } from '../../services/product.api';
import { describeFbbRates, getFbbChargePreview } from '../../services/fbb.api';
import { DELIVERY_HINTS, DELIVERY_LABELS, DELIVERY_METHODS, currentDeliveryMethod, describeSkipped } from '../../utils/deliveryMethod';
import { colors, radius, spacing, type } from '../../theme';
import { showAlert } from '../../components/AppDialog';

/**
 * Change Delivery Method for one or several products — port of the web ChangeDeliveryMethodDialog.
 * Choose the new method → confirm → see what changed and what was skipped (with reasons). The server applies the
 * existing rules per product (FBB is one-way and needs approval, accepted charges and no open orders; Self Delivery
 * needs a delivery area). The seller's registered default delivery method never changes.
 */
export default function ChangeDeliveryMethodScreen({ route, navigation }) {
  const products = useMemo(() => route.params?.products || [], [route.params]);
  const single = products.length === 1;
  const [target, setTarget] = useState('');
  const [preview, setPreview] = useState(null);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    let live = true;
    if (target === 'fbb' && !preview) getFbbChargePreview().then((data) => { if (live) setPreview(data); }).catch((e) => showAlert('Fulfilled by Bulkimart', e.message || 'Could not load the FBB charges'));
    return () => { live = false; };
  }, [target, preview]);

  const counts = products.reduce((acc, p) => { const m = currentDeliveryMethod(p); acc[m] = (acc[m] || 0) + 1; return acc; }, {});
  const fbbBlocked = target === 'fbb' && preview?.readiness && !preview.readiness.ready;
  const alreadyAll = target && products.every((p) => currentDeliveryMethod(p) === target);
  const canApply = target && !alreadyAll && !fbbBlocked && (target !== 'fbb' || (accepted && preview));

  const apply = async () => {
    setBusy(true);
    const body = { deliveryMethod: target, ...(target === 'fbb' ? { confirm: true, acceptedChargeVersion: preview?.current?.version ?? null } : {}) };
    try {
      if (single) {
        const res = await changeDeliveryMethod(products[0]._id, body);
        setResult({ requested: 1, updated: res?.data?.changed ? [products[0]] : [], skipped: res?.data?.changed ? [] : [{ name: products[0].name, reason: res?.message || 'No change' }] });
      } else {
        const res = await bulkChangeDeliveryMethod(products.map((p) => String(p._id)), body);
        setResult(res?.data || { requested: products.length, updated: [], skipped: [] });
      }
    } catch (e) {
      showAlert('Not changed', e.message || 'The delivery method was not changed. Try again.');
    } finally { setBusy(false); }
  };

  const confirm = () => showAlert(
    'Change delivery method?',
    `Change ${single ? `"${products[0].name}"` : `${products.length} products`} to ${DELIVERY_LABELS[target]}?${target === 'fbb' ? '\n\nMoving to Fulfilled by Bulkimart cannot be undone.' : ''}${single ? '' : '\n\nProducts that cannot change are skipped and listed afterwards.'}`,
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Confirm', style: target === 'fbb' ? 'destructive' : 'default', onPress: apply }],
  );

  if (result) {
    return (
      <Screen>
        <Card title="Delivery method changed">
          <Text style={type.body}>{result.updated.length} of {result.requested} product{result.requested === 1 ? '' : 's'} changed to {DELIVERY_LABELS[target]}.</Text>
          {result.skipped?.length ? (
            <>
              <Text style={type.label}>{result.skipped.length} skipped</Text>
              <Text style={type.small}>{describeSkipped(result.skipped)}</Text>
            </>
          ) : null}
          <Text style={type.small}>Orders already placed keep their original delivery method.</Text>
        </Card>
        <AppButton title="Done" onPress={() => navigation.goBack()} />
      </Screen>
    );
  }

  return (
    <Screen>
      <Card title={single ? products[0].name : `${products.length} selected products`}>
        <Text style={type.small}>Current: {Object.entries(counts).map(([m, n]) => (single ? DELIVERY_LABELS[m] : `${n} ${DELIVERY_LABELS[m]}`)).join(' · ')}</Text>
        {DELIVERY_METHODS.map((value) => {
          const isCurrent = single && currentDeliveryMethod(products[0]) === value;
          const active = target === value;
          return (
            <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: active, disabled: isCurrent || busy }} disabled={isCurrent || busy}
              onPress={() => { setTarget(value); setAccepted(false); }} style={[styles.choice, active && styles.choiceOn, isCurrent && styles.choiceOff]}>
              <Text style={[type.label, active && styles.on]}>{DELIVERY_LABELS[value]}{isCurrent ? ' (current)' : ''}</Text>
              <Text style={type.small}>{DELIVERY_HINTS[value]}</Text>
            </Pressable>
          );
        })}
        {target === 'self_delivery' ? <Text style={type.small}>Self Delivery needs your delivery area (Profile → Self Delivery area). Customers can pay online only.</Text> : null}
        {target === 'fbb' ? (fbbBlocked ? (
          <InlineNotice tone="error">{(preview.readiness.blockers || []).some((b) => /not enabled for this store/i.test(b))
            ? 'Fulfilled by Bulkimart is not approved for your store yet. Ask Bulkimart to enable FBB first.'
            : `Fulfilled by Bulkimart is not ready yet: ${(preview.readiness.blockers || []).join('; ')}`}</InlineNotice>
        ) : (
          <View style={styles.fbbBox}>
            <Text style={type.label}>Fulfilled by Bulkimart — charges</Text>
            <Text style={type.small}>{preview ? describeFbbRates(preview) : 'Loading charges…'}</Text>
            <InlineNotice tone="warning">This change is permanent: these products can never go back to Easy Ship or Self Delivery. Their stock becomes 0 and is set only by what the Bulkimart warehouse receives and verifies. A product with open orders you are delivering is skipped.</InlineNotice>
            <SwitchRow label="I accept these charges" hint="The change cannot be undone." value={accepted} onValueChange={setAccepted} disabled={!preview || busy} />
          </View>
        )) : null}
        {alreadyAll ? <Text style={type.small}>{single ? 'This product already uses' : 'All selected products already use'} {DELIVERY_LABELS[target]}.</Text> : null}
        <Text style={type.small}>Orders already placed keep their original delivery method. Your registered default delivery method does not change.</Text>
      </Card>
      <AppButton title="Continue" onPress={confirm} disabled={!canApply} loading={busy} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  choice: { borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: 2 },
  choiceOn: { borderColor: colors.primaryDark, backgroundColor: colors.aquaLight },
  choiceOff: { opacity: 0.55 },
  on: { color: colors.primaryDark },
  fbbBox: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm },
});
