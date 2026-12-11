import React, { useCallback, useEffect, useState } from 'react';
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
function SchemeEditor({ scheme, vehicleTypes, onChange, onRemove }) {
  const set = (patch) => onChange({ ...scheme, ...patch });
  const setStep = (i, patch) => set({ milestones: scheme.milestones.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
  const upTo = scheme.milestones.reduce((n, m) => n + (Number(m.reward) || 0), 0);
  return <div style={{ border: '1px solid #e2e8f0', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 10, background: scheme.active === false ? '#f8fafc' : '#fff' }}>
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
      <label style={label}>Scheme name (shown to riders)<input value={scheme.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} style={{ ...input, width: 220 }} placeholder="2 Wheeler Friend" /></label>
      <label style={{ ...label, flexDirection: 'row', alignItems: 'center' }}><input type="checkbox" checked={scheme.active !== false} onChange={(e) => set({ active: e.target.checked })} /> Active</label>
      <span style={{ fontSize: 13, fontWeight: 700, color: '#047857' }}>Earn up to ₹{upTo.toLocaleString('en-IN')}</span>
      <button type="button" style={{ ...btn('danger'), marginLeft: 'auto' }} onClick={onRemove}>Remove scheme</button>
    </div>
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 13 }}>
      <strong style={{ fontSize: 12 }}>Vehicles of the new rider:</strong>
      {vehicleTypes.map((v) => <label key={v.value} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
        <input type="checkbox" checked={scheme.vehicleTypes.includes(v.value)}
          onChange={(e) => set({ vehicleTypes: e.target.checked ? [...scheme.vehicleTypes, v.value] : scheme.vehicleTypes.filter((x) => x !== v.value) })} /> {v.label}
      </label>)}
    </div>
    <table style={{ borderCollapse: 'collapse', fontSize: 13 }}>
      <thead><tr style={{ textAlign: 'left', color: '#475569', fontSize: 12 }}><th style={{ padding: 4 }}>Step</th><th style={{ padding: 4 }}>Deliveries</th><th style={{ padding: 4 }}>Within days of approval</th><th style={{ padding: 4 }}>Referrer earns (₹)</th><th /></tr></thead>
      <tbody>{scheme.milestones.map((m, i) => <tr key={i}>
        <td style={{ padding: 4 }}>{i + 1}</td>
        <td style={{ padding: 4 }}><input type="number" min="1" value={m.deliveries} onChange={(e) => setStep(i, { deliveries: e.target.value })} style={{ ...input, width: 90 }} /></td>
        <td style={{ padding: 4 }}><input type="number" min="1" max="365" value={m.days} onChange={(e) => setStep(i, { days: e.target.value })} style={{ ...input, width: 90 }} /></td>
        <td style={{ padding: 4 }}><input type="number" min="0" value={m.reward} onChange={(e) => setStep(i, { reward: e.target.value })} style={{ ...input, width: 110 }} /></td>
        <td style={{ padding: 4 }}><button type="button" style={btn()} onClick={() => set({ milestones: scheme.milestones.filter((_, j) => j !== i) })}>✕</button></td>
      </tr>)}</tbody>
    </table>
    <div><button type="button" style={btn()} disabled={scheme.milestones.length >= 10} onClick={() => set({ milestones: [...scheme.milestones, { deliveries: '', days: '', reward: '' }] })}>+ Add step</button></div>
  </div>;
}

function ProgrammeSettings({ programme, onSaved }) {
  const { triggerToast } = useAdmin();
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const load = useCallback(() => adminGet(`/referrals/programmes/${programme}`).then((r) => setForm(r.data))
    .catch((e) => triggerToast(e.message || 'Could not load settings', { type: 'error' })), [programme]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setForm(null); load(); }, [load]);
  if (!form) return <div style={{ ...card, color: '#64748b', fontSize: 13 }}>Loading settings…</div>;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const save = async () => {
    setBusy(true);
    try {
      const { data } = await adminPut(`/referrals/programmes/${programme}`, { ...form, note });
      setForm(data); setNote(''); triggerToast('Referral settings saved'); onSaved?.();
    } catch (err) { triggerToast(err.message || 'Could not save', { type: 'error' }); }
    finally { setBusy(false); }
  };
  const money = (k, text, hint) => <label style={label}>{text}<input type="number" min="0" step="1" value={form[k]} onChange={set(k)} style={{ ...input, width: 150 }} />{hint ? <span style={{ fontWeight: 400, color: '#64748b' }}>{hint}</span> : null}</label>;
  return <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: 14 }}>
    <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
      <strong>Programme</strong>
      {[['on', 'On'], ['paused', 'Paused'], ['off', 'Off']].map(([v, t]) => <label key={v} style={{ display: 'inline-flex', gap: 5, alignItems: 'center', fontSize: 13, fontWeight: 700 }}>
        <input type="radio" name={`status-${programme}`} checked={form.status === v} onChange={() => setForm((f) => ({ ...f, status: v }))} /> {t}
      </label>)}
      <span style={{ fontSize: 12, color: '#64748b' }}>Version {form.version || 0}{form.updatedAt ? ` · saved ${when(form.updatedAt)}` : ''}</span>
    </div>
    <p style={{ margin: 0, fontSize: 12, color: '#64748b' }}>
      On: codes are accepted and rewards paid. Paused: no new referrals; rewards reached meanwhile wait and are paid when you switch back on.
      Off: no new referrals and nothing more is earned. Each referral keeps the steps it started with; changes apply to new referrals.
    </p>

    {programme === 'customer' && <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
      {money('signupReward', 'Friend signs up (₹)', 'Phone verified. Easiest to fake — keep low or ₹0.')}
      {money('firstOrderReward', 'Friend’s first order completed (₹)', 'Delivered and past its return window, not returned.')}
      {money('firstOrderMin', 'Minimum first order (₹)')}
    </div>}
    {programme === 'seller' && <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
      {money('signupReward', 'Friend registers a store (₹)', 'Easiest to fake — keep low or ₹0.')}
      {money('approvalReward', 'Store approved by admin (₹)')}
    </div>}
    {programme !== 'rider' && <label style={label}>Days the friend has to reach the steps<input type="number" min="1" max="730" value={form.expiryDays} onChange={set('expiryDays')} style={{ ...input, width: 120 }} /></label>}

    {programme === 'rider' && <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <label style={label}>Days the friend has to get approved<input type="number" min="1" max="730" value={form.expiryDays} onChange={set('expiryDays')} style={{ ...input, width: 120 }} /></label>
      <strong style={{ fontSize: 13 }}>Schemes (by the new rider’s vehicle)</strong>
      {form.schemes.map((s, i) => <SchemeEditor key={i} scheme={s} vehicleTypes={form.vehicleTypes}
        onChange={(next) => setForm((f) => ({ ...f, schemes: f.schemes.map((x, j) => (j === i ? next : x)) }))}
        onRemove={() => setForm((f) => ({ ...f, schemes: f.schemes.filter((_, j) => j !== i) }))} />)}
      <div><button type="button" style={btn()} disabled={form.schemes.length >= 10}
        onClick={() => setForm((f) => ({ ...f, schemes: [...f.schemes, { name: '', vehicleTypes: [], active: true, milestones: [{ deliveries: '', days: '', reward: '' }] }] }))}>+ Add scheme</button></div>
    </div>}

    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
      <label style={label}>Rewards per referrer per month (0 = no limit)<input type="number" min="0" value={form.monthlyRewardLimit} onChange={set('monthlyRewardLimit')} style={{ ...input, width: 120 }} /></label>
      {money('monthlyAmountLimit', 'Amount per referrer per month (₹, 0 = no limit)')}
      <label style={{ ...label, flexDirection: 'row', alignItems: 'center' }}><input type="checkbox" checked={form.requireAdminApproval} onChange={set('requireAdminApproval')} /> An admin approves every reward</label>
    </div>
    <label style={label}>Terms shown on the Refer screen (optional)<textarea value={form.termsNote} maxLength={1000} rows={2} onChange={set('termsNote')} style={{ ...input, fontFamily: 'inherit' }} /></label>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <input placeholder="Note for the history (optional)" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} style={{ ...input, width: 280 }} />
      <button type="button" style={btn('primary')} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save settings'}</button>
    </div>
    {form.history?.length ? <details><summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 700 }}>Change history</summary>
      <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12, color: '#475569' }}>
        {form.history.map((h) => <li key={h.version}>v{h.version} · {when(h.at)} · {h.status}{h.note ? ` · ${h.note}` : ''}</li>)}
      </ul></details> : null}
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
    <div style={{ display: 'flex', gap: 8 }}>
      {PROGRAMMES.map(([p, t]) => <button key={p} type="button" onClick={() => { setProgramme(p); setPage(1); }}
        style={{ ...btn(), ...(programme === p ? { background: '#0284c7', color: '#fff', border: '1px solid #0284c7' } : {}) }}>{t}</button>)}
    </div>

    <ProgrammeSettings programme={programme} onSaved={load} />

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
              <td style={{ padding: 10 }}><button type="button" style={btn()} onClick={() => setViewing(String(r._id))}>Open</button></td>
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
