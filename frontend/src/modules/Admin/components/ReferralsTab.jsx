import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { adminGet, adminPost, adminPut, qs } from '../../../utils/adminApi';
import { useAdmin } from '../context/AdminContext';

/**
 * Referral & Earn (backend services/referral.service.js). Three programmes, each with its own settings: customers
 * refer customers (signup + first completed order), sellers refer sellers (store registered + approved), riders refer
 * riders (schemes by vehicle: N deliveries within D days of approval). Every amount, step and limit is set here.
 * Referrals keep the steps they started with. Rewards go into the real wallets; this page approves waiting ones,
 * releases blocked referrals and reverses rewards, each with a reason kept in the history.
 */
const PROGRAMMES = [['customer', 'Customers'], ['seller', 'Sellers'], ['rider', 'Riders']];
const PROGRAMME_HINT = { customer: 'Customers invite customers', seller: 'Sellers invite sellers', rider: 'Riders invite riders' };
const rupees = (paise) => '₹' + ((Number(paise) || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');
const card = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: '14px 16px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' };
const input = { padding: '7px 9px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, minWidth: 0 };
const label = { fontSize: 12, fontWeight: 700, display: 'flex', flexDirection: 'column', gap: 4 };
const btn = (kind) => ({ padding: '7px 12px', borderRadius: 8, fontWeight: 700, fontSize: 12.5, cursor: 'pointer',
  border: kind === 'primary' ? 'none' : kind === 'danger' ? '1px solid #fca5a5' : '1px solid #cbd5e1',
  background: kind === 'primary' ? '#10b981' : '#fff', color: kind === 'primary' ? '#fff' : kind === 'danger' ? '#b91c1c' : '#0f172a' });
const REWARD_STATUS = {
  credited: ['Credited', '#047857'], pending_approval: ['Waiting for approval', '#92400e'], held_limit: ['Over monthly limit', '#92400e'],
  held_paused: ['Held (paused)', '#92400e'], rejected: ['Rejected', '#64748b'], reversed: ['Reversed', '#b91c1c'],
};
const REFERRAL_STATUS = { active: ['Active', '#1d4ed8'], completed: ['Completed', '#047857'], blocked: ['Blocked', '#b91c1c'], cancelled: ['Cancelled', '#64748b'] };
const Badge = ({ map, value }) => { const [t, c] = map[value] || [value, '#0f172a']; return <span style={{ fontWeight: 700, color: c, fontSize: 12.5 }}>{t}</span>; };

/** A button that asks for a reason inline (no browser dialogs). */
function ReasonAction({ text, confirmText, danger, min = 5, onConfirm }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  if (!open) return <button type="button" style={btn(danger ? 'danger' : undefined)} onClick={() => setOpen(true)}>{text}</button>;
  return <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
    <input autoFocus placeholder="Reason (kept in the history)" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} style={{ ...input, width: 220 }} />
    <button type="button" style={btn(danger ? 'danger' : 'primary')} disabled={busy || reason.trim().length < min}
      onClick={async () => { setBusy(true); try { await onConfirm(reason.trim()); setOpen(false); setReason(''); } finally { setBusy(false); } }}>{confirmText}</button>
    <button type="button" style={btn()} onClick={() => setOpen(false)}>Back</button>
  </span>;
}

// ---------------------------------------------------------------------------------------------- settings
const help = { margin: 0, fontSize: 12, color: '#64748b', fontWeight: 400 };
const errText = { fontSize: 12, color: '#b91c1c', fontWeight: 600 };
const howBox = { background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: 10, padding: '10px 12px', fontSize: 12.5, color: '#0c4a6e', lineHeight: 1.5 };
const wholeOk = (v, min, max) => /^\d+$/.test(String(v ?? '').trim()) && Number(v) >= min && Number(v) <= max;
const amountOk = (v) => String(v ?? '').trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
const inr = (v) => '₹' + (Number(v) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const nameKey = (s) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
const plural = (n, word) => `${n} ${word}${Number(n) === 1 ? '' : 's'}`;
const deliveriesText = (n) => `${n} ${Number(n) === 1 ? 'delivery' : 'deliveries'}`;

/**
 * The same checks the server makes on Save (services/referral.service.js updateProgramme), shown while editing.
 * Returns { schemes: [{ name, vehicles, steps: [msg|null] }], page: [msg], uncovered: [vehicle label] }.
 */
export function checkRiderSchemes(form) {
  const labelOf = Object.fromEntries((form.vehicleTypes || []).map((v) => [v.value, v.label]));
  const names = new Map(); const takenBy = new Map();
  const result = { schemes: [], page: [], uncovered: [] };
  form.schemes.forEach((s, i) => {
    const out = { name: null, vehicles: null, steps: [] };
    const title = s.name?.trim() || `Scheme ${i + 1}`;
    if ((s.name || '').trim().length < 2) out.name = 'Enter a name riders will see (at least 2 letters).';
    else if (names.has(nameKey(s.name))) out.name = `Another scheme is already called "${names.get(nameKey(s.name))}". Use a different name.`;
    else names.set(nameKey(s.name), s.name.trim());
    if (!s.vehicleTypes.length) out.vehicles = 'Tick at least one vehicle.';
    if (s.active !== false) for (const v of s.vehicleTypes) {
      if (takenBy.has(v)) out.vehicles = `${labelOf[v] || v} is already in "${takenBy.get(v)}". A vehicle can be in one active scheme only.`;
      else takenBy.set(v, title);
    }
    let lastDeliveries = 0; let lastDays = 0;
    s.milestones.forEach((m, j) => {
      let msg = null;
      if (!wholeOk(m.deliveries, 1, 100000)) msg = 'Enter the total deliveries (a whole number, 1 or more).';
      else if (!wholeOk(m.days, 1, 365)) msg = 'Enter the days (a whole number from 1 to 365).';
      else if (!amountOk(m.reward)) msg = 'Enter what the referrer gets (₹0 or more).';
      else if (j > 0 && Number(m.deliveries) <= lastDeliveries) msg = `Total deliveries must be more than step ${j} (${lastDeliveries}).`;
      else if (j > 0 && Number(m.days) < lastDays) msg = `Days cannot be fewer than step ${j} (${lastDays}).`;
      if (wholeOk(m.deliveries, 1, 100000)) lastDeliveries = Number(m.deliveries);
      if (wholeOk(m.days, 1, 365)) lastDays = Number(m.days);
      out.steps.push(msg);
    });
    if (!s.milestones.length) out.steps.push('Add at least one step.');
    result.schemes.push(out);
  });
  if (form.schemes.length > 10) result.page.push('At most 10 schemes.');
  const paying = form.schemes.some((s) => s.active !== false && s.milestones.some((m) => Number(m.reward) > 0));
  if (form.status !== 'off' && !paying) result.page.push('Add an active scheme with at least one reward above ₹0, or switch the programme Off.');
  result.uncovered = (form.vehicleTypes || []).filter((v) => !takenBy.has(v.value)).map((v) => v.label);
  return result;
}

/** Inline "are you sure" (no browser dialogs). */
function ConfirmButton({ text, question, yes, onYes, disabled, title }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button type="button" style={btn('danger')} disabled={disabled} title={title} onClick={() => setAsking(true)}>{text}</button>;
  return <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12.5 }}>
    {question}
    <button type="button" style={btn('danger')} onClick={() => { setAsking(false); onYes(); }}>{yes}</button>
    <button type="button" style={btn()} onClick={() => setAsking(false)}>No</button>
  </span>;
}

/** How the scheme looks in the rider app's Refer screen (mobile-delivery ReferScreen). */
function RiderPreview({ scheme, labelOf }) {
  const steps = scheme.milestones.filter((m) => wholeOk(m.deliveries, 1, 100000) && wholeOk(m.days, 1, 365) && amountOk(m.reward));
  const upTo = steps.reduce((n, m) => n + (Number(m.reward) || 0), 0);
  return <div style={{ border: '1px dashed #cbd5e1', borderRadius: 10, padding: '10px 12px', background: '#f8fafc', fontSize: 12.5 }}>
    <div style={{ fontSize: 11, fontWeight: 800, color: '#64748b', letterSpacing: 0.4, marginBottom: 6 }}>WHAT RIDERS SEE IN THE APP</div>
    {scheme.active === false ? <div style={{ color: '#92400e' }}>Not shown: this scheme is switched off.</div> : <>
      <div style={{ fontWeight: 800, fontSize: 14 }}>{scheme.name?.trim() || 'Scheme name'}</div>
      <div>Earn up to <strong>{inr(upTo)}</strong> per rider</div>
      <div style={{ color: '#64748b' }}>{scheme.vehicleTypes.map((v) => labelOf[v] || v).join(', ') || 'No vehicles ticked'}</div>
      <div style={{ marginTop: 6, fontWeight: 700 }}>Your friend’s targets</div>
      {steps.length ? steps.map((m, i) => <div key={i}>You earn {inr(m.reward)} when they complete {m.deliveries} deliveries within {plural(m.days, 'day')} of approval</div>)
        : <div style={{ color: '#64748b' }}>Fill in the steps to see them here.</div>}
    </>}
  </div>;
}

export function SchemeEditor({ index, scheme, vehicleTypes, takenBy, check, onChange, onRemove }) {
  const set = (patch) => onChange({ ...scheme, ...patch });
  const setStep = (i, patch) => set({ milestones: scheme.milestones.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
  const labelOf = Object.fromEntries(vehicleTypes.map((v) => [v.value, v.label]));
  const upTo = scheme.milestones.reduce((n, m) => n + (Number(m.reward) || 0), 0);
  const off = scheme.active === false;
  return <div style={{ border: '1px solid #e2e8f0', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 10, background: off ? '#f8fafc' : '#fff' }}>
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
      <label style={label}>Scheme {index + 1} name (shown to riders)
        <input value={scheme.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} style={{ ...input, width: 240 }} placeholder="e.g. Bike & Bicycle riders" />
        {check.name ? <span style={errText}>{check.name}</span> : null}
      </label>
      <label style={{ ...label, flexDirection: 'row', alignItems: 'center' }} title="Switched-off schemes are kept but pay nothing for new referrals">
        <input type="checkbox" checked={!off} onChange={(e) => set({ active: e.target.checked })} /> Active
      </label>
      <span style={{ fontSize: 13, fontWeight: 700, color: off ? '#64748b' : '#047857' }}>Referrer can earn up to {inr(upTo)} per new rider</span>
      <span style={{ marginLeft: 'auto' }}>
        <ConfirmButton text="Remove scheme" question="Remove this scheme?" yes="Remove" onYes={onRemove} />
      </span>
    </div>

    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 13, alignItems: 'center' }}>
      <strong style={{ fontSize: 12 }}>For new riders with:</strong>
      {vehicleTypes.map((v) => {
        const ticked = scheme.vehicleTypes.includes(v.value);
        const other = takenBy(v.value, index);
        const blocked = !ticked && !off && other;
        return <label key={v.value} title={blocked ? `Already in "${other}"` : undefined}
          style={{ display: 'inline-flex', gap: 4, alignItems: 'center', color: blocked ? '#94a3b8' : undefined }}>
          <input type="checkbox" checked={ticked} disabled={Boolean(blocked)}
            onChange={(e) => set({ vehicleTypes: e.target.checked ? [...scheme.vehicleTypes, v.value] : scheme.vehicleTypes.filter((x) => x !== v.value) })} />
          {v.label}{blocked ? <span style={{ fontSize: 11 }}> (in “{other}”)</span> : null}
        </label>;
      })}
    </div>
    {check.vehicles ? <span style={errText}>{check.vehicles}</span> : null}

    <div style={{ overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', fontSize: 13, minWidth: 620 }}>
        <thead><tr style={{ textAlign: 'left', color: '#475569', fontSize: 12 }}>
          <th style={{ padding: 4 }}>Step</th>
          <th style={{ padding: 4 }} title="Counted from the day the new rider is approved; not extra deliveries on top of the step before">Total deliveries</th>
          <th style={{ padding: 4 }}>Within (days after approval)</th>
          <th style={{ padding: 4 }}>Referrer gets (₹)</th>
          <th />
        </tr></thead>
        <tbody>{scheme.milestones.map((m, i) => {
          const msg = check.steps[i];
          const ready = !msg && wholeOk(m.deliveries, 1, 100000) && wholeOk(m.days, 1, 365) && amountOk(m.reward);
          return <React.Fragment key={i}>
            <tr>
              <td style={{ padding: 4, fontWeight: 700 }}>{i + 1}</td>
              <td style={{ padding: 4 }}><input type="number" min="1" value={m.deliveries} onChange={(e) => setStep(i, { deliveries: e.target.value })} style={{ ...input, width: 100 }} /></td>
              <td style={{ padding: 4 }}><input type="number" min="1" max="365" value={m.days} onChange={(e) => setStep(i, { days: e.target.value })} style={{ ...input, width: 100 }} /></td>
              <td style={{ padding: 4 }}><input type="number" min="0" value={m.reward} onChange={(e) => setStep(i, { reward: e.target.value })} style={{ ...input, width: 110 }} /></td>
              <td style={{ padding: 4 }}>
                <button type="button" style={btn()} disabled={scheme.milestones.length <= 1} title={scheme.milestones.length <= 1 ? 'A scheme needs at least one step' : 'Remove this step'}
                  onClick={() => set({ milestones: scheme.milestones.filter((_, j) => j !== i) })}>Remove step</button>
              </td>
            </tr>
            <tr><td />
              <td colSpan={4} style={{ padding: '0 4px 6px' }}>
                {msg ? <span style={errText}>{msg}</span>
                  : ready ? <span style={help}>Referrer gets {inr(m.reward)} when the new rider has done {deliveriesText(m.deliveries)} in total within {plural(m.days, 'day')} of approval.</span> : null}
              </td>
            </tr>
          </React.Fragment>;
        })}</tbody>
      </table>
    </div>
    <div><button type="button" style={btn()} disabled={scheme.milestones.length >= 10}
      onClick={() => set({ milestones: [...scheme.milestones, { deliveries: '', days: '', reward: '' }] })}>+ Add step</button></div>
    <RiderPreview scheme={scheme} labelOf={labelOf} />
  </div>;
}

/** Everything the Save request sends, so "unsaved changes" compares like with like. */
const editable = (f, note = '') => JSON.stringify({
  status: f.status, expiryDays: String(f.expiryDays ?? ''), signupReward: String(f.signupReward ?? ''), firstOrderReward: String(f.firstOrderReward ?? ''),
  firstOrderMin: String(f.firstOrderMin ?? ''), approvalReward: String(f.approvalReward ?? ''), monthlyRewardLimit: String(f.monthlyRewardLimit ?? ''),
  monthlyAmountLimit: String(f.monthlyAmountLimit ?? ''), requireAdminApproval: Boolean(f.requireAdminApproval), termsNote: f.termsNote || '',
  schemes: (f.schemes || []).map((s) => ({ name: s.name, active: s.active !== false, vehicleTypes: [...s.vehicleTypes].sort(),
    milestones: s.milestones.map((m) => [String(m.deliveries), String(m.days), String(m.reward)]) })), note,
});

const HOW_IT_WORKS = {
  customer: <>A customer shares their code. A friend enters it when they <strong>sign up</strong>. The referrer can be paid at two moments: when the friend signs up,
    and when the friend’s <strong>first order is completed</strong> (delivered, past its return window, not returned). Either amount can be ₹0.</>,
  seller: <>A seller shares their code. A friend enters it when registering a <strong>store</strong>. The referrer can be paid when the store is registered,
    and again when an admin <strong>approves</strong> it. Either amount can be ₹0.</>,
  rider: <>A rider shares their code. A friend enters it when registering as a delivery partner. A <strong>scheme</strong> decides what the referrer earns,
    based on the <strong>new rider’s vehicle</strong>. Each scheme has <strong>steps</strong>; every step pays <strong>separately</strong> when the new rider reaches
    that many deliveries <strong>in total</strong>, counted from the day they are approved. Example: step 1 — 10 deliveries within 7 days → ₹100; step 2 — 50 deliveries
    within 30 days → ₹200. A rider who reaches both earns the referrer ₹300 (“up to ₹300”). A step that is not reached in time is skipped; later steps still count.</>,
};

export function ProgrammeSettings({ programme, onSaved, onDirtyChange }) {
  const { triggerToast } = useAdmin();
  const [form, setForm] = useState(null);
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const load = useCallback(() => adminGet(`/referrals/programmes/${programme}`).then((r) => { setForm(r.data); setSaved(editable(r.data)); })
    .catch((e) => triggerToast(e.message || 'Could not load settings', { type: 'error' })), [programme]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setForm(null); setNote(''); load(); }, [load]);
  const dirty = Boolean(form) && (editable(form) !== saved || note.trim() !== '');
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  const riderCheck = useMemo(() => (form && programme === 'rider' ? checkRiderSchemes(form) : null), [form, programme]);
  if (!form) return <div style={{ ...card, color: '#64748b', fontSize: 13 }}>Loading settings…</div>;

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const pageErrors = [];
  if (!wholeOk(form.expiryDays, 1, 730)) pageErrors.push('Enter the number of days (1 to 730).');
  if (programme === 'customer' && form.status !== 'off' && !(Number(form.signupReward) > 0 || Number(form.firstOrderReward) > 0)) pageErrors.push('Set at least one reward above ₹0, or switch the programme Off.');
  if (programme === 'seller' && form.status !== 'off' && !(Number(form.signupReward) > 0 || Number(form.approvalReward) > 0)) pageErrors.push('Set at least one reward above ₹0, or switch the programme Off.');
  if (riderCheck) {
    pageErrors.push(...riderCheck.page);
    riderCheck.schemes.forEach((c, i) => {
      if (c.name || c.vehicles || c.steps.some(Boolean)) pageErrors.push(`Scheme ${i + 1}${form.schemes[i]?.name?.trim() ? ` (“${form.schemes[i].name.trim()}”)` : ''} has a problem — see above.`);
    });
  }
  // Who else holds a vehicle (active schemes only), for greying out its checkbox in the other schemes.
  const takenBy = (vehicle, exceptIndex) => {
    const i = form.schemes.findIndex((s, j) => j !== exceptIndex && s.active !== false && s.vehicleTypes.includes(vehicle));
    return i < 0 ? null : (form.schemes[i].name?.trim() || `Scheme ${i + 1}`);
  };

  const save = async () => {
    setBusy(true);
    try {
      const { data } = await adminPut(`/referrals/programmes/${programme}`, { ...form, note });
      setForm(data); setSaved(editable(data)); setNote(''); triggerToast('Referral settings saved'); onSaved?.();
    } catch (err) { triggerToast(err.message || 'Could not save', { type: 'error' }); }
    finally { setBusy(false); }
  };
  const discard = () => { setNote(''); load(); };
  const money = (k, text, hint) => <label style={label}>{text}<input type="number" min="0" step="1" value={form[k]} onChange={set(k)} style={{ ...input, width: 150 }} />{hint ? <span style={help}>{hint}</span> : null}</label>;

  return <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: 14, paddingBottom: 0 }}>
    <div style={howBox}><strong>How it works.</strong> {HOW_IT_WORKS[programme]}</div>

    <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
      <strong>Programme</strong>
      {[['on', 'On'], ['paused', 'Paused'], ['off', 'Off']].map(([v, t]) => <label key={v} style={{ display: 'inline-flex', gap: 5, alignItems: 'center', fontSize: 13, fontWeight: 700 }}>
        <input type="radio" name={`status-${programme}`} checked={form.status === v} onChange={() => setForm((f) => ({ ...f, status: v }))} /> {t}
      </label>)}
      <span style={{ fontSize: 12, color: '#64748b' }}>Version {form.version || 0}{form.updatedAt ? ` · saved ${when(form.updatedAt)}` : ''}</span>
    </div>
    <p style={help}>
      On: codes are accepted and rewards paid. Paused: no new referrals; rewards reached meanwhile wait and are paid when you switch back on.
      Off: no new referrals and nothing more is earned. Changes apply to new referrals only — each referral keeps the steps it started with.
    </p>

    {programme === 'customer' && <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
      {money('signupReward', 'Friend signs up (₹)', 'Phone verified. Easiest to fake — keep low or ₹0.')}
      {money('firstOrderReward', 'Friend’s first order completed (₹)', 'Delivered and past its return window, not returned.')}
      {money('firstOrderMin', 'Minimum first order (₹)', 'Smaller first orders earn nothing.')}
    </div>}
    {programme === 'seller' && <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
      {money('signupReward', 'Friend registers a store (₹)', 'Easiest to fake — keep low or ₹0.')}
      {money('approvalReward', 'Store approved by admin (₹)')}
    </div>}
    {programme !== 'rider' && <label style={label}>Days the friend has to reach the steps
      <input type="number" min="1" max="730" value={form.expiryDays} onChange={set('expiryDays')} style={{ ...input, width: 120 }} />
      <span style={help}>Counted from the day the friend used the code. Steps reached later earn nothing.</span></label>}

    {programme === 'rider' && <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <label style={label}>Time allowed for the friend to get approved (days after using the code)
        <input type="number" min="1" max="730" value={form.expiryDays} onChange={set('expiryDays')} style={{ ...input, width: 120 }} />
        <span style={help}>If the new rider is approved later than this, the referrer earns nothing. The step deadlines below start only after approval.</span></label>
      <strong style={{ fontSize: 13 }}>Schemes — what the referrer earns, by the new rider’s vehicle</strong>
      {form.schemes.map((s, i) => <SchemeEditor key={i} index={i} scheme={s} vehicleTypes={form.vehicleTypes} takenBy={takenBy}
        check={riderCheck.schemes[i]}
        onChange={(next) => setForm((f) => ({ ...f, schemes: f.schemes.map((x, j) => (j === i ? next : x)) }))}
        onRemove={() => setForm((f) => ({ ...f, schemes: f.schemes.filter((_, j) => j !== i) }))} />)}
      {riderCheck.uncovered.length ? <div style={{ padding: '8px 10px', borderRadius: 8, background: '#fffbeb', color: '#92400e', fontSize: 12.5 }}>
        <strong>Not covered by any active scheme:</strong> {riderCheck.uncovered.join(', ')}. Referring a rider with these vehicles earns nothing.
      </div> : null}
      <div><button type="button" style={btn()} disabled={form.schemes.length >= 10}
        onClick={() => setForm((f) => ({ ...f, schemes: [...f.schemes, { name: '', vehicleTypes: [], active: true, milestones: [{ deliveries: '', days: '', reward: '' }] }] }))}>+ Add scheme</button></div>
    </div>}

    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
      <label style={label}>Rewards per referrer per month (0 = no limit)<input type="number" min="0" value={form.monthlyRewardLimit} onChange={set('monthlyRewardLimit')} style={{ ...input, width: 120 }} /></label>
      {money('monthlyAmountLimit', 'Amount per referrer per month (₹, 0 = no limit)', 'Rewards over a limit wait for an admin.')}
      <label style={{ ...label, flexDirection: 'row', alignItems: 'center' }}><input type="checkbox" checked={form.requireAdminApproval} onChange={set('requireAdminApproval')} /> An admin approves every reward</label>
    </div>
    <label style={label}>Terms shown on the Refer screen (optional)<textarea value={form.termsNote} maxLength={1000} rows={2} onChange={set('termsNote')} style={{ ...input, fontFamily: 'inherit' }} /></label>
    {form.history?.length ? <details><summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 700 }}>Change history</summary>
      <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12, color: '#475569' }}>
        {form.history.map((h) => <li key={h.version}>v{h.version} · {when(h.at)} · {h.status}{h.note ? ` · ${h.note}` : ''}</li>)}
      </ul></details> : null}

    {/* Save bar: stays at the bottom of the screen while the settings are on it. */}
    <div style={{ position: 'sticky', bottom: 0, margin: '0 -16px', padding: '10px 16px', background: dirty ? '#fffbeb' : '#fff',
      borderTop: `1px solid ${dirty ? '#fcd34d' : '#e2e8f0'}`, borderRadius: '0 0 14px 14px', display: 'flex', flexDirection: 'column', gap: 6, zIndex: 2 }}>
      {pageErrors.length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{pageErrors.map((e) => <li key={e} style={errText}>{e}</li>)}</ul> : null}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12.5, fontWeight: 700, color: dirty ? '#92400e' : '#047857' }}>{dirty ? 'You have unsaved changes' : 'All changes saved'}</span>
        <input placeholder="Note for the history (optional)" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} style={{ ...input, width: 260, marginLeft: 'auto' }} />
        {dirty ? <button type="button" style={btn()} disabled={busy} onClick={discard}>Discard changes</button> : null}
        <button type="button" style={btn('primary')} disabled={busy || !dirty || pageErrors.length > 0}
          title={pageErrors.length ? 'Fix the problems listed above first' : undefined} onClick={save}>{busy ? 'Saving…' : 'Save settings'}</button>
      </div>
    </div>
  </div>;
}

// ---------------------------------------------------------------------------------------------- rewards + referrals
function RewardRow({ r, onDone, showReferrer = true }) {
  const { triggerToast } = useAdmin();
  const act = async (path, body, okText) => {
    try { await adminPost(`/referrals/rewards/${r._id}/${path}`, body); triggerToast(okText); onDone(); }
    catch (err) { triggerToast(err.message || 'Could not update the reward', { type: 'error' }); throw err; }
  };
  const waiting = ['pending_approval', 'held_limit', 'held_paused'].includes(r.status);
  return <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '8px 0', borderTop: '1px solid #f1f5f9' }}>
    <div style={{ flex: '1 1 260px', fontSize: 13 }}>
      <strong>{rupees(r.amountPaise)}</strong> · {r.label}
      {showReferrer && r.referrer ? <span style={{ color: '#64748b' }}> · to {r.referrer.name} {r.referrer.phone}</span> : null}
      <div style={{ fontSize: 12, color: '#64748b' }}>Reached {when(r.reachedAt)}{r.waitReason ? ` · ${r.waitReason}` : ''}{r.reversal?.reason ? ` · reversed: ${r.reversal.reason}${r.reversal.unrecoveredPaise ? ` (${rupees(r.reversal.unrecoveredPaise)} not recovered)` : ''}` : ''}</div>
    </div>
    <Badge map={REWARD_STATUS} value={r.status} />
    {waiting ? <>
      <button type="button" style={btn('primary')} onClick={() => act('approve', {}, 'Reward credited').catch(() => {})}>Credit</button>
      <ReasonAction text="Reject…" confirmText="Reject" danger onConfirm={(reason) => act('reject', { reason }, 'Reward rejected')} />
    </> : null}
    {r.status === 'credited' ? <ReasonAction text="Reverse…" confirmText="Take it back" danger onConfirm={(reason) => act('reverse', { reason }, 'Reward reversed')} /> : null}
  </div>;
}

function ReferralDetail({ id, onBack }) {
  const { triggerToast } = useAdmin();
  const [d, setD] = useState(null);
  const load = useCallback(() => adminGet(`/referrals/${id}`).then((r) => setD(r.data)).catch((e) => triggerToast(e.message || 'Could not load', { type: 'error' })), [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  if (!d) return <p style={{ color: '#64748b' }}>Loading…</p>;
  const act = async (path, reason, okText) => {
    try { const r = await adminPost(`/referrals/${id}/${path}`, { reason }); setD(r.data); triggerToast(okText); }
    catch (err) { triggerToast(err.message || 'Could not update', { type: 'error' }); throw err; }
  };
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
    <div><button type="button" style={btn()} onClick={onBack}>← All referrals</button></div>
    <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 17 }}>{d.referrer?.name} → {d.referee?.name}</strong>
        <Badge map={REFERRAL_STATUS} value={d.status} />
      </div>
      <div style={{ fontSize: 13, color: '#475569' }}>
        {PROGRAMMES.find(([p]) => p === d.programme)?.[1]} programme · code {d.code} · joined {when(d.createdAt)} · referrer {d.referrer?.phone} · new person {d.referee?.phone}
        {d.deviceId ? ` · device ${d.deviceId}` : ''}
      </div>
      {d.programme === 'rider' ? <div style={{ fontSize: 13 }}>Scheme: {d.view?.schemeName || '— (decided at approval)'} · deliveries counted: {d.view?.deliveries ?? 0}{d.startedAt ? ` · approved ${when(d.startedAt)}` : ''}{d.view?.note ? ` · ${d.view.note}` : ''}</div> : null}
      {d.fraud?.flags?.length ? <div style={{ padding: '8px 10px', borderRadius: 8, background: '#fef2f2', color: '#991b1b', fontSize: 13 }}>
        <strong>Fraud checks:</strong> {d.fraud.flags.map((f) => f.detail).join('; ')}
        {d.fraud.overrideReason ? <div style={{ color: '#047857' }}>Released: {d.fraud.overrideReason}</div> : null}
      </div> : null}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {d.status === 'blocked' ? <ReasonAction text="Release…" confirmText="Release and continue" onConfirm={(reason) => act('release', reason, 'Referral released')} /> : null}
        {d.status !== 'cancelled' ? <ReasonAction text="Cancel referral…" confirmText="Cancel referral" danger onConfirm={(reason) => act('cancel', reason, 'Referral cancelled')} /> : null}
      </div>
    </div>
    <div style={card}>
      <strong>Steps (as when the referral started)</strong>
      <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 13 }}>
        {(d.view?.steps || []).map((s) => <li key={s.key}>{s.label} — {rupees(s.rewardPaise)} · {s.state}{s.endsAt ? ` · until ${when(s.endsAt)}` : ''}</li>)}
      </ul>
    </div>
    <div style={card}>
      <strong>Rewards</strong>
      {d.rewards.length ? d.rewards.map((r) => <RewardRow key={r._id} r={r} showReferrer={false} onDone={load} />) : <p style={{ fontSize: 13, color: '#64748b' }}>No rewards yet.</p>}
    </div>
    <div style={card}>
      <strong>History</strong>
      <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12, color: '#475569' }}>
        {d.history.map((h, i) => <li key={i}>{when(h.at)} · {h.event}{h.actorType === 'admin' ? ' (admin)' : ''}{h.note ? ` · ${h.note}` : ''}</li>)}
      </ul>
    </div>
  </div>;
}

export default function ReferralsTab() {
  const { triggerToast } = useAdmin();
  const [programme, setProgramme] = useState('rider');
  const [status, setStatus] = useState('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [waiting, setWaiting] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [switchTo, setSwitchTo] = useState(null); // programme waiting for "discard unsaved changes?"
  const choose = (p) => {
    if (p === programme) return;
    if (dirty) { setSwitchTo(p); return; }
    setProgramme(p); setPage(1);
  };
  const load = useCallback(async () => {
    try {
      const [list, rewards] = await Promise.all([
        adminGet('/referrals' + qs({ programme, status, q, page })),
        adminGet('/referrals/rewards' + qs({ programme, status: 'waiting', limit: 50 })),
      ]);
      setData(list.data); setWaiting(rewards.data);
    } catch (err) { triggerToast(err.message || 'Could not load referrals', { type: 'error' }); }
  }, [programme, status, q, page]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);
  const refresh = async () => {
    try { await adminPost('/referrals/refresh', {}); triggerToast('Referrals brought up to date'); load(); }
    catch (err) { triggerToast(err.message || 'Could not refresh', { type: 'error' }); }
  };

  const wrap = { padding: '20px 16px', maxWidth: 1150, margin: '0 auto', fontFamily: "'Inter', sans-serif", color: '#0f172a', display: 'flex', flexDirection: 'column', gap: 16 };
  if (viewing) return <div style={wrap}><ReferralDetail id={viewing} onBack={() => { setViewing(null); load(); }} /></div>;
  return <div style={wrap}>
    <div>
      <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>🎁 Referral & Earn</h2>
      <p style={{ margin: '4px 0 0', fontSize: 12.5, color: '#64748b' }}>Customers, sellers and riders share their code; the new person enters it when signing up. Rewards go into the referrer’s Bulkimart wallet (customers), rider wallet or seller earnings when each step is reached. Same phone, own code, or the same bank / UPI / PAN / GSTIN as the referrer blocks a referral for review.</p>
    </div>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <strong style={{ fontSize: 13 }}>Which referral programme do you want to see?</strong>
      <div role="tablist" aria-label="Referral programme" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {PROGRAMMES.map(([p, t]) => {
          const on = programme === p;
          return <button key={p} type="button" role="tab" aria-selected={on} onClick={() => choose(p)}
            style={{ ...btn(), padding: '9px 16px', textAlign: 'left', minWidth: 170, ...(on ? { background: '#0284c7', color: '#fff', border: '1px solid #0284c7' } : {}) }}>
            <div style={{ fontSize: 14 }}>{t}</div>
            <div style={{ fontSize: 11.5, fontWeight: 500, opacity: 0.85 }}>{PROGRAMME_HINT[p]}</div>
          </button>;
        })}
      </div>
      {switchTo ? <div role="alert" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '8px 10px', borderRadius: 8, background: '#fffbeb', border: '1px solid #fcd34d', fontSize: 13 }}>
        You have unsaved changes for <strong>{PROGRAMMES.find(([p]) => p === programme)?.[1]}</strong>. Switching now will lose them.
        <button type="button" style={btn()} onClick={() => setSwitchTo(null)}>Stay and save</button>
        <button type="button" style={btn('danger')} onClick={() => { setDirty(false); setProgramme(switchTo); setSwitchTo(null); setPage(1); }}>Discard and switch</button>
      </div> : null}
    </div>

    <ProgrammeSettings programme={programme} onSaved={load} onDirtyChange={setDirty} />

    {data ? <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
      {[['Paid to referrers', rupees(data.totals.creditedPaise)], ['Waiting', `${rupees(data.totals.waitingPaise)} (${data.totals.waitingCount})`], ['Reversed', rupees(data.totals.reversedPaise)],
        ['Referrals', Object.values(data.totals.byStatus || {}).reduce((n, x) => n + x, 0)], ['Blocked', data.totals.byStatus?.blocked || 0]].map(([t, v]) =>
        <div key={t} style={{ ...card, flex: '1 1 160px' }}><div style={{ fontSize: 12, color: '#64748b', fontWeight: 600 }}>{t}</div><div style={{ fontSize: 20, fontWeight: 800 }}>{v}</div></div>)}
    </div> : null}

    <section style={card}>
      <strong>Rewards waiting for an admin</strong>
      {waiting?.rows.length ? waiting.rows.map((r) => <RewardRow key={r._id} r={r} onDone={load} />) : <p style={{ fontSize: 13, color: '#64748b', margin: '6px 0 0' }}>{waiting ? 'Nothing waiting.' : 'Loading…'}</p>}
    </section>

    <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 16 }}>Referrals</h3>
        <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} style={input}>
          <option value="all">All</option><option value="active">Active</option><option value="completed">Completed</option><option value="blocked">Blocked</option><option value="cancelled">Cancelled</option>
        </select>
        <input placeholder="Search name, phone or code" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} style={{ ...input, width: 230 }} />
        <button type="button" style={{ ...btn(), marginLeft: 'auto' }} onClick={refresh}>Update progress now</button>
      </div>
      <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 760 }}>
          <thead><tr style={{ background: '#f8fafc', textAlign: 'left' }}>{['Referrer', 'New person', 'Joined', 'Progress', 'Paid', 'Waiting', 'Status', ''].map((h) => <th key={h} style={{ padding: 10, fontSize: 12, color: '#475569' }}>{h}</th>)}</tr></thead>
          <tbody>
            {data && !data.rows.length ? <tr><td colSpan={8} style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>No referrals yet.</td></tr> : null}
            {(data?.rows || []).map((r) => <tr key={r._id} style={{ borderTop: '1px solid #f1f5f9' }}>
              <td style={{ padding: 10 }}><div style={{ fontWeight: 700 }}>{r.referrer?.name}</div><div style={{ fontSize: 12, color: '#64748b' }}>{r.referrer?.phone} · {r.code}</div></td>
              <td style={{ padding: 10 }}><div style={{ fontWeight: 700 }}>{r.referee?.name}</div><div style={{ fontSize: 12, color: '#64748b' }}>{r.referee?.phone}</div></td>
              <td style={{ padding: 10 }}>{when(r.createdAt)}</td>
              <td style={{ padding: 10, fontSize: 12 }}>{r.programme === 'rider' ? `${r.schemeName || '—'} · ${r.deliveries ?? 0} deliveries` : '—'}{r.flags?.length ? <div style={{ color: '#b91c1c' }}>{r.flags.join('; ')}</div> : null}</td>
              <td style={{ padding: 10, fontWeight: 700 }}>{rupees(r.creditedPaise)}</td>
              <td style={{ padding: 10 }}>{r.waitingPaise ? rupees(r.waitingPaise) : '—'}</td>
              <td style={{ padding: 10 }}><Badge map={REFERRAL_STATUS} value={r.status} /></td>
              <td style={{ padding: 10 }}><button type="button" style={btn()} onClick={() => (dirty ? triggerToast('Save or discard your settings changes first', { type: 'error' }) : setViewing(String(r._id)))}>Open</button></td>
            </tr>)}
          </tbody>
        </table>
      </div>
      {data && data.totalPages > 1 ? <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button type="button" style={btn()} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
        <span style={{ fontSize: 13 }}>Page {data.page} of {data.totalPages}</span>
        <button type="button" style={btn()} disabled={page >= data.totalPages} onClick={() => setPage((p) => p + 1)}>Next</button>
      </div> : null}
    </section>
  </div>;
}
