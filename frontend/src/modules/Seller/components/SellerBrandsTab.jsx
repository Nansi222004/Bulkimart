import React, { useCallback, useEffect, useState } from 'react';
import ModalPortal from '../../../components/ModalPortal';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { apiUrl } from '../../../utils/api';
import './SellerBrands.css';

// Brand registration on the seller website (same backend as the seller app: /api/sellers/brands). A seller with a
// registered (®) or applied (TM) trademark registers the brand with proof; once Bulkimart approves it, only that
// seller (and other sellers approved for it, e.g. authorised resellers) can pick it as a product's Brand.

const FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
const MAX_FILE = 5 * 1024 * 1024;
export const BRAND_STATUS = {
  pending: { label: 'Waiting for review', tone: 'pending' },
  approved: { label: 'Approved', tone: 'approved' },
  rejected: { label: 'Not approved', tone: 'rejected' },
  revoked: { label: 'Approval withdrawn', tone: 'rejected' },
  withdrawn: { label: 'Withdrawn by you', tone: 'muted' },
};
const when = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const authHeaders = () => ({ Authorization: `Bearer ${localStorage.getItem('sellerToken') || ''}` });

async function request(path, init = {}) {
  const res = await fetch(apiUrl(path), { ...init, headers: { ...authHeaders(), ...(init.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.success === false) throw new Error(body?.message || 'Something went wrong. Please try again.');
  return body?.data;
}

/** The seller's approved brand names (for the product form's Brand list); [] when it cannot be read. */
export const fetchApprovedBrands = () => request('/api/sellers/brands').then((d) => (Array.isArray(d?.approved) ? d.approved : [])).catch(() => []);

/** The first thing missing from the form, in form order, or null. Same rules as the server and the seller app. */
export function brandFormIssue(form) {
  if (String(form.name || '').trim().length < 2) return 'Enter the brand name.';
  if (!/^[A-Za-z0-9/-]{4,30}$/.test(String(form.trademarkNumber || '').trim())) return 'Enter the trademark number (4–30 letters or digits).';
  const cls = String(form.trademarkClass ?? '').trim();
  if (cls && !(Number.isInteger(Number(cls)) && Number(cls) >= 1 && Number(cls) <= 45)) return 'Trademark class must be a number from 1 to 45.';
  if (String(form.holderName || '').trim().length < 2) return 'Enter the trademark holder’s name.';
  for (const [key, label] of [['proof', form.trademarkStatus === 'applied' ? 'trademark application receipt' : 'trademark registration certificate'], ['authorisation', 'authorisation letter from the trademark owner']]) {
    const file = form[key];
    if (key === 'authorisation' && form.relation !== 'authorised') continue;
    if (!file) return `Attach the ${label}.`;
    if (!FILE_TYPES.includes(file.type)) return `Attach the ${label} as a PDF, JPG or PNG.`;
    if (file.size > MAX_FILE) return `The ${label} must be 5 MB or smaller.`;
  }
  return null;
}

const EMPTY = { name: '', relation: 'owner', trademarkStatus: 'registered', trademarkNumber: '', trademarkClass: '', holderName: '', proof: null, authorisation: null, note: '' };

function Choice({ name, value, options, onChange, disabled }) {
  return (
    <div className="sbr-choices" role="radiogroup">
      {options.map((o) => (
        <label key={o.value} className={`sbr-choice${value === o.value ? ' is-on' : ''}`}>
          <input type="radio" name={name} value={o.value} checked={value === o.value} disabled={disabled} onChange={() => onChange(o.value)} />
          <span><strong>{o.label}</strong><small>{o.hint}</small></span>
        </label>
      ))}
    </div>
  );
}

function RegisterBrandModal({ initialName = '', onClose, onSent }) {
  const ui = useFeedback();
  const [form, setForm] = useState({ ...EMPTY, name: initialName });
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const issue = brandFormIssue(form);
  const applied = form.trademarkStatus === 'applied';

  const submit = async (e) => {
    e.preventDefault();
    setTried(true);
    if (issue) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('payload', JSON.stringify({
        name: form.name.trim(), relation: form.relation, trademarkStatus: form.trademarkStatus, trademarkNumber: form.trademarkNumber.trim(),
        ...(String(form.trademarkClass).trim() ? { trademarkClass: Number(form.trademarkClass) } : {}),
        holderName: form.holderName.trim(), note: form.note.trim(),
      }));
      fd.append('proof', form.proof);
      if (form.relation === 'authorised' && form.authorisation) fd.append('authorisation', form.authorisation);
      await request('/api/sellers/brands', { method: 'POST', body: fd });
      ui.notify(`“${form.name.trim()}” sent for review. We will notify you once it is checked.`, { type: 'success' });
      onSent();
    } catch (err) {
      ui.notify(err.message, { type: 'error' });
    } finally { setBusy(false); }
  };

  return (
    <ModalPortal className="seller-modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="seller-modal-sheet sbr-sheet">
        <div className="modal-sheet-header">
          <h3 className="modal-sheet-title">Register a brand</h3>
          <button type="button" className="modal-close-btn" aria-label="Close" disabled={busy} onClick={onClose}>✕</button>
        </div>
        <form onSubmit={submit} className="sbr-form" noValidate>
          <label className="sbr-field">Brand name *
            <input className="onboarding-input" maxLength={60} value={form.name} disabled={busy} onChange={(e) => set('name', e.target.value)} placeholder="Exactly as customers should see it" />
          </label>
          <div className="sbr-field">Your relation to the trademark *
            <Choice name="relation" value={form.relation} disabled={busy} onChange={(v) => set('relation', v)} options={[
              { value: 'owner', label: 'I own this trademark', hint: 'Certificate or application is in my / my company’s name' },
              { value: 'authorised', label: 'I am authorised by the owner', hint: 'Distributor or reseller with the owner’s letter' },
            ]} />
          </div>
          <div className="sbr-field">Trademark status *
            <Choice name="tmstatus" value={form.trademarkStatus} disabled={busy} onChange={(v) => set('trademarkStatus', v)} options={[
              { value: 'registered', label: 'Registered (®)', hint: 'You have the registration certificate' },
              { value: 'applied', label: 'Applied for (TM)', hint: 'You have the application receipt' },
            ]} />
          </div>
          <div className="sbr-row">
            <label className="sbr-field">{applied ? 'Application number *' : 'Registration number *'}
              <input className="onboarding-input" maxLength={30} value={form.trademarkNumber} disabled={busy} onChange={(e) => set('trademarkNumber', e.target.value.toUpperCase())} />
            </label>
            <label className="sbr-field sbr-small">Class (optional)
              <input className="onboarding-input" inputMode="numeric" maxLength={2} value={form.trademarkClass} disabled={busy} onChange={(e) => set('trademarkClass', e.target.value.replace(/\D/g, ''))} placeholder="1–45" />
            </label>
          </div>
          <label className="sbr-field">Trademark holder’s name *
            <input className="onboarding-input" maxLength={120} value={form.holderName} disabled={busy} onChange={(e) => set('holderName', e.target.value)} placeholder="Person or company named on the certificate" />
          </label>
          <label className="sbr-field">{applied ? 'Application receipt *' : 'Registration certificate *'} <small>PDF, JPG or PNG, up to 5 MB</small>
            <input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" disabled={busy} onChange={(e) => set('proof', e.target.files?.[0] || null)} />
          </label>
          {form.relation === 'authorised' && (
            <label className="sbr-field">Authorisation letter from the owner * <small>On the owner’s letterhead, naming your business</small>
              <input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" disabled={busy} onChange={(e) => set('authorisation', e.target.files?.[0] || null)} />
            </label>
          )}
          <label className="sbr-field">Note for the reviewer (optional)
            <textarea className="onboarding-input" rows={2} maxLength={500} value={form.note} disabled={busy} onChange={(e) => set('note', e.target.value)} />
          </label>
          {tried && issue && <p className="sbr-error" role="alert">{issue}</p>}
          <p className="sbr-muted">Documents are kept private and seen only by the Bulkimart team reviewing your brand.</p>
          <button type="submit" className="primary-onboarding-btn" disabled={busy}>{busy ? 'Sending…' : 'Send for review'}</button>
        </form>
      </div>
    </ModalPortal>
  );
}

/** "My brands": registrations with their review status, and the way to register a new one. */
export default function SellerBrandsTab() {
  const ui = useFeedback();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [registering, setRegistering] = useState(null); // null | { name }
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(() => {
    setError('');
    return request('/api/sellers/brands').then(setData).catch((e) => setError(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);

  const withdraw = async (b) => {
    const yes = await ui.ask({ title: `Withdraw “${b.name}”?`, message: 'It will no longer be reviewed. You can register it again later.', confirmLabel: 'Withdraw', cancelLabel: 'Keep it', destructive: true });
    if (!yes) return;
    setBusyId(b._id);
    try { await request(`/api/sellers/brands/${b._id}/withdraw`, { method: 'POST' }); ui.notify('Registration withdrawn.', { type: 'success' }); await load(); }
    catch (e) { ui.notify(e.message, { type: 'error' }); }
    finally { setBusyId(null); }
  };

  const rows = data?.rows || [];
  return (
    <section className="seller-tab-panel sbr">
      <div className="sbr-intro">
        <div>
          <h2>Your own brand</h2>
          <p>Have a trademark — registered (®) or applied for (TM)? Register the brand with the certificate or application receipt. After Bulkimart approves it, it appears in the Brand list when you add a product, and only you (and sellers the owner authorised) can use it.</p>
          <p className="sbr-muted">No trademark? Keep choosing “Generic / Unbranded”.</p>
        </div>
        <button type="button" className="sbr-btn" onClick={() => setRegistering({ name: '' })}>+ Register a brand</button>
      </div>

      {error && <p className="sbr-error" role="alert">{error} <button type="button" className="sbr-link" onClick={load}>Retry</button></p>}
      {!data && !error && <p className="sbr-muted">Loading your brands…</p>}
      {data && !rows.length && <div className="sbr-empty">No brands yet. Brands you register and their review status appear here.</div>}

      <div className="sbr-list">
        {rows.map((b) => {
          const st = BRAND_STATUS[b.status] || BRAND_STATUS.pending;
          return (
            <article key={b._id} className="sbr-card">
              <header><h3>{b.name}</h3><span className={`sbr-pill is-${st.tone}`}>{st.label}</span></header>
              <p className="sbr-muted">
                {b.trademarkStatus === 'registered' ? 'Registered trademark ®' : 'Trademark applied for (TM)'} · No. {b.trademarkNumber}{b.trademarkClass ? ` · Class ${b.trademarkClass}` : ''}
              </p>
              <p className="sbr-muted">{b.relation === 'owner' ? 'You own the trademark' : `Authorised by ${b.holderName}`} · sent {when(b.createdAt)}</p>
              {b.status === 'approved' && <p className="sbr-ok">You can choose “{b.name}” as the Brand when you add or edit a product.</p>}
              {b.reviewNote && ['rejected', 'revoked'].includes(b.status) && <p className="sbr-error">Reason: {b.reviewNote}</p>}
              <div className="sbr-actions">
                {b.status === 'pending' && <button type="button" className="sbr-btn is-outline" disabled={Boolean(busyId)} onClick={() => withdraw(b)}>{busyId === b._id ? 'Withdrawing…' : 'Withdraw'}</button>}
                {['rejected', 'revoked', 'withdrawn'].includes(b.status) && <button type="button" className="sbr-btn is-outline" onClick={() => setRegistering({ name: b.name })}>Register again</button>}
              </div>
            </article>
          );
        })}
      </div>

      {registering && <RegisterBrandModal initialName={registering.name} onClose={() => setRegistering(null)} onSent={() => { setRegistering(null); load(); }} />}
    </section>
  );
}
