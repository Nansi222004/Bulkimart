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
  const [activeImage, setActiveImage] = useState('');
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

  // Everything the details page shows, worked out once.
  const raw = selectedProduct?.raw || {};
  const isDigital = selectedProduct?.fulfillmentType === 'digital';
  const channelLabel = CHANNEL_LABEL[selectedProduct?.channel] || selectedProduct?.channel;
  const isLive = selectedProduct?.status === 'approved' && selectedProduct?.isActive;
  const statusLabel = isLive ? 'Live' : { approved: 'Hidden', rejected: 'Taken down', pending: 'Pending review' }[selectedProduct?.status] || selectedProduct?.status;
  const variants = raw.variants || [];
  const images = [...new Set([...(raw.images || []), ...variants.flatMap(variant => variant.images || [])].filter(Boolean))];
  const mainImage = images.includes(activeImage) ? activeImage : images[0];
  const easyReturns = raw.easyReturns;
  const facts = !detailPage || !selectedProduct ? [] : [
    ['Seller', selectedProduct.sellerName],
    ['Category', selectedProduct.category],
    ['Listing type', `${isDigital ? 'E-book' : 'Physical product'} · ${channelLabel}`],
    ...(isDigital ? [
      ['Author', selectedProduct.digital?.author || '—'],
      ['Language', selectedProduct.digital?.language || '—'],
      ['Digital file', `${selectedProduct.digital?.format?.toUpperCase() || 'PDF'} · ${selectedProduct.digital?.fileStatus || 'missing'} · ${fileSize(selectedProduct.digital?.fileSizeBytes)}`],
    ] : []),
    ['Stock', isDigital ? 'Not applicable' : variants.length > 1 ? `${selectedProduct.stock} across ${variants.length} variants` : `${selectedProduct.stock} ${selectedProduct.unit || 'units'}`],
    ['SKU', raw.sku || 'Not recorded'],
    ...(isDigital ? [] : [['Easy Returns', easyReturns?.enabled ? 'Offered' : 'Not offered']]),
    ['Listed', selectedProduct.createdAt ? formatDateTime(selectedProduct.createdAt) : '—'],
    ['Last updated', raw.updatedAt ? formatDateTime(raw.updatedAt) : 'Not recorded'],
  ];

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
      {detailPage && <div className="admin-product-detail-page admin-pd-top">
        <button type="button" className="admin-btn-sm details inline" onClick={closeAdminProduct}>← Back to Products</button>
        {detailLoading && <p className="admin-pd-note" role="status">Loading latest product…</p>}
        {detailError && <div className="admin-pd-error" role="alert"><span>{detailError}</span><button type="button" onClick={() => setDetailRetry(value => value + 1)}>Retry product details</button></div>}
      </div>}
      {detailPage && selectedProduct && (
        <section className="admin-product-detail-page admin-pd" aria-label="Product details">
          <header className="admin-pd-card admin-pd-header">
            <div className="admin-pd-heading">
              <h1 className="admin-pd-title">{selectedProduct.name}</h1>
              <div className="admin-pd-meta">
                <span className={`admin-status-pill ${isLive ? 'approved' : selectedProduct.status === 'rejected' ? 'rejected' : 'under-review'}`}>{statusLabel}</span>
                <span>{selectedProduct.sellerName} • {channelLabel}</span>
              </div>
            </div>
            <div className="admin-pd-actions">
              <button
                type="button"
                className="admin-btn-sm inline admin-pd-danger-outline"
                onClick={() => confirmDeleteProduct(selectedProduct)}
                disabled={deletingProductId === selectedProduct.id}
              >
                {deletingProductId === selectedProduct.id ? 'Deleting…' : 'Delete product'}
              </button>
              {selectedProduct.status === 'pending' ? (
                <>
                  <button type="button" className="admin-btn-sm inline admin-pd-danger" onClick={() => takeDownProduct(selectedProduct.id, undefined, { pending: true })}>
                    Reject
                  </button>
                  <button type="button" className="admin-btn-sm inline admin-pd-success" onClick={() => restoreProduct(selectedProduct.id, { pending: true })}>
                    Approve listing
                  </button>
                </>
              ) : selectedProduct.status === 'rejected' ? (
                <button type="button" className="admin-btn-sm inline admin-pd-success" onClick={() => restoreProduct(selectedProduct.id)}>
                  Put back on the storefront
                </button>
              ) : (
                <button type="button" className="admin-btn-sm inline admin-pd-danger" onClick={() => takeDownProduct(selectedProduct.id)}>
                  Take down
                </button>
              )}
            </div>
          </header>

          {selectedProduct.status === 'rejected' && selectedProduct.rejectionReason && (
            <p className="admin-pd-error">Reason given to the seller: {selectedProduct.rejectionReason}</p>
          )}

          <div className="admin-pd-grid">
            <div className="admin-pd-card admin-pd-gallery">
              {mainImage
                ? <img className="admin-pd-image" src={mainImage} alt={selectedProduct.name} />
                : <div className="admin-pd-image admin-pd-no-image">No photo</div>}
              {images.length > 1 && (
                <div className="admin-pd-thumbs">
                  {images.map((src, index) => (
                    <button key={src} type="button" className={`admin-pd-thumb${src === mainImage ? ' active' : ''}`} aria-label={`Show photo ${index + 1}`} aria-pressed={src === mainImage} onClick={() => setActiveImage(src)}>
                      <img src={src} alt="" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="admin-pd-card">
              <div className="admin-pd-price">
                <strong>{money(selectedProduct.price)}</strong>
                {Number(selectedProduct.mrp) > Number(selectedProduct.price) && <span>MRP <s>{money(selectedProduct.mrp)}</s></span>}
              </div>
              <dl className="admin-pd-facts">
                {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
              </dl>
            </div>
          </div>

          {variants.length > 0 && (
            <div className="admin-pd-card">
              <h2 className="admin-pd-subtitle">Variants ({variants.length})</h2>
              <div className="admin-pd-table-wrap">
                <table className="admin-pd-table">
                  <thead><tr><th>Variant</th><th>SKU</th><th className="num">Price</th><th className="num">MRP</th><th className="num">Stock</th></tr></thead>
                  <tbody>
                    {variants.map(variant => (
                      <tr key={variant._id || variant.sku}>
                        <td><strong>{variant.name || variant.sku}</strong></td>
                        <td>{variant.sku || '—'}</td>
                        <td className="num">{money(variant.price)}</td>
                        <td className="num">{variant.mrp ? money(variant.mrp) : '—'}</td>
                        <td className={`num${!isDigital && Number(variant.stock) <= 0 ? ' out' : ''}`}>{variant.stock}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {selectedProduct.desc && (
            <div className="admin-pd-card">
              <h2 className="admin-pd-subtitle">Description</h2>
              <p className="admin-pd-desc">{selectedProduct.desc}</p>
            </div>
          )}

          {easyReturns?.enabled && (
            <div className="admin-pd-card">
              <h2 className="admin-pd-subtitle">Easy Returns</h2>
              <p className="admin-pd-desc">Extra charge: {money(easyReturns.extraCharge)} per unit · Window: {easyReturns.windowDays} days · No Easy Returns price = normal price</p>
              {easyReturns.policyText && <p className="admin-pd-desc">{easyReturns.policyText}</p>}
              {easyReturns.conditions?.length ? <ul className="admin-pd-desc">{easyReturns.conditions.map(c => <li key={c}>{c}</li>)}</ul> : null}
            </div>
          )}
        </section>
      )}
    </ModuleRecycleBinView>
  );
};

export default ProductsTab;
