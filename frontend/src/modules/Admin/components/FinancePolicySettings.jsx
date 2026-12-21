import React, { useEffect, useRef, useState } from 'react';
import { authGet, authPut } from '../../../utils/adminApi';
import FinanceReview from './FinanceReview';
import { hint, WEEKDAYS } from './financeText';
import DateInput from '../../../components/DateInput';
import { formatDateTime } from '../../../utils/dateFormat';

const empty = { tcsRatePercent: '', tdsRatePercent: '', sellerMinPayout: '', riderMinPayout: '', riderParcelDebtLimit: '', payoutSchedule: 'on_request', payoutWeekday: 1, requireIndependentPayoutReviewer: true, bankVerificationMethod: '', note: '' };
const emptyCa = { caName: '', caMembershipNumber: '', reference: '', confirmedOn: '' };
// The saved rates (not the applied ones, which are 0 until a CA confirms them: QA #31).
const fromPolicy = policy => ({ ...Object.fromEntries(Object.keys(empty).map(key => [key, key === 'note' ? '' : policy[key] ?? empty[key]])),
  tcsRatePercent: policy.savedTcsRatePercent ?? policy.tcsRatePercent ?? '', tdsRatePercent: policy.savedTdsRatePercent ?? policy.tdsRatePercent ?? '',
  withholdingConfirmation: { ...emptyCa, ...(policy.withholdingConfirmation || {}), confirmedOn: policy.withholdingConfirmation?.confirmedOn ? String(policy.withholdingConfirmation.confirmedOn).slice(0, 10) : '' } });
const WITHHOLDING_STATUS = {
  off: 'TCS and TDS are off: nothing is deducted from seller sales.',
  active: 'TCS/TDS are being deducted at the rates below, as confirmed by your Chartered Accountant.',
  awaiting_ca_confirmation: 'Rates are saved but NOT deducted: they need your Chartered Accountant’s confirmation below.',
};

export default function FinancePolicySettings() {
  const [policy, setPolicy] = useState(null), [draft, setDraft] = useState(empty), [review, setReview] = useState(false);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const load = async () => { setLoading(true); setError(''); try { const { data } = await authGet('/api/admin/finance/policy'); setPolicy(data.policy); setDraft(fromPolicy(data.policy)); } catch (e) { setError(e.message); } finally { setLoading(false); } };
  useEffect(() => { load(); }, []);
  // The error sits at the top of a long form: bring it into view when it appears (QA #31).
  const errorRef = useRef(null);
  useEffect(() => { if (error) errorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' }); }, [error]);
  const edit = (key, value) => setDraft(old => ({ ...old, [key]: value }));
  const editCa = (key, value) => setDraft(old => ({ ...old, withholdingConfirmation: { ...(old.withholdingConfirmation || emptyCa), [key]: value } }));
  const withholding = Number(draft.tcsRatePercent) > 0 || Number(draft.tdsRatePercent) > 0;
  const ca = draft.withholdingConfirmation || emptyCa;
  const submit = async event => {
    event.preventDefault(); setError(''); setMessage('');
    for (const [key, name] of [['tcsRatePercent', 'TCS rate'], ['tdsRatePercent', 'TDS rate']]) if (draft[key] === '' || Number(draft[key]) < 0 || Number(draft[key]) > 5) return setError(`${name} must be between 0 and 5.`);
    for (const [key, name] of [['sellerMinPayout', 'Seller minimum payout'], ['riderMinPayout', 'Rider minimum payout']]) if (draft[key] === '' || Number(draft[key]) < 0) return setError(`${name} must be zero or more.`);
    if (draft.riderParcelDebtLimit !== '' && Number(draft.riderParcelDebtLimit) < 0) return setError('Rider COD parcel debt limit must be zero or more.');
    if (withholding && (ca.caName.trim().length < 3 || !/^[0-9]{6}$/.test(ca.caMembershipNumber.trim()) || ca.reference.trim().length < 3 || !ca.confirmedOn)) {
      return setError('TCS/TDS can be switched on only after your Chartered Accountant confirms the rates. Fill in the CA’s name, 6-digit ICAI membership number, confirmation reference and date.');
    }
    const note = draft.note?.trim()?.length >= 5 ? draft.note.trim() : (draft.note?.trim()?.length === 0 ? 'Payout and tax policy update' : draft.note.trim());
    if (note.length < 5) return setError('Write a change reason of at least 5 characters.');
    if (!review) { setReview(true); return; }
    setBusy(true);
    try {
      const { data } = await authPut('/api/admin/finance/policy', { ...draft, note, tcsRatePercent: Number(draft.tcsRatePercent), tdsRatePercent: Number(draft.tdsRatePercent), sellerMinPayout: Number(draft.sellerMinPayout), riderMinPayout: Number(draft.riderMinPayout), // Left empty: the saved limit is kept.
        riderParcelDebtLimit: draft.riderParcelDebtLimit === '' ? undefined : Number(draft.riderParcelDebtLimit), payoutWeekday: Number(draft.payoutWeekday), revision: policy?.revision || 0,
        withholdingConfirmation: withholding ? ca : undefined });
      setPolicy(data.policy); setDraft(fromPolicy(data.policy)); setReview(false); setMessage('Saved. New orders use these rates; existing orders keep theirs.');
    } catch (e) { setError(e.message); setReview(false); } finally { setBusy(false); }
  };
  if (loading) return <p role="status">Loading payout and tax policy…</p>;
  return <section className="finance-workflow"><h2>Payouts & tax</h2>
    <p>How and when sellers and riders get paid, and the tax Bulkimart withholds from seller sales.</p>
    {error && <p role="alert" ref={errorRef}>{error}</p>}{message && <p role="status">{message}</p>}
    {policy && !policy.configured && <p className="finance-notice">Not saved yet. Until you save, no TCS/TDS is withheld, sellers have no minimum payout and riders need ₹{policy.riderMinPayout}.</p>}
    {review ? <FinanceReview title="Review payout and tax policy" values={{ 'TCS rate': `${draft.tcsRatePercent}%`, 'TDS rate': `${draft.tdsRatePercent}%`, 'Seller minimum payout': `₹${draft.sellerMinPayout}`, 'Rider minimum payout': `₹${draft.riderMinPayout}`, 'Most a rider can owe from COD parcels': `₹${draft.riderParcelDebtLimit}`,
      Schedule: draft.payoutSchedule === 'weekly' ? `Weekly, every ${WEEKDAYS[draft.payoutWeekday]}` : 'When the seller or rider requests', 'Second admin confirms payouts': draft.requireIndependentPayoutReviewer ? 'Yes' : 'No', 'Bank account check': draft.bankVerificationMethod || 'Not set', ...(withholding ? { 'Confirmed by CA': `${ca.caName} (ICAI ${ca.caMembershipNumber}), ref. ${ca.reference}, ${ca.confirmedOn}` } : {}), Reason: draft.note }}
      busy={busy} onConfirm={() => submit({ preventDefault() {} })} onCancel={() => setReview(false)} /> : <form onSubmit={submit} className="finance-panel">
      <h3>Payout schedule</h3>
      <div className="finance-grid">
        <label>Payout schedule<select value={draft.payoutSchedule} onChange={e => edit('payoutSchedule', e.target.value)}><option value="on_request">When requested</option><option value="weekly">Weekly (automatic)</option></select>{hint('“When requested”: sellers and riders tap Request payout. “Weekly”: Bulkimart creates a request for each full available balance on the chosen day, and manual requests are turned off.')}</label>
        {draft.payoutSchedule === 'weekly' && <label>Payout day<select value={draft.payoutWeekday} onChange={e => edit('payoutWeekday', e.target.value)}>{WEEKDAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}</select>{hint('Day (India time) on which weekly payout requests are created.')}</label>}
        <label>Seller minimum payout (₹)<input type="number" min="0" step="0.01" value={draft.sellerMinPayout} onChange={e => edit('sellerMinPayout', e.target.value)} />{hint('Smallest amount a seller can withdraw. Smaller balances wait until they reach it.', '500')}</label>
        <label>Rider minimum payout (₹)<input type="number" min="0" step="0.01" value={draft.riderMinPayout} onChange={e => edit('riderMinPayout', e.target.value)} />{hint('Smallest amount a rider can withdraw.', '100')}</label>
        <label>Most a rider can owe from COD parcels (₹)<input type="number" min="0" step="0.01" value={draft.riderParcelDebtLimit} onChange={e => edit('riderParcelDebtLimit', e.target.value)} />{hint('A rider keeps their earning from COD parcel cash and owes Bulkimart the rest. Once they would owe more than this, they get no new cash parcels (online parcels and shop orders still come) until their earnings or a payment bring it down.', '500')}</label>
      </div>
      <h3>Tax withheld from seller sales</h3>
      <p className="finance-muted">Marketplace tax withholding (TCS & TDS). Nothing is deducted until your Chartered Accountant confirms the rates; enter their confirmation below.</p>
      {policy?.withholdingStatus && <p className="finance-notice" role="status">{WITHHOLDING_STATUS[policy.withholdingStatus]}</p>}
      <div className="finance-grid">
        <label>TCS rate (%)<input type="number" min="0" max="5" step="0.01" value={draft.tcsRatePercent} onChange={e => edit('tcsRatePercent', e.target.value)} />{hint('GST Tax Collected at Source (section 52) that Bulkimart, as the marketplace, deposits for the seller. Make sure each product has its GST rate set; a product with 0% is treated as exempt. Use 0 to switch off.', '0.5 → ₹0.42 on a ₹100 item with 18% GST')}</label>
        <label>TDS rate (%)<input type="number" min="0" max="5" step="0.01" value={draft.tdsRatePercent} onChange={e => edit('tdsRatePercent', e.target.value)} />{hint('Income-tax TDS under section 194-O. Use 0 to switch off.', '0.1 → ₹0.10 on a ₹100 item')}</label>
      </div>
      {withholding && <div className="finance-grid">
        <label>Chartered Accountant’s name<input value={ca.caName} maxLength={100} onChange={e => editCa('caName', e.target.value)} />{hint('The CA who confirmed these rates for Bulkimart.')}</label>
        <label>ICAI membership number<input value={ca.caMembershipNumber} inputMode="numeric" maxLength={6} onChange={e => editCa('caMembershipNumber', e.target.value.replace(/[^0-9]/g, ''))} />{hint('6 digits.')}</label>
        <label>Confirmation reference<input value={ca.reference} maxLength={200} onChange={e => editCa('reference', e.target.value)} />{hint('Letter or email reference, so it can be found later.', 'CA letter BKM/TAX/2026/014')}</label>
        <label>Confirmed on<DateInput aria-label="Confirmed on" value={ca.confirmedOn} max={new Date().toISOString().slice(0, 10)} onChange={e => editCa('confirmedOn', e.target.value)} /></label>
      </div>}
      <h3>Payout safety</h3>
      <label>How you check a bank account belongs to the seller<input value={draft.bankVerificationMethod} maxLength={500} onChange={e => edit('bankVerificationMethod', e.target.value)} />{hint('Required before any seller payout can be marked paid. Changing it asks admins to re-check pending payouts.', 'Penny-drop test – account holder name must match the GST certificate')}</label>
      <label className="finance-check"><input type="checkbox" checked={draft.requireIndependentPayoutReviewer} onChange={e => edit('requireIndependentPayoutReviewer', e.target.checked)} />A second admin must confirm each seller payout</label>
      {hint('Recommended. The admin who checked the bank account cannot also mark the transfer as paid. Turn off only if one person runs finance.')}
      <label>Change reason<input minLength={5} maxLength={500} value={draft.note} onChange={e => edit('note', e.target.value)} placeholder="Optional note for change history" />{hint('Reason shown in change history.', 'Standard policy update')}</label>
      <button disabled={busy} type="submit">Review changes</button>
    </form>}
    {policy?.history?.length > 0 && <section className="finance-panel"><h3>Change history</h3>{[...policy.history].reverse().map(row => <details key={row.revision}><summary>Version {row.revision} · {row.changedAt ? formatDateTime(row.changedAt) : ''} · {row.note}</summary>
      <p>TCS {row.values?.tcsRatePercent}% · TDS {row.values?.tdsRatePercent}% · Seller minimum ₹{row.values?.sellerMinPayout} · Rider minimum ₹{row.values?.riderMinPayout}{row.values?.riderParcelDebtLimit != null ? ` · COD parcel debt limit ₹${row.values.riderParcelDebtLimit}` : ''} · {row.values?.payoutSchedule === 'weekly' ? `Weekly (${WEEKDAYS[row.values.payoutWeekday]})` : 'On request'}</p></details>)}</section>}
  </section>;
}
