import CategoryArtwork from '../components/CategoryArtwork';
import React, { useEffect, useMemo, useState } from 'react';
import { useUser } from '../context/UserContext';
import { descendantIds, useCategoryTree } from '../hooks/useCategoryTree';
import { useProducts } from '../hooks/useProducts';
import { formatCurrency } from '../utils/helpers';
import WishlistHeartButton from '../components/WishlistHeartButton';
import SponsoredCategoryBlock from '../../../components/advertising/SponsoredCategoryBlock';
import CategoryFilterBar from '../components/CategoryFilterBar';

const customerRoots = (tree) => (tree || []).flatMap((category) => {
  if (!category.isSystem) return [category];
  return category.children || [];
});

const branchMatches = (category, query) => {
  if (!query) return true;
  if (String(category.name || '').toLowerCase().includes(query)) return true;
  return (category.children || []).some((child) => branchMatches(child, query));
};

// Parent of a category inside the tree, for the category page's back step and eyebrow.
const parentOf = (nodes, id, parent = null) => {
  for (const category of nodes || []) {
    if (category._id === id) return parent;
    const found = parentOf(category.children, id, category);
    if (found !== undefined) return found;
  }
  return undefined;
};

const CategoriesPage = () => {
  const { activeMode, setActiveMode, addToCart, setSelectedProduct, selectedCategoryFilter, setSelectedCategoryFilter } = useUser();
  const channel = activeMode === 'shop-all' ? 'ecommerce' : 'grocery';
  const { tree, loading, error, retry } = useCategoryTree(channel);
  const [query, setQuery] = useState('');
  // The open category, worked out while rendering: opening one shows its own page from the first frame,
  // never the full category grid for a moment first.
  const target = selectedCategoryFilter?.slug || selectedCategoryFilter?._id || selectedCategoryFilter?.id;
  const targetName = selectedCategoryFilter?.name?.toLowerCase();
  const selected = useMemo(() => {
    if (!target) return null;
    const find = nodes => {
      for (const category of nodes || []) {
        if (category.slug === target || String(category._id) === String(target) || String(category.id) === String(target) || (targetName && category.name?.toLowerCase() === targetName)) return category;
        const child = find(category.children);
        if (child) return child;
      }
      return null;
    };
    return find(tree);
  }, [tree, target, targetName]);
  // Products shown in the Sponsored row above; the list below leaves them out so none appears twice.
  const [sponsoredIds, setSponsoredIds] = useState([]);
  const categoryIds = selected ? descendantIds(selected).join(',') : null;
  // Category filters (Size, Colour, RAM …) configured by Admin for this category; reset when it changes.
  const [attrs, setAttrs] = useState({});
  const [page, setPage] = useState(1);
  useEffect(() => { setAttrs({}); setPage(1); }, [selected?._id, channel]);
  const categoryLimit = 24;
  const { products, total: categoryTotal, loading: productsLoading, error: productsError, retry: retryProducts } = useProducts({
    type: channel, category: categoryIds, page, limit: categoryLimit, attrs, enabled: selected?.type === channel && !loading,
  });
  const totalPages = Math.max(1, Math.ceil((categoryTotal || 0) / categoryLimit));

  const roots = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return customerRoots(tree).filter((category) => branchMatches(category, needle));
  }, [tree, query]);

  // Each category is its own page (/categories/<slug>); the grid stays a grid.
  const openCategory = (category) => {
    setSelectedCategoryFilter(category);
    const path = `/categories/${category.slug || category._id}`;
    if (window.location.pathname !== path) window.history.pushState({ fromCategories: true }, '', path);
  };
  const parent = selected ? parentOf(tree, selected._id) : null;
  const shownParent = parent && !parent.isSystem ? parent : null;
  // Back follows how the shopper arrived; a deep link steps up to the parent, then the grid.
  const closeCategory = () => {
    if (window.history.state?.fromCategories) { window.history.back(); return; }
    if (shownParent) { setSelectedCategoryFilter(shownParent); window.history.replaceState(null, '', `/categories/${shownParent.slug || shownParent._id}`); return; }
    setSelectedCategoryFilter(null);
    window.history.replaceState(null, '', '/categories');
  };

  const visibleProducts = useMemo(
    () => (page === 1 ? products.filter((product) => !sponsoredIds.includes(String(product._id))) : products),
    [products, sponsoredIds, page],
  );

  // A category was asked for but the category list is still on its way.
  if (target && !selected && loading) return (
    <section className="all-categories-page category-detail-page" aria-busy="true" aria-label="Loading category">
      <header className="category-detail-header"><div>
        <p className="all-categories-eyebrow">Categories</p>
        <h1>{selectedCategoryFilter?.name || 'Loading…'}</h1>
      </div></header>
      <div className="category-products-grid">{Array.from({ length: 4 }, (_, index) => <div className="category-result-card skeleton" key={index} />)}</div>
    </section>
  );

  if (selected) return (
    <section className="all-categories-page category-detail-page" aria-labelledby="category-detail-title">
      <header className="category-detail-header">
        <button type="button" className="category-detail-back" aria-label={`Back to ${shownParent ? shownParent.name : 'all categories'}`} onClick={closeCategory}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        </button>
        <div>
          <p className="all-categories-eyebrow">{shownParent ? shownParent.name : 'Categories'}</p>
          <h1 id="category-detail-title">{selected.name}</h1>
        </div>
      </header>
      {selected.children?.length > 0 && (
        <nav className="category-detail-chips" aria-label={`Subcategories of ${selected.name}`}>
          {selected.children.map(child => (
            <button type="button" key={child._id} onClick={() => openCategory(child)}><CategoryArtwork category={child} /><span>{child.name}</span></button>
          ))}
        </nav>
      )}
      <section className="category-results-section" aria-label={`Products in ${selected.name}`}>
        <CategoryFilterBar categoryId={selected?._id} value={attrs} onChange={(next) => { setAttrs(next); setPage(1); }} />
        {!productsLoading && !productsError && visibleProducts.length > 0 && (
          <p className="category-detail-count">
            {totalPages > 1 ? `Page ${page} of ${totalPages} (${categoryTotal} products)` : `${visibleProducts.length} ${visibleProducts.length === 1 ? 'product' : 'products'}`}
          </p>
        )}
        <SponsoredCategoryBlock key={`${channel}:${selected._id}`} channel={channel} categoryId={selected._id} ready={!productsLoading && !productsError} onShown={setSponsoredIds} />
        {productsLoading ? (
          <div className="category-products-grid">{Array.from({ length: 4 }, (_, index) => <div className="category-result-card skeleton" key={index} />)}</div>
        ) : productsError ? (
          <div className="all-categories-state compact" role="alert"><span>{productsError}</span><button type="button" onClick={retryProducts}>Retry</button></div>
        ) : products.length === 0 ? (
          Object.values(attrs).some((v) => (Array.isArray(v) ? v.length : v))
            // A filter is hiding the products, not an empty category.
            ? <div className="all-categories-state compact"><strong>No products match these filters</strong><span>Try removing a filter.</span><button type="button" onClick={() => { setAttrs({}); setPage(1); }} style={{ marginTop: 8, background: 'none', border: 0, color: '#0369a1', fontWeight: 700, cursor: 'pointer' }}>Clear filters</button></div>
            : <div className="all-categories-state compact"><strong>No available products</strong><span>This category is active but currently has no published stock.</span></div>
        ) : visibleProducts.length > 0 ? (
          <div className="category-products-grid">
            {visibleProducts.map((product) => {
              const discount = product.mrp && product.mrp > product.price ? Math.round(((product.mrp - product.price) / product.mrp) * 100) : 0;
              const subtitle = product.unit || product.brandName || product.sellerName || null;
              return (
                <article className="category-result-card" key={product._id}>
                  <button type="button" className="category-result-open" onClick={() => setSelectedProduct(product)}>
                    <div className="category-result-img-wrap">
                      <img src={product.images?.[0] || ''} alt={product.name} loading="lazy" />
                      {discount > 0 && <span className="category-result-discount">{discount}% OFF</span>}
                    </div>
                    {subtitle && <small className="category-result-unit">{subtitle}</small>}
                    <strong>{product.name}</strong>
                    <div className="category-result-price-row">
                      <span className="category-result-price">{formatCurrency(product.price)}</span>
                      {product.mrp && product.mrp > product.price && (
                        <span className="category-result-mrp">{formatCurrency(product.mrp)}</span>
                      )}
                    </div>
                  </button>
                  <WishlistHeartButton productId={product._id} size={14} />
                  <button type="button" className="category-result-add" onClick={() => addToCart(product)}>+ Add</button>
                </article>
              );
            })}
          </div>
        ) : null}
        {!productsLoading && !productsError && totalPages > 1 && (
          <nav aria-label="Category product pages" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 12, marginTop: 18 }}>
            <button type="button" className="category-result-add" style={{ width: 'auto', padding: '8px 14px' }} disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>← Previous</button>
            <span style={{ fontSize: 13, fontWeight: 600 }}>Page {page} of {totalPages}</span>
            <button type="button" className="category-result-add" style={{ width: 'auto', padding: '8px 14px' }} disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}>Next →</button>
          </nav>
        )}
      </section>
    </section>
  );

  return (
    <section className="all-categories-page">
      <header className="all-categories-header">
        <div>
          <p className="all-categories-eyebrow">Bulkimart catalogue</p>
          <h1>Categories</h1>
          <p>Explore all categories</p>
        </div>
        <label className="all-categories-search">
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" />
          </svg>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a category" aria-label="Find a category" />
        </label>
        <div className="all-categories-channel-tabs" role="tablist" aria-label="Storefront">
          <button type="button" role="tab" aria-selected={channel === 'grocery'} className={channel === 'grocery' ? 'active' : ''} onClick={() => setActiveMode('quick')}>⚡ Quick</button>
          <button type="button" role="tab" aria-selected={channel === 'ecommerce'} className={channel === 'ecommerce' ? 'active' : ''} onClick={() => setActiveMode('shop-all')}>ShopAll</button>
        </div>
      </header>

      {loading ? (
        <div className="all-categories-grid" aria-label="Loading categories">
          {Array.from({ length: 8 }, (_, index) => <div className="all-category-card skeleton" key={index} />)}
        </div>
      ) : error ? (
        <div className="all-categories-state" role="alert">
          <strong>Categories could not be loaded</strong>
          <span>{error}</span>
          <button type="button" onClick={retry}>Try again</button>
        </div>
      ) : roots.length === 0 ? (
        <div className="all-categories-state">
          <strong>{query ? 'No matching categories' : 'No categories are published yet'}</strong>
          <span>{query ? 'Try a different search.' : 'Active admin-managed categories will appear here.'}</span>
        </div>
      ) : (
        <div className="all-categories-grid">
          {roots.map((category) => (
            <article key={category._id} className="all-category-card">
              <button type="button" className="all-category-main" onClick={() => openCategory(category)}>
                <span className="all-category-art"><CategoryArtwork category={category} /></span>
                <span className="all-category-copy">
                  <strong>{category.name}</strong>
                  <small>{category.children?.length ? `${category.children.length} subcategories` : 'Browse products'}</small>
                </span>
                <span className="all-category-arrow" aria-hidden="true">›</span>
              </button>
            </article>
          ))}
        </div>
      )}

    </section>
  );
};

export default CategoriesPage;
