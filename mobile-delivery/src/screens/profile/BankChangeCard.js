import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import AppButton from '../../components/AppButton';
import AppInput from '../../components/AppInput';
import DocumentPhotoField from '../../components/DocumentPhotoField';
import { InlineNotice } from '../../components/StateViews';
import * as deliveryApi from '../../services/delivery.api';
import { formatDate, maskAccount } from '../../utils/format';
import { showAlert } from '../../components/AppDialog';
import { spacing, type } from '../../theme';

/**
 * QA #45: an approved rider asks to change their payout bank account (POST /api/delivery/bank-change). An admin
 * checks the passbook photo and approves it; until then payouts keep going to the current account.
 */
const blank = { accountNo: '', confirmAccountNo: '', ifsc: '', holderName: '', bankName: '', upiId: '', passbook: null };

export default function BankChangeCard({ profile: p, onSaved, toast }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [f, setF] = useState(blank);
  if (p?.status !== 'approved') return null;
  const pending = p.bankChangeRequest?.requestedAt ? p.bankChangeRequest : null;
  const lastDecision = [...(p.bankChangeHistory || [])].reverse().find((h) => h.status !== 'withdrawn');
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }));

  const submit = async () => {
    const accountNo = f.accountNo.replace(/\s/g, ''), ifsc = f.ifsc.trim().toUpperCase();
    const problem = !/^\d{6,18}$/.test(accountNo) ? 'Account number must be 6 to 18 digits.'
      : accountNo !== f.confirmAccountNo.replace(/\s/g, '') ? 'The two account numbers do not match.'
        : !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc) ? 'Enter the 11-character IFSC code (e.g. SBIN0001234).'
          : f.holderName.trim().length < 2 ? 'Enter the account holder’s name as in the bank.'
            : f.bankName.trim().length < 2 ? 'Enter the bank name.'
              : f.upiId && !/^[A-Za-z0-9._-]{2,256}@[A-Za-z]{2,64}$/.test(f.upiId.trim()) ? 'Enter a valid UPI ID, or leave it empty.'
                : !f.passbook ? 'Add a photo of the passbook first page or a cancelled cheque.' : '';
    if (problem) { setError(problem); return; }
    setBusy(true); setError('');
    try {
      const body = await deliveryApi.requestBankChange({ accountNo, ifsc, holderName: f.holderName.trim(), bankName: f.bankName.trim(), upiId: f.upiId.trim(), passbook: f.passbook });
      await onSaved?.();
      setOpen(false); setF(blank);
      toast?.show(body?.message || 'Sent to Bulkimart for checking.', 'success');
    } catch (e) { setError(e.message || 'Your request could not be sent.'); }
    finally { setBusy(false); }
  };

  const withdraw = () => showAlert('Withdraw the bank change?', 'Payouts keep going to your current account.', [
    { text: 'Keep it', style: 'cancel' },
    { text: 'Withdraw', style: 'destructive', onPress: async () => {
      setBusy(true);
      try { await deliveryApi.withdrawBankChange(); await onSaved?.(); toast?.show('Bank change withdrawn.'); }
      catch (e) { toast?.show(e.message || 'Could not withdraw it.', 'error'); }
      finally { setBusy(false); }
    } },
  ]);

  if (pending) {
    return (
      <View style={styles.wrap}>
        <InlineNotice tone="warning">
          New account {maskAccount(pending.accountNo)} ({pending.bankName}) sent on {formatDate(pending.requestedAt)} is waiting for Bulkimart’s check.
          Payouts go to your current account until it is approved.
        </InlineNotice>
        <AppButton small variant="outline" title="Withdraw this change" loading={busy} onPress={withdraw} />
      </View>
    );
  }

  if (!open) {
    return (
      <View style={styles.wrap}>
        {lastDecision?.status === 'rejected' ? <InlineNotice tone="error">Your last bank change (account ending {lastDecision.accountLast4}) was not approved{lastDecision.reason ? `: ${lastDecision.reason}` : '.'}</InlineNotice> : null}
        <AppButton small variant="outline" title="Change bank account" onPress={() => { setF(blank); setError(''); setOpen(true); }} />
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <Text style={type.label}>New bank account</Text>
      <Text style={type.small}>Bulkimart checks the passbook before paying into a new account. The account should be in your own name.</Text>
      <AppInput label="Account number" required value={f.accountNo} keyboardType="number-pad" maxLength={18} secureTextEntry onChangeText={(t) => set('accountNo')(t.replace(/\D/g, ''))} />
      <AppInput label="Re-enter account number" required value={f.confirmAccountNo} keyboardType="number-pad" maxLength={18} onChangeText={(t) => set('confirmAccountNo')(t.replace(/\D/g, ''))} />
      <AppInput label="IFSC" required value={f.ifsc} autoCapitalize="characters" maxLength={11} placeholder="SBIN0001234" onChangeText={(t) => set('ifsc')(t.toUpperCase())} />
      <AppInput label="Account holder name" required value={f.holderName} maxLength={80} onChangeText={set('holderName')} />
      <AppInput label="Bank name" required value={f.bankName} maxLength={80} onChangeText={set('bankName')} />
      <AppInput label="UPI ID (optional)" value={f.upiId} autoCapitalize="none" maxLength={100} placeholder="name@bank" onChangeText={set('upiId')} />
      <DocumentPhotoField label="Passbook first page or cancelled cheque" required value={f.passbook} onChange={set('passbook')} />
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      <View style={styles.row}>
        <AppButton title="Send for checking" style={styles.flex} loading={busy} onPress={submit} />
        <AppButton title="Cancel" variant="outline" style={styles.flex} disabled={busy} onPress={() => setOpen(false)} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.sm, marginTop: spacing.sm },
  row: { flexDirection: 'row', gap: spacing.sm },
  flex: { flex: 1 },
});
