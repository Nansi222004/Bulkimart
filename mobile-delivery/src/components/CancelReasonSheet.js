import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from './AppText';
import AppButton from './AppButton';
import AppInput from './AppInput';
import * as deliveryApi from '../services/delivery.api';
import { colors, radius, spacing, type } from '../theme';

const rupees = (paise) => `₹${Math.round(Number(paise || 0) / 100)}`;

/**
 * Cancelling a shop delivery (rules of 2026-12-15): a reason is required. The first few cancellations of the
 * day (India time) are free, then each one costs a fixed amount taken from later earnings. Accident, vehicle
 * breakdown and emergency go to our team for review and are not counted unless the team decides they should be.
 * The standing and the reasons come from GET /api/delivery/cancel-standing; the server decides the actual charge.
 *
 * onConfirm({ reasonCode, reason }) must resolve true when the cancellation went through.
 */
export default function CancelReasonSheet({ visible, onClose, onConfirm }) {
  const [standing, setStanding] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [code, setCode] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!visible) return undefined;
    let alive = true;
    setCode(''); setText(''); setError(''); setLoadError(''); setStanding(null);
    deliveryApi.getCancelStanding()
      .then((s) => { if (alive) setStanding(s); })
      .catch((e) => { if (alive) setLoadError(e.message || 'Could not load your cancellations for today.'); });
    return () => { alive = false; };
  }, [visible]);

  const reasons = standing?.reasons || [];
  const picked = reasons.find((r) => r.code === code);
  const needsText = code === 'other';

  const charge = (() => {
    if (!standing || !picked) return null;
    if (picked.review) return { tone: 'info', text: 'Our team will check this reason. It is not counted while it is being checked. If it is not accepted, it counts as a cancellation.' };
    if (standing.nextCharged) return { tone: 'error', text: `You have already cancelled ${standing.cancelledToday} today. This cancellation costs ${rupees(standing.nextChargePaise)}, taken from your next earnings.` };
    const left = standing.freeLeftToday - 1;
    return { tone: 'info', text: `Free: ${standing.freePerDay} cancellations a day. ${left > 0 ? `${left} more free today after this.` : standing.chargesEnabled ? `After this, each cancellation today costs ${rupees(standing.chargePaise)}.` : ''}` };
  })();

  const submit = async () => {
    if (!code) { setError('Choose why you are cancelling.'); return; }
    if (needsText && text.trim().length < 5) { setError('Write the reason (at least 5 characters).'); return; }
    setBusy(true); setError('');
    try {
      const done = await onConfirm({ reasonCode: code, reason: text.trim() || picked?.label });
      if (done) onClose();
    } finally { setBusy(false); }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={busy ? undefined : onClose} statusBarTranslucent>
      <View style={styles.backdrop}>
        <ScrollView style={styles.sheet} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={type.heading}>Why are you cancelling?</Text>
          <Text style={type.small}>Only possible before pickup. The order goes to another rider.</Text>
          {standing ? (
            <View style={styles.standing}>
              <Text style={type.label}>Today: {standing.cancelledToday} cancelled · {standing.freeLeftToday} free left</Text>
              {standing.outstandingPaise > 0 ? <Text style={type.small}>Charges still to be taken from earnings: {rupees(standing.outstandingPaise)}</Text> : null}
            </View>
          ) : loadError ? <Text style={styles.error}>{loadError}</Text> : <ActivityIndicator color={colors.primaryDark} />}
          <View style={styles.list} accessibilityRole="radiogroup">
            {reasons.map((r) => (
              <Pressable key={r.code} onPress={() => { setCode(r.code); setError(''); }} accessibilityRole="radio" accessibilityState={{ checked: code === r.code }}
                style={[styles.reason, code === r.code && styles.reasonOn]} disabled={busy}>
                <View style={[styles.dot, code === r.code && styles.dotOn]} />
                <Text style={[type.body, styles.flex]}>{r.label}</Text>
              </Pressable>
            ))}
          </View>
          {needsText ? <AppInput label="Reason" value={text} onChangeText={(t) => setText(t.slice(0, 300))} multiline editable={!busy} /> : null}
          {charge ? <Text style={[type.small, charge.tone === 'error' ? styles.error : styles.info]}>{charge.text}</Text> : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <View style={styles.row}>
            <AppButton title="Back" variant="ghost" style={styles.flex} disabled={busy} onPress={onClose} />
            <AppButton title={charge?.tone === 'error' ? `Cancel & pay ${rupees(standing?.nextChargePaise)}` : 'Cancel delivery'} variant="danger" style={styles.flex2}
              loading={busy} disabled={!standing || !code} onPress={submit} />
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  flex2: { flex: 2 },
  row: { flexDirection: 'row', gap: spacing.sm },
  standing: { padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.aquaLight || '#e6f6f8', gap: 2 },
  list: { gap: spacing.xs },
  reason: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  reasonOn: { borderColor: colors.primaryDark, backgroundColor: colors.aquaLight || '#e6f6f8' },
  dot: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: colors.border },
  dotOn: { borderColor: colors.primaryDark, backgroundColor: colors.primaryDark },
  error: { color: colors.error },
  info: { color: colors.text },
  backdrop: { flex: 1, backgroundColor: 'rgba(11,20,36,0.55)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '90%', backgroundColor: colors.white, borderTopLeftRadius: 18, borderTopRightRadius: 18 },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.md },
});
