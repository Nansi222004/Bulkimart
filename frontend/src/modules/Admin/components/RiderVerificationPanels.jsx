import React, { useState } from 'react';
import { adminPatch } from '../../../utils/adminApi';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import DateInput from '../../../components/DateInput';
import { formatDate } from '../../../utils/dateFormat';

/**
 * Rider checks an admin does on the rider page (DeliveryTab):
 *  - QA #45: a rider's new bank account, approved or rejected after checking the passbook;
 *  - QA #43: the licence expiry, corrected after checking the licence document (never to a past date);
 *  - QA #45: the profile details the rider keeps up to date (photo, emergency contact, language).
 * Every decision is kept on the rider (bankChangeHistory, licenceExpiryChanges) and in the admin audit log.
 */
const box = { border: '1px solid #e2e8f0', borderRadius: 10, padding: 14, background: '#fff' };
const label = { fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.3 };
const row = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 };
const input = { padding: '8px 10px', border: '1px solid #cbd5e1', borderRadius: 8, fontSize: 13 };
const btn = (tone) => ({ padding: '8px 14px', borderRadius: 8, border: 'none', fontWeight: 700, fontSize: 13, cursor: 'pointer',
  background: tone === 'danger' ? '#fee2e2' : '#0f766e', color: tone === 'danger' ? '#b91c1c' : '#fff' });
const day = (d) => formatDate(d);
const LANGUAGES = { en: 'English', hi: 'Hindi', bn: 'Bengali', mr: 'Marathi', gu: 'Gujarati', pa: 'Punjabi', ta: 'Tamil', te: 'Telugu', kn: 'Kannada', ml: 'Malayalam', or: 'Odia' };

export function RiderBankChangePanel({ rider, onChanged }) {
  const ui = useFeedback();
  const [busy, setBusy] = useState(false);
  const pending = rider?.pendingBank;
  const history = rider?.bankChangeHistory || [];
  if (!pending && !history.length) return null;

  const decide = async (decision) => {
    let reason;
    if (decision === 'reject') {
      reason = await ui.collect('Why is this bank account not approved? The rider will see this.', { title: 'Reject new bank details?', confirmLabel: 'Reject', destructive: true, required: true });
      if (!reason) return;
    } else {
      const okay = await ui.ask({ title: 'Approve the new bank account?', message: `Payouts will go to the account ending ${String(pending.accountNo || '').slice(-4)}. Approve only after checking the passbook matches the name on the rider's account.`, confirmLabel: 'Approve' });
      if (!okay) return;
    }
    setBusy(true);
    try {
      const { message } = await adminPatch(`/delivery-partners/${rider._id}/bank-change`, { decision, reason });
      ui.notify(message || 'Saved');
      await onChanged?.();
    } catch (e) { ui.notify(e.message, { type: 'error' }); } finally { setBusy(false); }
  };

  return (
    <div style={{ ...box, marginBottom: 12, borderColor: pending ? '#fcd34d' : '#e2e8f0', background: pending ? '#fffbeb' : '#fff' }}>
      {pending ? <>
        <div style={{ fontWeight: 800, color: '#92400e' }}>New bank details waiting for your check</div>
        <div style={{ fontSize: 13, marginTop: 6, lineHeight: 1.6 }}>
          {pending.holderName} · {pending.bankName} · A/c {pending.accountNo} · IFSC {pending.ifsc}{pending.upiId ? ` · UPI ${pending.upiId}` : ''}<br />
          Sent {day(pending.requestedAt)}. Payouts keep going to the current account until you approve.
          {pending.passbookUrl ? <> <a href={pending.passbookUrl} target="_blank" rel="noreferrer">Open the passbook / cheque</a></> : null}
        </div>
        <div style={row}>
          <button type="button" disabled={busy} style={btn()} onClick={() => decide('approve')}>Approve new account</button>
          <button type="button" disabled={busy} style={btn('danger')} onClick={() => decide('reject')}>Reject</button>
        </div>
      </> : null}
      {history.length ? <details style={{ marginTop: pending ? 12 : 0 }}>
        <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 700 }}>Bank change history ({history.length})</summary>
        {[...history].reverse().map((h, i) => (
          <div key={i} style={{ fontSize: 12, color: '#475569', marginTop: 6 }}>
            {day(h.reviewedAt)} · <b>{h.status}</b> · account ending {h.accountLast4} ({h.bankName}){h.previousAccountLast4 ? `, before: ${h.previousAccountLast4}` : ''}
            {h.reviewedByName ? ` · by ${h.reviewedByName}` : ''}{h.reason ? ` · “${h.reason}”` : ''}
          </div>
        ))}
      </details> : null}
    </div>
  );
}

export function RiderLicenceExpiryPanel({ rider, onChanged }) {
  const ui = useFeedback();
  const [date, setDate] = useState('');
  const [note, setNote] = useState('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const changes = rider?.licenceExpiryChanges || [];
  if (!rider?.vehicle?.licenceNo) return null;
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const docUrl = (rider.documents || []).find((d) => d.category === 'Licence')?.url;

  const save = async () => {
    if (!checked) { ui.notify('Tick that you checked the date on the licence document', { type: 'error' }); return; }
    setBusy(true);
    try {
      const { message } = await adminPatch(`/delivery-partners/${rider._id}/licence-expiry`, { expiryDate: date, documentChecked: true, note: note.trim() });
      ui.notify(message || 'Licence expiry updated');
      setDate(''); setNote(''); setChecked(false);
      await onChanged?.();
    } catch (e) { ui.notify(e.message, { type: 'error' }); } finally { setBusy(false); }
  };

  return (
    <div style={{ ...box, gridColumn: '1 / -1' }}>
      <span style={label}>Correct the licence expiry date</span>
      <div style={{ fontSize: 12, color: '#475569', marginTop: 4 }}>
        Only after reading the date on the licence document{docUrl ? <> (<a href={docUrl} target="_blank" rel="noreferrer">open it</a>)</> : null}. An expired licence cannot be entered; the rider must renew it.
        The vehicle and licence numbers are not changed here.
      </div>
      <div style={row}>
        <span style={{ flex: '0 0 170px' }}><DateInput aria-label="Licence valid until" min={tomorrow} value={date} onChange={(e) => setDate(e.target.value)} style={{ ...input, width: '100%', boxSizing: 'border-box' }} /></span>
        <input aria-label="What you checked" placeholder="What you checked, e.g. licence photo, back side" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} style={{ ...input, flex: '1 1 260px' }} />
      </div>
      <label style={{ ...row, fontSize: 13 }}>
        <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> I checked this expiry date on the licence document
      </label>
      <div style={row}><button type="button" disabled={busy || !date || note.trim().length < 5} style={btn()} onClick={save}>Save expiry date</button></div>
      {changes.length ? <details style={{ marginTop: 10 }}>
        <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 700 }}>Expiry changes ({changes.length})</summary>
        {[...changes].reverse().map((c, i) => (
          <div key={i} style={{ fontSize: 12, color: '#475569', marginTop: 6 }}>
            {day(c.at)} · {day(c.from)} → <b>{day(c.to)}</b>{c.byName ? ` · by ${c.byName}` : ''} · “{c.note}”
          </div>
        ))}
      </details> : null}
    </div>
  );
}

export function RiderProfileTiles({ rider, tileStyle, labelStyle, valueStyle }) {
  const p = rider?.profile;
  if (!p) return null;
  return <>
    <div style={tileStyle}>
      <span style={labelStyle}>Emergency contact</span>
      <span style={valueStyle}>{p.emergencyContact ? `${p.emergencyContact.name}${p.emergencyContact.relation ? ` (${p.emergencyContact.relation})` : ''} · ${p.emergencyContact.phone}` : 'Not added'}</span>
    </div>
    <div style={tileStyle}>
      <span style={labelStyle}>Preferred language</span>
      <span style={valueStyle}>{LANGUAGES[p.preferredLanguage] || 'Not chosen'}</span>
    </div>
    {p.photoUrl ? <div style={tileStyle}>
      <span style={labelStyle}>Profile photo</span>
      <img src={p.photoUrl} alt="Rider" style={{ width: 64, height: 64, borderRadius: 32, objectFit: 'cover', marginTop: 4 }} />
    </div> : null}
  </>;
}
