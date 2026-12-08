import React, { useState } from 'react';
import { adminGetBlob, adminPost, qs } from '../../../utils/adminApi';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { useAdminAccess } from '../context/AdminAccessContext';
import { canDo } from '../utils/adminAccess';
import { Badge, Btn, CardHead, Refused, Table, day, useLoad } from './accessUi';
import { Drawer } from './FbbTab';
import './FbbTab.css';

// Seller brand registrations (backend services/sellerBrand.service.js). A seller with a registered (®) or applied (TM)
// trademark — or an authorised reseller with the owner's letter — asks to sell under that brand. Approving makes the
// brand exclusive: only sellers with an approved registration can choose it as a product's Brand.

const STATUS = [
  ['pending', 'Waiting for review', 'is-warn'],
  ['approved', 'Approved', 'is-good'],
  ['rejected', 'Rejected', 'is-bad'],
  ['revoked', 'Revoked', 'is-bad'],
  ['withdrawn', 'Withdrawn', ''],
  ['all', 'All', 'is-info'],
];
const TONE = Object.fromEntries(STATUS.map(([k, , t]) => [k, t]));
const LABEL = Object.fromEntries(STATUS.map(([k, l]) => [k, l]));
const kb = (n) => (n ? `${Math.max(1, Math.round(n / 1024))} KB` : '');

export default function SellerBrandsTab() {
  const ui = useFeedback();
  const access = useAdminAccess();
  const canDecide = canDo(access, 'sellers.approve');
  const [status, setStatus] = useState('pending');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(null);
  const list = useLoad(`/sellers/brands${qs({ status, search: query })}`);
  const rows = list.data?.rows || [];
  const counts = list.data?.counts || {};

  const viewDocument = async (brand, kind) => {
    const tab = window.open('', '_blank');
    try {
      const { blob } = await adminGetBlob(`/sellers/brands/${brand._id}/documents/${kind}`);
      const url = URL.createObjectURL(blob);
      if (tab) tab.location.href = url; else window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      tab?.close();
      ui.notify(e.message || 'Could not open the document.', { type: 'error' });
    }
  };

  const decide = async (brand, decision) => {
    const done = () => { setOpen(null); list.reload(); };
    if (decision === 'approve') {
      const clash = brand.alsoApprovedFor?.length ? ` Note: “${brand.name}” is already approved for ${brand.alsoApprovedFor.join(', ')}.` : '';
      const yes = await ui.ask({ title: `Approve “${brand.name}”?`, message: `${brand.seller?.name || 'The seller'} can then choose this brand on their products, and other sellers cannot (unless they are approved for it too).${clash}`, confirmLabel: 'Approve brand', cancelLabel: 'Not now' });
      if (!yes) return;
      try { await adminPost(`/sellers/brands/${brand._id}/decision`, { decision }); ui.notify('Brand approved; the seller has been notified.', { type: 'success' }); done(); }
      catch (e) { ui.notify(e.message, { type: 'error' }); }
      return;
    }
    const revoke = decision === 'revoke';
    const result = await ui.collect(revoke
      ? `${brand.seller?.name || 'The seller'} can no longer choose “${brand.name}” on new or edited products. Products already listed keep their brand name. The reason is sent to the seller.`
      : 'The seller sees this reason and can correct the details and register again.', {
      title: revoke ? `Revoke “${brand.name}”?` : `Reject “${brand.name}”?`, inputLabel: 'Reason for the seller', required: true, minLength: 5, destructive: true,
      confirmLabel: revoke ? 'Revoke brand' : 'Reject', cancelLabel: 'Cancel',
      placeholder: revoke ? 'e.g. The trademark registration has lapsed' : 'e.g. The certificate is for a different name',
      action: async (note) => { await adminPost(`/sellers/brands/${brand._id}/decision`, { decision, note }); },
    });
    if (result === null || result === false) return;
    ui.notify(revoke ? 'Brand revoked; the seller has been notified.' : 'Registration rejected; the seller has been notified.', { type: 'success' });
    done();
  };

  const actions = (b) => (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      <Btn onClick={() => setOpen(b)}>View</Btn>
      {canDecide && b.status === 'pending' && <Btn primary onClick={() => decide(b, 'approve')}>Approve</Btn>}
      {canDecide && b.status === 'pending' && <Btn onClick={() => decide(b, 'reject')}>Reject</Btn>}
      {canDecide && b.status === 'approved' && <Btn onClick={() => decide(b, 'revoke')}>Revoke</Btn>}
    </div>
  );

  return (
    <div className="fbb-ws">
      <div className="fbb-ws-head">
        <h2 className="fbb-ws-title">Brand registrations</h2>
        <p className="fbb-ws-subtitle">Sellers with a trademark — registered (®) or applied for (TM) — ask to sell under their own brand. Check the document matches the brand name and the holder, then approve. Approved brands are exclusive: only approved sellers can pick them. Sellers without a trademark use “Generic / Unbranded”.</p>
      </div>
      <nav aria-label="Brand registration status" className="fbb-tabs">
        {STATUS.map(([id, label]) => (
          <button key={id} type="button" aria-current={status === id ? 'page' : undefined} className={`fbb-tab${status === id ? ' is-active' : ''}`} onClick={() => setStatus(id)}>
            {label}{id !== 'all' && counts[id] ? ` (${counts[id]})` : ''}
          </button>
        ))}
      </nav>
      <section className="fbb-card">
        <CardHead title={LABEL[status]}>
          {status === 'pending' ? 'Oldest requests are listed last; open one to see its documents.' : 'Registrations in this state.'}
        </CardHead>
        <form className="access-filters" onSubmit={(e) => { e.preventDefault(); setQuery(search.trim()); }}>
          <input type="search" placeholder="Search brand name" value={search} maxLength={60} onChange={(e) => setSearch(e.target.value)} aria-label="Search brand name" />
          <Btn type="submit">Search</Btn>
          {query && <Btn onClick={() => { setSearch(''); setQuery(''); }}>Clear</Btn>}
        </form>
        <Refused error={list.error} />
        {!list.data && !list.error ? <p className="fbb-empty">Loading…</p> : (
          <Table rows={rows} empty="No brand registrations here." columns={[
            ['Brand', (b) => <><strong>{b.name}</strong>{b.alsoApprovedFor?.length ? <div className="fbb-field-hint">Also approved for: {b.alsoApprovedFor.join(', ')}</div> : null}</>],
            ['Seller', (b) => b.seller?.name || '—'],
            ['Trademark', (b) => <>{b.trademarkStatus === 'registered' ? 'Registered ®' : 'Applied (TM)'}<div className="fbb-field-hint">No. {b.trademarkNumber}{b.trademarkClass ? ` · Class ${b.trademarkClass}` : ''}</div></>],
            ['Relation', (b) => (b.relation === 'owner' ? 'Owner' : 'Authorised reseller')],
            ['Sent', (b) => day(b.createdAt)],
            ['Status', (b) => <Badge tone={TONE[b.status] || 'is-info'}>{LABEL[b.status] || b.status}</Badge>],
            ['', actions],
          ]} />
        )}
      </section>

      {open && (
        <Drawer title={open.name} subtitle={`${open.seller?.name || 'Seller'} · ${LABEL[open.status] || open.status}`} onClose={() => setOpen(null)}>
          <div className="fbb-form-panel" style={{ display: 'grid', gap: 12 }}>
            {open.alsoApprovedFor?.length ? <p className="fbb-field-hint" style={{ color: '#b45309' }}>Already approved for: {open.alsoApprovedFor.join(', ')}. Approve another seller only if the owner authorised them.</p> : null}
            <dl className="sbr-admin-dl" style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, max-content) 1fr', gap: '6px 14px', margin: 0, fontSize: 13 }}>
              <dt>Relation</dt><dd style={{ margin: 0 }}>{open.relation === 'owner' ? 'Owns the trademark' : 'Authorised by the owner (reseller)'}</dd>
              <dt>Trademark</dt><dd style={{ margin: 0 }}>{open.trademarkStatus === 'registered' ? 'Registered ®' : 'Applied for (TM)'} · No. {open.trademarkNumber}{open.trademarkClass ? ` · Class ${open.trademarkClass}` : ''}</dd>
              <dt>Holder on document</dt><dd style={{ margin: 0 }}>{open.holderName}</dd>
              <dt>Sent</dt><dd style={{ margin: 0 }}>{day(open.createdAt)}</dd>
              {open.note ? <><dt>Seller’s note</dt><dd style={{ margin: 0 }}>{open.note}</dd></> : null}
              {open.reviewNote ? <><dt>Review reason</dt><dd style={{ margin: 0 }}>{open.reviewNote}</dd></> : null}
              {open.reviewedAt ? <><dt>Reviewed</dt><dd style={{ margin: 0 }}>{day(open.reviewedAt)}{open.reviewedBy?.name ? ` by ${open.reviewedBy.name}` : ''}</dd></> : null}
            </dl>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {open.documents?.proof && <Btn onClick={() => viewDocument(open, 'proof')}>Open {open.trademarkStatus === 'applied' ? 'application receipt' : 'certificate'} {kb(open.documents.proof.sizeBytes) && `(${kb(open.documents.proof.sizeBytes)})`}</Btn>}
              {open.documents?.authorisation && <Btn onClick={() => viewDocument(open, 'authorisation')}>Open authorisation letter</Btn>}
            </div>
            {canDecide && ['pending', 'approved'].includes(open.status) && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', borderTop: '1px solid #e2e8f0', paddingTop: 12 }}>
                {open.status === 'pending' && <Btn primary onClick={() => decide(open, 'approve')}>Approve brand</Btn>}
                {open.status === 'pending' && <Btn onClick={() => decide(open, 'reject')}>Reject</Btn>}
                {open.status === 'approved' && <Btn onClick={() => decide(open, 'revoke')}>Revoke</Btn>}
              </div>
            )}
          </div>
        </Drawer>
      )}
    </div>
  );
}
