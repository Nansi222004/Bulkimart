import ModuleRecycleBinView from './ModuleRecycleBinView';
import React, { useEffect, useState } from 'react';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { useAdmin } from '../context/AdminContext';
import { useAdminAccess } from '../context/AdminAccessContext';
import { canDo } from '../utils/adminAccess';
import { SellerDetailModal } from './SellerDetailModal';
import { formatDate } from '../../../utils/dateFormat';

/** Backend statuses are lowercase; the filter dropdown uses Title Case labels. */
const STATUS_OPTIONS = [
  { value: 'all', label: 'All Statuses' },
  { value: 'pending', label: 'Pending Review' },
  { value: 'under_review', label: 'Under Review' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'incomplete', label: 'Incomplete' },
];

const prettyStatus = (s) => (s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const fmtDate = (d) => (d ? formatDate(d) : '—');

const Row = ({ label, value, mono }) => (
  <div className="admin-item-row">
    <span className="admin-item-label">{label}</span>
    <span className="admin-item-value" style={mono ? { fontFamily: 'monospace' } : undefined}>
      {value || '—'}
    </span>
  </div>
);

const Section = ({ title, children }) => (
  <div style={{ backgroundColor: 'var(--admin-bg-sidebar)', padding: 12, borderRadius: 10, border: '1px solid var(--admin-border-color)' }}>
    <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--admin-text-secondary)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: 0.5 }}>
      {title}
    </div>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{children}</div>
  </div>
);

/** Renders an uploaded KYC/bank/legal file. Images preview inline; PDFs get a link. */
const DocumentCard = ({ doc }) => {
  const isPdf = /\.pdf($|\?)/i.test(doc.url);
  return (
    <div style={{ border: '1px solid var(--admin-border-color)', borderRadius: 8, overflow: 'hidden', background: 'var(--admin-bg-card, #1e293b)' }}>
      <div style={{ padding: '6px 8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 10, fontWeight: 800 }}>{doc.label}</span>
        <span style={{ fontSize: 9, opacity: 0.7 }}>{doc.category}</span>
      </div>
      {isPdf ? (
        <div style={{ padding: 16, textAlign: 'center', fontSize: 11 }}>📄 PDF document</div>
      ) : (
        <img
          src={doc.url}
          alt={doc.label}
          style={{ width: '100%', height: 120, objectFit: 'cover', display: 'block', background: '#0f172a' }}
          onError={(e) => { e.currentTarget.style.display = 'none'; }}
        />
      )}
      <a
        href={doc.url}
        target="_blank"
        rel="noopener noreferrer"
        style={{ display: 'block', textAlign: 'center', padding: '6px 0', fontSize: 10, fontWeight: 800, color: 'var(--admin-primary)', textDecoration: 'none', borderTop: '1px solid var(--admin-border-color)' }}
      >
        Open full size ↗
      </a>
    </div>
  );
};

export const SellersTab = ({ defaultStatusFilter = 'all' }) => {
  const ui = useFeedback();
  const {
    sellers, sellersLoading, sellersError,
    sellerPagination,
    adminSearchRequest,
    sellerDetail, sellerDetailLoading, fetchSellerDetail, setSellerDetail,
    fetchSellers, fetchSellerCounts,
    sellerStatusFilter, setSellerStatusFilter,
    approveSeller, rejectSeller, suspendSeller, setSellerRadius,
    removeSellerAccount,
  } = useAdmin();
  const access = useAdminAccess();
  const canApproveSeller = canDo(access, 'sellers.approve');
  const canDeleteSeller = canDo(access, 'sellers.delete');

  // Bug #205: use LOCAL search so each seller module tab has its own isolated filter.
  // The global searchQuery is intentionally NOT used here so switching from
  // "Approved Vendors" to "Pending Approval" does not carry the search forward.
  const [localSearch, setLocalSearch] = useState('');
  const [page, setPage] = useState(1);

  // The sidebar passes the status for the tab that was clicked.
  // Reset local search whenever the tab changes (Bug #205).
  useEffect(() => {
    setSellerStatusFilter(defaultStatusFilter);
    setLocalSearch('');
    setPage(1);
  }, [defaultStatusFilter, setSellerStatusFilter]);

  useEffect(() => {
    if (adminSearchRequest?.tab !== 'vendor-dashboard') return;
    setLocalSearch(adminSearchRequest.query || '');
    setPage(1);
  }, [adminSearchRequest?.id, adminSearchRequest?.tab]);

  // Debounced refetch whenever the tab or the search box changes.
  useEffect(() => {
    const t = setTimeout(() => {
      fetchSellers(sellerStatusFilter, localSearch, page);
      fetchSellerCounts();
    }, localSearch ? 300 : 0);
    return () => clearTimeout(t);
  }, [sellerStatusFilter, localSearch, page, fetchSellers, fetchSellerCounts]);

  const d = sellerDetail;

  useEffect(() => {
    if (!d?._id) return;
    const refreshDetail = () => fetchSellerDetail(d._id);
    window.addEventListener('focus', refreshDetail);
    return () => window.removeEventListener('focus', refreshDetail);
  }, [d?._id, fetchSellerDetail]);

  const [radiusInput, setRadiusInput] = useState('');
  useEffect(() => {
    setRadiusInput(d?.serviceRadiusKm !== undefined && d?.serviceRadiusKm !== null ? String(d.serviceRadiusKm) : '');
  }, [d?._id, d?.serviceRadiusKm]);

  return (
    <ModuleRecycleBinView module="sellers" label="Sellers">
      {/* Action Row */}
      <div className="admin-action-row">
        <div className="admin-search-wrapper">
          <input
            type="text"
            className="admin-search-input"
            placeholder="Search by business name, store or city..."
            value={localSearch}
            onChange={(e) => { setLocalSearch(e.target.value); setPage(1); }}
          />
        </div>
        <select
          className="admin-filter-select"
          value={sellerStatusFilter}
          onChange={(e) => { setSellerStatusFilter(e.target.value); setPage(1); }}
        >
          {STATUS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>

      {/* Sellers List */}
      <div className="admin-list-container">
        {sellersLoading && (
          <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--admin-text-muted)' }}>
            Loading vendors…
          </div>
        )}

        {!sellersLoading && sellersError && (
          <div style={{ textAlign: 'center', padding: '32px 16px', color: 'var(--admin-danger, #ef4444)' }}>
            <div style={{ fontWeight: 800, marginBottom: 6 }}>Could not load vendors</div>
            <div style={{ fontSize: 12, opacity: 0.8 }}>{sellersError}</div>
            <button
              className="admin-btn-sm details"
              style={{ marginTop: 12 }}
              onClick={() => fetchSellers(sellerStatusFilter, localSearch, page)}
            >
              Retry
            </button>
          </div>
        )}

        {!sellersLoading && !sellersError && sellers.length === 0 && (
          <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--admin-text-muted)' }}>
            No vendors found matching the selected filter criteria.
          </div>
        )}

        {!sellersLoading && !sellersError && sellers.map((seller) => (
            <div
              key={seller._id}
              className="admin-item-card"
            >
              <div className="admin-item-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <h3 className="admin-item-title" style={{ margin: 0 }}>{seller.storeName || seller.businessName}</h3>
                </div>
                <span className={`admin-status-pill ${seller.status}`}>{prettyStatus(seller.status)}</span>
              </div>

              <div className="admin-item-body">
                <Row label="Business Name" value={seller.businessName} />
                <Row label="Owner" value={seller.holderName} />
                <Row label="Login Phone" value={seller.phone} mono />
                <Row label="Location" value={[seller.city, seller.state].filter(Boolean).join(', ')} />
                <Row label="Channels" value={(seller.salesChannels || ['ecommerce']).map((channel) => channel === 'grocery' ? 'Quick Commerce' : channel === 'ecommerce' ? 'E-Commerce' : channel === 'wholesale' ? 'Wholesale' : channel).join(' · ')} />
                {['pending', 'approved', 'rejected', 'suspended'].includes(seller.wholesaleChannel?.status) && (
                  <Row label="Wholesale Request" value={prettyStatus(seller.wholesaleChannel.status)} />
                )}
                <Row label="Submitted" value={fmtDate(seller.submittedAt)} />
                {seller.status === 'rejected' && seller.rejectionReason && (
                  <Row label="Reason" value={seller.rejectionReason} />
                )}
              </div>

              <div className="admin-item-actions">
                {canApproveSeller && (seller.status === 'pending' || seller.status === 'under_review') && (
                  <>
                    <button className="admin-btn-sm approve" onClick={() => approveSeller(seller._id)}>Approve</button>
                    <button className="admin-btn-sm reject" onClick={() => rejectSeller(seller._id)}>Reject</button>
                  </>
                )}
                {canApproveSeller && seller.status === 'approved' && (
                  <button className="admin-btn-sm reject" onClick={() => suspendSeller(seller._id)}>Suspend</button>
                )}
                <button className="admin-btn-sm details" onClick={() => fetchSellerDetail(seller._id)}>View Detail</button>
                {canDeleteSeller && (
                <button
                  className="admin-btn-sm reject"
                  onClick={() => {
                    ui.perform(
                      `Remove vendor account for "${seller.storeName || seller.businessName}"? If it has no active references it will be permanently deleted. If historical records exist it will be deactivated. Active orders, returns, or pending payouts will block deletion.`,
                      async () => {
                        await removeSellerAccount(seller._id);
                      }
                    );
                  }}
                >
                  Delete
                </button>
                )}
              </div>
            </div>
          ))}
      </div>

      {!sellersError && (sellerPagination?.pages || 0) > 1 && <div className="admin-action-row" style={{ justifyContent: 'center' }}>
        <button className="admin-btn-sm details" disabled={sellersLoading || page <= 1} onClick={() => setPage(value => value - 1)}>Previous</button>
        <span>Page {page} of {sellerPagination.pages} · {sellerPagination.total} vendors</span>
        <button className="admin-btn-sm details" disabled={sellersLoading || page >= sellerPagination.pages} onClick={() => setPage(value => value + 1)}>Next</button>
      </div>}

      {/* ================= FULL REGISTRATION DOSSIER ================= */}
      {(sellerDetailLoading || d) && (
        <SellerDetailModal
          seller={d}
          loading={sellerDetailLoading}
          onClose={() => setSellerDetail(null)}
          onRefresh={() => fetchSellerDetail(d._id)}
        />
      )}
    </ModuleRecycleBinView>
  );
};

export default SellersTab;
