import React, { useCallback, useEffect, useState } from 'react';
import { adminGet, adminPost, qs } from '../../../utils/adminApi';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { formatDate } from '../../../utils/dateFormat';

/**
 * Riders' vehicle and driver documents (RC, insurance, permit, fitness, PUC, licence classes, admin-added types).
 * Admin → Delivery → Vehicle documents: a review queue. RiderVehicleDocumentsPanel shows one rider's documents on
 * the rider page. Rules: backend services/vehicleCompliance.service.js. While checks are in warning mode, problems
 * are shown but no work is held back.
 */
const box = { border: '1px solid #e2e8f0', borderRadius: 10, padding: 14, background: '#fff' };
const muted = { fontSize: 12, color: '#64748b' };
const btn = (tone) => ({ padding: '7px 12px', borderRadius: 8, border: 'none', fontWeight: 700, fontSize: 12, cursor: 'pointer',
  background: tone === 'danger' ? '#fee2e2' : tone === 'plain' ? '#f1f5f9' : '#0f766e', color: tone === 'danger' ? '#b91c1c' : tone === 'plain' ? '#0f172a' : '#fff' });
const day = (d) => formatDate(d);
const STATUS = { all: ['All', '#334155', '#f1f5f9'], pending: ['Waiting for review', '#92400e', '#fef3c7'], approved: ['Approved', '#065f46', '#d1fae5'], rejected: ['Rejected', '#991b1b', '#fee2e2'] };
const Badge = ({ status }) => { const [t, c, b] = STATUS[status] || [status, '#334155', '#f1f5f9']; return <span style={{ fontSize: 11, fontWeight: 700, color: c, background: b, padding: '2px 8px', borderRadius: 999, whiteSpace: 'nowrap', flexShrink: 0 }}>{t}</span>; };
const HISTORY = { submitted: 'Uploaded by rider', approved: 'Approved', rejected: 'Rejected', registration_status: 'Registration status changed', revoked: 'Approval withdrawn', expiry_corrected: 'Expiry corrected', expiring_alert: 'Expiry reminder sent', expired_alert: 'Expired alert sent' };

/** Approve / reject / revoke / RC status for one document. Returns true when something changed. */
function useReview(onDone) {
  const ui = useFeedback();
  const [busy, setBusy] = useState(false);
  const run = async (doc, action) => {
    const body = { action };
    if (action === 'approve') {
      if (doc.code === 'rc') {
        const status = await ui.collect('Registration status you found on VAHAN / the RTO record: type valid, suspended or cancelled. Only "valid" lets the rider work once checks block.', { title: 'Approve RC', confirmLabel: 'Approve', placeholder: 'valid' });
        if (!status) return;
        body.registrationStatus = String(status).trim().toLowerCase();
        const payload = await ui.collect('Payload on the RC in kg (optional, leave blank if not shown).', { title: 'RC payload', confirmLabel: 'Save', required: false });
        if (payload) body.payloadKg = Number(payload);
      } else if (!await ui.ask({ title: `Approve ${doc.name}?`, message: 'Approve only after checking the photo matches the number, expiry date and the rider\'s vehicle.', confirmLabel: 'Approve' })) return;
    } else if (action === 'registration_status') {
      const status = await ui.collect('New registration status: valid, suspended or cancelled.', { title: 'Change RC status', confirmLabel: 'Next' });
      if (!status) return;
      body.registrationStatus = String(status).trim().toLowerCase();
      body.reason = await ui.collect('Where did you check it? (kept in the history)', { title: 'Note', confirmLabel: 'Save' });
      if (!body.reason) return;
    } else {
      body.reason = await ui.collect(action === 'reject' ? 'Why is this document not accepted? The rider will see this.' : 'Why is the approval withdrawn? The rider will see this.', { title: action === 'reject' ? `Reject ${doc.name}?` : `Withdraw approval of ${doc.name}?`, confirmLabel: action === 'reject' ? 'Reject' : 'Withdraw', destructive: true });
      if (!body.reason) return;
    }
    setBusy(true);
    try { const { message } = await adminPost(`/delivery-partners/vehicle-documents/${doc._id}/review`, body); ui.notify(message || 'Saved'); onDone?.(); }
    catch (e) { ui.notify(e.message || 'Could not save', { type: 'error' }); }
    finally { setBusy(false); }
  };
  return [run, busy];
}

function DocumentCard({ doc, onReview, busy, showHistory }) {
  const s = doc.submission, a = doc.approved;
  const meta = (m) => [m?.registrationStatus && `RC status: ${m.registrationStatus}`, m?.payloadKg && `payload ${m.payloadKg} kg`, m?.classes?.length && `classes: ${m.classes.join(', ')}`].filter(Boolean).join(' · ');
  return <div style={{ ...box, display: 'grid', gap: 6 }}>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><strong>{doc.name}</strong>{s && <Badge status={s.status} />}{a?.expired && <span style={{ ...muted, color: '#b91c1c', fontWeight: 700 }}>Approved copy expired</span>}</div>
    {s && <div style={muted}>Latest upload: {[s.number && `No. ${s.number}`, s.expiryDate && `expires ${day(s.expiryDate)}`, s.vehicleNo && `vehicle ${s.vehicleNo}`, meta(s.meta), `sent ${day(s.submittedAt)}`].filter(Boolean).join(' · ')}{s.rejectionReason ? ` · reason: ${s.rejectionReason}` : ''}</div>}
    {s?.fileUrl && <a href={s.fileUrl} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>Open uploaded file</a>}
    {a && <div style={muted}>In force: {[a.number && `No. ${a.number}`, a.expiryDate && `valid to ${day(a.expiryDate)}`, a.vehicleNo && `vehicle ${a.vehicleNo}`, meta(a.meta), `approved by ${a.approvedByName || 'admin'} on ${day(a.approvedAt)}`].filter(Boolean).join(' · ')}</div>}
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {s?.status === 'pending' && <><button type="button" style={btn()} disabled={busy} onClick={() => onReview(doc, 'approve')}>Approve</button><button type="button" style={btn('danger')} disabled={busy} onClick={() => onReview(doc, 'reject')}>Reject</button></>}
      {a && doc.code === 'rc' && <button type="button" style={btn('plain')} disabled={busy} onClick={() => onReview(doc, 'registration_status')}>Change RC status</button>}
      {a && <button type="button" style={btn('danger')} disabled={busy} onClick={() => onReview(doc, 'revoke')}>Withdraw approval</button>}
    </div>
    {showHistory && doc.history?.length > 0 && <details><summary style={{ ...muted, cursor: 'pointer' }}>History ({doc.history.length})</summary>
      <ul style={{ margin: '6px 0 0', paddingLeft: 18, ...muted }}>{doc.history.map((h, i) => <li key={i}>{day(h.at)} · {HISTORY[h.action] || h.action}{h.byName ? ` by ${h.byName}` : h.byType === 'system' ? ' (automatic)' : ''}{h.note ? ` · ${h.note}` : ''}</li>)}</ul></details>}
  </div>;
}

/** One rider's documents and whether they qualify for shop orders and each parcel vehicle (rider page). */
export function RiderVehicleDocumentsPanel({ riderId }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(() => { adminGet(`/delivery-partners/${riderId}/vehicle-documents`).then((r) => { setView(r.data); setError(''); }).catch((e) => setError(e.message)); }, [riderId]);
  useEffect(() => { if (riderId) load(); }, [riderId, load]);
  const [review, busy] = useReview(load);
  if (error) return <div style={box}><strong>Vehicle documents</strong><p style={muted}>{error}</p></div>;
  if (!view) return null;
  const uploaded = new Set(view.documents.map((d) => d.code));
  const missing = view.documentTypes.filter((t) => t.required && !uploaded.has(t.code) && t.code !== 'licence');
  return <div style={{ ...box, display: 'grid', gap: 10, gridColumn: '1 / -1' }}>
    <div><strong>Vehicle documents</strong>{!view.enforced && <span style={{ ...muted, marginLeft: 8 }}>Warning mode: problems are shown, no work is held back.</span>}</div>
    <div style={{ display: 'grid', gap: 4 }}>{view.vehicles.map((v) => <div key={v.id} style={{ fontSize: 13 }}>{v.eligible ? '✅' : '⚠️'} <strong>{v.name}</strong>{v.eligible ? ': all documents in order' : `: ${(v.problems || []).map((p) => p.message).join(' ')}`}</div>)}</div>
    {missing.length > 0 && <div style={muted}>Not uploaded yet: {missing.map((t) => t.name).join(', ')}</div>}
    {view.documents.map((d) => <DocumentCard key={d._id} doc={d} onReview={review} busy={busy} showHistory />)}
  </div>;
}

export default function VehicleDocumentsTab() {
  const [status, setStatus] = useState('all');
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ rows: [], total: 0, limit: 20, counts: null });
  const [error, setError] = useState('');
  const load = useCallback(() => {
    adminGet(`/delivery-partners/vehicle-documents${qs({ status, page, limit: 20 })}`)
      .then((r) => { setData({ rows: r.data || [], total: r.meta?.total || 0, limit: r.meta?.limit || 20, counts: r.meta?.counts || null }); setError(''); })
      .catch((e) => setError(e.message));
  }, [status, page]);
  useEffect(() => { load(); }, [load]);
  const [review, busy] = useReview(load);
  const pages = Math.max(1, Math.ceil(data.total / data.limit));
  return <div style={{ padding: 'clamp(12px, 3vw, 20px)', display: 'grid', gap: 14 }}>
    <div><h2 style={{ margin: 0 }}>Vehicle documents</h2><p style={muted}>RC, insurance, permit, fitness, PUC and licence classes uploaded by riders. Check each file against the number, expiry date and the rider's vehicle number before approving. For an RC, record the registration status you found on VAHAN or with the RTO. Checks are in warning mode for now: problems are shown to riders and admins, but no orders are held back.</p></div>
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{['all', 'pending', 'approved', 'rejected'].map((s) => <button key={s} type="button" style={btn(status === s ? undefined : 'plain')} onClick={() => { setStatus(s); setPage(1); }}>{STATUS[s][0]}{data.counts && Number.isFinite(data.counts[s]) ? ` (${data.counts[s]})` : ''}</button>)}</div>
    {error && <p role="alert" style={{ color: '#b91c1c' }}>{error}</p>}
    {!error && data.rows.length === 0 && <p style={muted}>{status === 'pending' ? 'Nothing waiting for review.' : status === 'all' ? 'No vehicle documents uploaded yet.' : 'No documents.'}</p>}
    {data.rows.map((d) => <div key={d._id} style={{ display: 'grid', gap: 4 }}>
      <div style={{ fontSize: 13 }}><strong>{d.partner?.name || 'Rider'}</strong> · {d.partner?.phone || '—'} · {d.partner?.vehicleType || '—'} {d.partner?.vehicleNo || ''}</div>
      <DocumentCard doc={d} onReview={review} busy={busy} />
    </div>)}
    {pages > 1 && <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><button type="button" style={btn('plain')} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span style={muted}>Page {page} of {pages}</span><button type="button" style={btn('plain')} disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>}
  </div>;
}
