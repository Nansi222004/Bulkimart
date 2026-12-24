import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import React, { useEffect, useState, useCallback } from 'react';
import ModuleRecycleBinView from './ModuleRecycleBinView';
import { useAdmin } from '../context/AdminContext';
import { adminGet } from '../../../utils/adminApi';
import { productView } from '../utils/productView';
import { formatDateTime } from '../../../utils/dateFormat';

/**
 * Catalogue moderation — live from GET /api/admin/products.
 *
 * Not an approval queue. Products go live the moment a seller publishes them,
 * by deliberate decision, so nothing here is waiting on an admin. What an admin
 * does have is the power to take a listing down, and to promote one.
 *
 * The previous version presented every product as two listings side by side, a
 * "Quick Commerce" one and an "E-Commerce" one, each with its own price, stock
 * and Approve button. A product belongs to exactly one storefront — that layout
 * described a data model the backend never had.
 */
const STATUS_TABS = [
  { label: 'Pending review', value: 'pending' },
  { label: 'Live', value: 'approved' },
  { label: 'Taken down', value: 'rejected' },
  { label: 'All', value: 'all' },
];

const CHANNEL_TABS = [
  { label: 'All storefronts', value: '' },
  { label: 'E-Commerce', value: 'ecommerce' },
  { label: 'Quick Commerce', value: 'grocery' },
];

const CHANNEL_LABEL = { ecommerce: 'E-Commerce', grocery: 'Quick Commerce' };

const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const fileSize = (bytes) => {
  const value = Number(bytes || 0);
  if (!value) return '—';
  if (value < 1024 * 1024) return `${Math.ceil(value / 1024)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
};

export const ProductsTab = ({ detailPage = false }) => {
  const ui = useFeedback();
  const {
    products,
    productsLoading,
    productsError,
    productsPagination,
    adminSearchRequest, setAdminSearchRequest,
    setProductFilters,
    fetchAdminProducts,
    restoreProduct,
    takeDownProduct,
    toggleProductFeatured,
    removeProduct,
    selectedProduct,
    setSelectedProduct, productRoute, productRevision, openAdminProduct, closeAdminProduct, productFilters,
  } = useAdmin();

  const [search, setSearch] = useState(productFilters?.search || '');
  const [status, setStatus] = useState(productFilters?.status || 'approved');
  const [channel, setChannel] = useState(productFilters?.type || '');
  const [page, setPage] = useState(1);
  useEffect(() => {
    if (adminSearchRequest?.tab !== 'products') return;
    setSearch(adminSearchRequest.query || '');
    setPage(1);
    setAdminSearchRequest(null); // used once: opening this list later starts unfiltered
  }, [adminSearchRequest?.id, adminSearchRequest?.tab]);
  const [deletingProductId, setDeletingProductId] = useState(null);
  const [detailError, setDetailError] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailRetry, setDetailRetry] = useState(0);
  useEffect(() => {
    if (!detailPage || !productRoute) return;
    const controller = new AbortController(); let active = true;
    setDetailLoading(true); setDetailError(''); setSelectedProduct(null);
    adminGet('/products/' + encodeURIComponent(productRoute), { signal: controller.signal }).then(body => {
      if (active) setSelectedProduct(productView(body.data));
    }).catch(error => { if (active) setDetailError(error.message || 'Product unavailable. Retry.'); })
      .finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [detailPage, productRoute, productRevision, detailRetry]);
  const confirmDeleteProduct = async (product) => {
    if (!product || deletingProductId) return;
    return ui.perform(`Delete product "${product.name}"? It will be removed from every storefront and cannot be restored from the admin panel. Existing order and financial history will be preserved.`, async () => {
    setDeletingProductId(product.id);
    const removed = await removeProduct(product.id);
    if (removed && detailPage) closeAdminProduct();
    setDeletingProductId(null);
    return removed;

});
};

  const load = useCallback(() => {
    const filters = { status, type: channel, search };
    setProductFilters(filters);
    fetchAdminProducts(filters, page);
  }, [status, channel, search, page, fetchAdminProducts, setProductFilters]);

  // Debounced, because the search runs on the server rather than over a local
  // array — one request per keystroke otherwise.
  useEffect(() => {
    if (detailPage) return;
    const id = setTimeout(load, search ? 350 : 0);
    return () => clearTimeout(id);
  }, [load, search]);

  return (
    <ModuleRecycleBinView module="products" label="Products">
      {!detailPage && <>
      <div className="admin-action-row">
        <div className="admin-search-wrapper">
          <input
            type="text"
            className="admin-search-input"
            placeholder="Search products by name..."
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          />
        </div>

        <select className="admin-filter-select" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          {STATUS_TABS.map((t) => (
            <option key={t.value} value={t.value}>{t.label}</option>
          ))}
        </select>

        <select className="admin-filter-select" value={channel} onChange={(e) => { setChannel(e.target.value); setPage(1); }}>
          {CHANNEL_TABS.map((t) => (
            <option key={t.value} value={t.value}>{t.label}</option>
          ))}
        </select>

        <button className="admin-btn-sm details inline" onClick={load} disabled={productsLoading}>
          {productsLoading ? 'Loading…' : '⟳ Refresh'}
        </button>
      </div>

      {!productsError && (productsPagination?.pages || 0) > 1 && <div className="admin-action-row" style={{ justifyContent: 'center' }}>
        <button className="admin-btn-sm details" disabled={productsLoading || page <= 1} onClick={() => setPage(value => value - 1)}>Previous</button>
        <span>Page {page} of {productsPagination.pages} · {productsPagination.total} products</span>
        <button className="admin-btn-sm details" disabled={productsLoading || page >= productsPagination.pages} onClick={() => setPage(value => value + 1)}>Next</button>
      </div>}

      <div className="admin-list-container">
        {productsLoading && products.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--admin-text-muted)' }}>
            Loading catalogue…
          </div>
        ) : productsError ? (
          <div style={{ textAlign: 'center', padding: '40px 0', color: '#b91c1c', fontWeight: 700 }}>
            {productsError}
          </div>
        ) : products.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--admin-text-muted)' }}>
            No products match this filter.
          </div>
        ) : (
          products.map((p) => (
            <div key={p.id} className="admin-item-card">
              <div className="admin-item-header">
                <h3 className="admin-item-title">{p.name}</h3>
                <span className={`admin-status-pill ${p.status === 'approved' && p.isActive ? 'approved' : p.status === 'rejected' ? 'rejected' : 'under-review'}`}>
                  {p.status === 'approved' ? (p.isActive ? 'Live' : 'Hidden') : p.status === 'rejected' ? 'Taken down' : p.status}
                </span>
              </div>

              <div className="admin-item-body">
                <div className="admin-item-row">
                  <span className="admin-item-label">Seller</span>
                  <span className="admin-item-value" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span>{p.sellerName}</span>
                  </span>
                </div>
                <div className="admin-item-row">
                  <span className="admin-item-label">Storefront</span>
                  <span className="admin-item-value">{p.fulfillmentType === 'digital' ? 'E-book · ' : ''}{CHANNEL_LABEL[p.channel] || p.channel}</span>
                </div>
                {p.fulfillmentType === 'digital' && <>
                  <div className="admin-item-row"><span className="admin-item-label">Author</span><span className="admin-item-value">{p.digital?.author || '—'}</span></div>
                  <div className="admin-item-row"><span className="admin-item-label">Language / file</span><span className="admin-item-value">{p.digital?.language || '—'} · {p.digital?.format?.toUpperCase() || 'PDF'} ({p.digital?.fileStatus || 'missing'})</span></div>
                </>}
                <div className="admin-item-row">
                  <span className="admin-item-label">Category</span>
                  <span className="admin-item-value">{p.category}</span>
                </div>
                <div className="admin-item-row">
                  <span className="admin-item-label">Price</span>
                  <span className="admin-item-value">
                    {money(p.price)}
                    {/* Only worth showing when there is an actual saving. */}
                    {p.mrp > p.price && (
                      <span style={{ color: '#94a3b8', textDecoration: 'line-through', marginLeft: 6 }}>
                        {money(p.mrp)}
                      </span>
                    )}
                  </span>
                </div>
                <div className="admin-item-row">
                  <span className="admin-item-label">{p.fulfillmentType === 'digital' ? 'Physical stock' : 'Stock'}</span>
                  <span
                    className="admin-item-value"
                    style={p.fulfillmentType !== 'digital' && p.stock === 0 ? { color: '#b91c1c', fontWeight: 800 } : undefined}
                  >
                    {p.fulfillmentType === 'digital' ? 'Not applicable' : p.stock === 0 ? 'Out of stock' : `${p.stock} ${p.unit || 'units'}`}
                  </span>
                </div>
                {p.isFeatured && (
                  <div className="admin-item-row">
                    <span className="admin-item-label">Placement</span>
                    <span className="admin-item-value" style={{ fontWeight: 800, color: '#7c3aed' }}>
                      Featured
                    </span>
                  </div>
                )}
                {p.status === 'rejected' && p.rejectionReason && (
                  <div className="admin-item-row">
                    <span className="admin-item-label">Reason</span>
                    <span className="admin-item-value" style={{ color: '#b91c1c' }}>{p.rejectionReason}</span>
                  </div>
                )}
                {p.status === 'pending' && p.resubmittedAt && (
                  // The seller changed a rejected listing and sent it back: show what they were asked to fix.
                  <div className="admin-item-row">
                    <span className="admin-item-label">Resubmitted</span>
                    <span className="admin-item-value" style={{ color: '#b45309' }}>{p.rejectionReason ? `Earlier rejected: ${p.rejectionReason}` : 'After a rejection'}</span>
                  </div>
                )}
              </div>

              <div className="admin-item-actions">
                <button className="admin-btn-sm details" onClick={() => openAdminProduct(p.id)}>
                  Details
                </button>
                <button
                  className="admin-btn-sm details"
                  style={{ background: '#fff', borderColor: '#fecaca', color: '#b91c1c' }}
                  onClick={() => confirmDeleteProduct(p)}
                  disabled={deletingProductId === p.id}
                >
                  {deletingProductId === p.id ? 'Deleting…' : 'Delete'}
                </button>
                {p.fulfillmentType !== 'digital' && p.status === 'approved' && p.isActive && (
                  <button
                    className="admin-btn-sm details"
                    onClick={() => toggleProductFeatured(p.id, !p.isFeatured)}
                    title="Show or remove this live product from featured storefront sections"
                  >
                    {p.isFeatured ? 'Unfeature' : 'Feature'}
                  </button>
                )}
                {p.status === 'pending' ? (
                  <>
                    <button
                      className="admin-btn-sm details"
                      style={{ background: '#dcfce7', color: '#166534' }}
                      onClick={() => restoreProduct(p.id, { pending: true })}
                    >
                      Approve
                    </button>
                    <button
                      className="admin-btn-sm details"
                      style={{ background: '#fee2e2', color: '#b91c1c' }}
                      onClick={() => takeDownProduct(p.id, undefined, { pending: true })}
                    >
                      Reject
                    </button>
                  </>
                ) : p.status === 'rejected' ? (
                  <button
                    className="admin-btn-sm details"
                    style={{ background: '#dcfce7', color: '#166534' }}
                    onClick={() => restoreProduct(p.id)}
                  >
                    Restore
                  </button>
                ) : (
                  <button
                    className="admin-btn-sm details"
                    style={{ background: '#fee2e2', color: '#b91c1c' }}
                    onClick={() => takeDownProduct(p.id)}
                  >
                    Take down
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      </>}
      {detailPage && <div className="admin-product-detail-page">
        <button type="button" className="admin-btn-sm details" onClick={closeAdminProduct}>← Back to Products</button>
        {detailLoading && <p role="status">Loading latest product…</p>}
        {detailError && <div role="alert">{detailError}<button type="button" onClick={() => setDetailRetry(value => value + 1)}>Retry product details</button></div>}
      </div>}
      {detailPage && selectedProduct && (
        <section className="admin-product-detail-page" aria-label="Product details">
          <div>
            <div className="admin-modal-header">
              <div>
                <h1 className="admin-modal-title">{selectedProduct.name}</h1>
                <span style={{ fontSize: 11, color: '#64748b', fontWeight: 700 }}>
                  {selectedProduct.sellerName} • {CHANNEL_LABEL[selectedProduct.channel] || selectedProduct.channel}
                </span>
              </div>

            </div>

            <div style={{ padding: '16px 0', display: 'flex', flexDirection: 'column', gap: 12 }}>
              {selectedProduct.image && (
                <img
                  src={selectedProduct.image}
                  alt={selectedProduct.name}
                  style={{ width: '100%', maxHeight: 200, objectFit: 'contain', borderRadius: 10, backgroundColor: '#f8fafc' }}
                />
              )}

              <div className="admin-item-row">
                <span className="admin-item-label">Seller</span>
                <span className="admin-item-value">{selectedProduct.sellerName}</span>
              </div>
              <div className="admin-item-row">
                <span className="admin-item-label">Listing type</span>
                <span className="admin-item-value">
                  {selectedProduct.fulfillmentType === 'digital' ? 'E-book' : 'Physical product'} · {CHANNEL_LABEL[selectedProduct.channel] || selectedProduct.channel}
                </span>
              </div>
              {selectedProduct.fulfillmentType === 'digital' && <>
                <div className="admin-item-row">
                  <span className="admin-item-label">Author</span>
                  <span className="admin-item-value">{selectedProduct.digital?.author || '—'}</span>
                </div>
                <div className="admin-item-row">
                  <span className="admin-item-label">Language</span>
                  <span className="admin-item-value">{selectedProduct.digital?.language || '—'}</span>
                </div>
                <div className="admin-item-row">
                  <span className="admin-item-label">Digital file</span>
                  <span className="admin-item-value">
                    {selectedProduct.digital?.format?.toUpperCase() || 'PDF'} · {selectedProduct.digital?.fileStatus || 'missing'} · {fileSize(selectedProduct.digital?.fileSizeBytes)}
                  </span>
                </div>
              </>}
              <div className="admin-item-row">
                <span className="admin-item-label">Price / MRP</span>
                <span className="admin-item-value">
                  {money(selectedProduct.price)} / {money(selectedProduct.mrp)}
                </span>
              </div>
              <div className="admin-item-row">
                <span className="admin-item-label">Stock</span>
                <span className="admin-item-value">
                  {selectedProduct.fulfillmentType === 'digital' ? 'Not applicable' : `${selectedProduct.stock} ${selectedProduct.unit || 'units'}`}
                </span>
              </div>
              <div className="admin-item-row">
                <span className="admin-item-label">Category</span>
                <span className="admin-item-value">{selectedProduct.category}</span>
              </div>
              <div className="admin-item-row">
                <span className="admin-item-label">Listed</span>
                <span className="admin-item-value">
                  {selectedProduct.createdAt
                    ? formatDateTime(selectedProduct.createdAt)
                    : '—'}
                </span>
              </div>
              {selectedProduct.raw?.easyReturns?.enabled ? (
                <div style={{ border: '1px solid #67e8f9', background: '#ecfeff', borderRadius: 10, padding: 10, margin: '8px 0' }}>
                  <strong>Easy Returns: offered</strong>
                  <p style={{ margin: '4px 0' }}>Extra charge: {money(selectedProduct.raw.easyReturns.extraCharge)} per unit · Window: {selectedProduct.raw.easyReturns.windowDays} days · No Easy Returns price = normal price</p>
                  <p style={{ margin: '4px 0' }}>{selectedProduct.raw.easyReturns.policyText}</p>
                  {selectedProduct.raw.easyReturns.conditions?.length ? <ul style={{ margin: '4px 0', paddingLeft: 18 }}>{selectedProduct.raw.easyReturns.conditions.map(c => <li key={c}>{c}</li>)}</ul> : null}
                </div>
              ) : selectedProduct.fulfillmentType !== 'digital' ? <p>Easy Returns: not offered</p> : null}
              <p>Status: {selectedProduct.status} · {selectedProduct.isActive ? 'Active' : 'Inactive'}</p>
              <p>SKU: {selectedProduct.raw?.sku || 'Not recorded'} · Updated: {selectedProduct.raw?.updatedAt ? formatDateTime(selectedProduct.raw.updatedAt) : 'Not recorded'}</p>
              {(selectedProduct.raw?.variants || []).map(variant => <article key={variant._id || variant.sku}><strong>{variant.name || variant.sku}</strong><p>SKU: {variant.sku} · Stock: {variant.stock} · Price: {money(variant.price)}</p></article>)}
              {selectedProduct.desc && (
                <div>
                  <div className="admin-item-label" style={{ marginBottom: 4 }}>Description</div>
                  <p style={{ margin: 0, fontSize: 12, color: '#475569', lineHeight: 1.6 }}>
                    {selectedProduct.desc}
                  </p>
                </div>
              )}
            </div>

            <div className="admin-product-modal-actions">
              <button
                className="admin-btn-sm details"
                style={{ background: '#fff', borderColor: '#fecaca', color: '#b91c1c' }}
                onClick={() => confirmDeleteProduct(selectedProduct)}
                disabled={deletingProductId === selectedProduct.id}
              >
                {deletingProductId === selectedProduct.id ? 'Deleting…' : 'Delete product'}
              </button>
              {selectedProduct.status === 'pending' ? (
                <>
                  <button
                    className="admin-btn-sm details"
                    style={{ background: '#fee2e2', color: '#b91c1c' }}
                    onClick={() => takeDownProduct(selectedProduct.id, undefined, { pending: true })}
                  >
                    Reject
                  </button>
                  <button
                    className="admin-btn-sm details admin-product-primary-action"
                    style={{ background: '#dcfce7', color: '#166534', flex: 1 }}
                    onClick={() => restoreProduct(selectedProduct.id, { pending: true })}
                  >
                    Approve listing
                  </button>
                </>
              ) : selectedProduct.status === 'rejected' ? (
                <button
                  className="admin-btn-sm details admin-product-primary-action"
                  style={{ background: '#dcfce7', color: '#166534', flex: 1 }}
                  onClick={() => restoreProduct(selectedProduct.id)}
                >
                  Put back on the storefront
                </button>
              ) : (
                <button
                  className="admin-btn-sm details admin-product-primary-action"
                  style={{ background: '#fee2e2', color: '#b91c1c', flex: 1 }}
                  onClick={() => takeDownProduct(selectedProduct.id)}
                >
                  Take down
                </button>
              )}
            </div>
          </div>
        </section>
      )}
    </ModuleRecycleBinView>
  );
};

export default ProductsTab;
