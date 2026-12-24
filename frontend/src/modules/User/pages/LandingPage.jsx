import React, { useEffect, useRef, useState } from 'react';
import PullToRefresh from '../../../components/pullToRefresh/PullToRefresh';
import { useRefreshHandler } from '../../../utils/refreshRegistry';
import { StorefrontProvider, useStorefront } from '../context/StorefrontContext';
import { themeStyle, resolveTokens } from '../../../utils/storefront';
import PromotionalSplash, { useLaunchSplash } from '../components/PromotionalSplash';
import { clearCatalogCache } from '../hooks/useProducts';
import { clearCategoryCache } from '../hooks/useCategoryTree';
import StorefrontSections, { StorefrontAnnouncement } from '../components/StorefrontSections';
import '../Storefront.css';
// The Services tab is the same screen as the customer app's (Parcel | Legal Services toggle).
import ServicesHub from '../../../components/services/ServicesHub';
import LegalServices from '../../../components/services/LegalServices';
// Legal Services / Send a Parcel open as their own page with an app-style title bar (as in the customer app).
import ServiceAppBar from '../../../components/services/ServiceAppBar';
import PageErrorBoundary from '../../../components/PageErrorBoundary';
import ModalPortal from '../../../components/ModalPortal';
import { ParcelCustomerEntry } from '../../../components/parcels/ParcelDelivery';
import { readProductRoute, rememberWholesaleReturn, closeProduct } from '../utils/productRoute';
import RealtimeNotice from '../../../components/RealtimeNotice';
import { UserProvider, useUser } from '../context/UserContext';
import '../User.css';
import UnifiedHeader from '../components/UnifiedHeader';
import HeroBanner from '../components/HeroBanner';
import StorefrontFestiveHeader, { hasFestiveHeader, normalizeHeader } from '../components/FestiveHeader';
import DynamicCategorySection from '../components/DynamicCategorySection';
import QuickActions from '../components/QuickActions';
import PopularCategories from '../components/PopularCategories';
import TopProducts from '../components/TopProducts';
import BottomNav from '../components/BottomNav';
import CategoriesPage from './CategoriesPage';
import WishlistPage from './WishlistPage';
import OrdersPage from './OrdersPage';
import ProfilePage from './ProfilePage';
import ProductDetailPage from './ProductDetailPage';
import CartPage from './CartPage';
import CheckoutPage from './CheckoutPage';
import OrderTrackingPage from './OrderTrackingPage';
import CampaignLandingPage from './CampaignLandingPage';
import SearchPage from './SearchPage';
import WholesalePage from './WholesalePage';
import WriteReviewPage from './WriteReviewPage';
import DigitalLibraryPage from './DigitalLibraryPage';
import SupportPage from './SupportPage';
import PrivacyPolicyPage from './PrivacyPolicyPage';
import SitePages from './SitePages';
import SiteFooter from '../components/site/SiteFooter';
import GetAppStrip from '../components/site/GetAppStrip';
import { FOOTER_PAGES, SITE_PAGES } from '../components/site/siteInfo';
import VegetablesSection from '../components/VegetablesSection';
import MilkSection from '../components/MilkSection';
import ElectronicsSection from '../components/ElectronicsSection';
import MensWearSection from '../components/MensWearSection';
import WomenWearSection from '../components/WomenWearSection';
import ChildWearSection from '../components/ChildWearSection';
import CouponsSection from '../components/CouponsSection';
import AuthPage from './AuthPage';
import VoiceSearchModal from '../components/VoiceSearchModal';
import FashionSection from '../components/FashionSection';
import GroceriesSection from '../components/GroceriesSection';
import LocationPromptModal from '../components/LocationPromptModal';
import NotificationPopup from '../../../components/NotificationPopup';
import { formatCurrency } from '../utils/helpers';

/**
 * Desktop website (>768px): the bottom nav is hidden there (User.css), so pages that
 * have no site header of their own would leave the visitor with no navigation at all.
 * Phones keep their app-style pages + bottom nav.
 */
const DESKTOP_QUERY = '(min-width: 769px)';
const useDesktopSite = () => {
  const [desktop, setDesktop] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(DESKTOP_QUERY).matches);
  useEffect(() => {
    const media = window.matchMedia?.(DESKTOP_QUERY);
    if (!media) return undefined;
    const update = () => setDesktop(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return desktop;
};

/** Same allowlist NotificationDrawer.jsx's own resolveNav uses — an
 * unrecognised deep link falls back to doing nothing rather than a dead tab. */
const resolvePopupNav = (route) => {
  if (!route) return null;
  if (route.startsWith('/orders')) return 'orders';
  return null;
};

/**
 * Which body belongs under the tab that is open.
 *
 * A hand-written section wins when one exists for this subject: they know their
 * own layout, and Coupons is not a product grid at all. Everything else is a
 * category the shop added after these components were written, and is rendered
 * generically by id.
 *
 * Matched on the SLUG, which carries the channel and the path, so a grocery tab
 * can never fall through to a Shop All body.
 */
const isSlug = (subNav) => /^(grocery|ecommerce)--/.test(subNav || '');

export const LandingPageContent = () => {
  const launchSplash = useLaunchSplash();
  const experience = useStorefront();
  // Festive headings follow the admin: they show only while a festive sub-header is live, in its colours.
  const festive = hasFestiveHeader(experience.theme) ? normalizeHeader(experience.theme.header) : null;
  const festiveHeading = label => festive && <div className="sf-banner-strip-heading sf-banner-strip-heading--actions"
    style={{ background: festive.background, color: festive.text, borderColor: `color-mix(in srgb, ${festive.text} 35%, transparent)` }}>
    <span className="sf-strip-flourish" style={{ color: 'inherit' }}>✦ ━━━━ ✨</span>
    <span className="sf-strip-text" style={{ color: 'inherit' }}>{label}</span>
    <span className="sf-strip-flourish" style={{ color: 'inherit' }}>✨ ━━━━ ✦</span>
  </div>;
  const {
    activeNav,
    activeMode,
    selectedProduct,
    productDetailLoading, productDetailError, retryProductDetail, setSelectedProduct,
    currentUser, logoutUser,
    activeSubNav,
    getCurrentCartCount,
    getCartSubtotal,
    setActiveNav,
    selectedOrder,
    selectedCampaignId,
    reviewProductId,
    setReviewProductId,
    isVoiceModalOpen,
    closeVoiceSearch,
    setPendingVoiceQuery,
    fetchOrders, refreshCart, cartChannel,
  } = useUser();
  const desktopSite = useDesktopSite();
  // Site header for pages without one, on desktop only (see useDesktopSite).
  const withDesktopHeader = (page) => (desktopSite ? <><UnifiedHeader />{page}</> : page);

  // Pull down to refresh, in place: nothing restarts and you stay on this page. Cached catalogue answers are
  // dropped, the storefront theme/banners, orders and cart are re-read, and the page's sections are remounted so
  // they fetch again. A screen that registers its own handler (e.g. the wallet) overrides this.
  const mainRef = useRef(null);
  const [contentKey, setContentKey] = useState(0);
  useRefreshHandler(async () => {
    clearCatalogCache(); clearCategoryCache();
    window.dispatchEvent(new Event('app:soft-refresh'));
    await Promise.allSettled([fetchOrders?.(), refreshCart?.(cartChannel)]);
    setContentKey(key => key + 1);
  });

  // The bar describes the cart for the current mode, so its count and total always match "View Cart".
  const cartCount = getCurrentCartCount();
  // Delivery is only decided (and added) on the Fulfillment Checkout page —
  // this bar shows the items subtotal so nothing is charged upfront.
  const cartTotal = getCartSubtotal();
  const productLinkPending = !selectedProduct && (productDetailLoading || productDetailError);
  const productRoute = readProductRoute();
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', resolveTokens(experience.theme.tokens).header);
    }
  }, [experience.theme.tokens]);
  // Back on the Home feed asks before leaving the app. A guard history entry sits above Home; when
  // the phone's back button pops it (and nothing else is open), we confirm and put the guard back.
  const [confirmExit, setConfirmExit] = useState(false);
  const lastPath = useRef(window.location.pathname);
  useEffect(() => {
    const onHome = () => window.location.pathname === '/' && !window.location.search.includes('product=');
    if (activeNav === 'home' && onHome() && !window.history.state?.exitGuard) window.history.pushState({ exitGuard: true }, '');
    const onPop = () => {
      const cameFromHome = lastPath.current === '/';
      lastPath.current = window.location.pathname;
      if (cameFromHome && onHome() && !window.history.state?.exitGuard) {
        window.history.pushState({ exitGuard: true }, '');
        setConfirmExit(true);
      }
    };
    const track = () => { lastPath.current = window.location.pathname; };
    window.addEventListener('popstate', onPop);
    window.addEventListener('app:locationchange', track);
    return () => { window.removeEventListener('popstate', onPop); window.removeEventListener('app:locationchange', track); };
  }, [activeNav]);
  const exitApp = () => {
    setConfirmExit(false);
    // Leave the guard entry and Home behind; fall back to closing the tab/app window.
    window.history.go(-2);
    setTimeout(() => window.close(), 200);
  };

  // The tab bodies share one scroll area, so a new tab (e.g. Home after the order-placed screen)
  // must not inherit the previous tab's scroll position.
  useEffect(() => {
    document.querySelector('.user-main-content')?.scrollTo?.({ top: 0 });
  }, [activeNav]);
  useEffect(()=>{
    if(!currentUser && productRoute.present && productRoute.mode==='wholesale')rememberWholesaleReturn(productRoute.id,productRoute.variant);
  },[currentUser,productRoute.id,productRoute.variant,productRoute.mode]);

  // The storefront is public: opening `/` should always show the home feed.
  // Authentication is requested only when a shopper enters an account-only
  // area. Keeping this guard outside the page shell also preserves the existing
  // full-screen authentication layout on those protected routes.
  const protectedNavItems = new Set([
    'account',
    'checkout',
    'orders',
    'ebooks',
    'wishlist',
    'support',
  ]);

  if (!currentUser && protectedNavItems.has(activeNav)) {
    // auth-gate: fills the page width (#root centres its children, so without a width this shrank to its content on desktop).
    return <div className="sf-storefront auth-gate" style={themeStyle(experience.theme.tokens)}><AuthPage /></div>;
  }

  // The storefront's Home tab. A category or Coupons tab shows only its own content, in Quick and Shop All alike.
  const homeTab = ['home', 'grocery--home', 'smart-buy', 'ecommerce--smart-buy'].includes(activeSubNav);

  const renderContent = () => {
    if (SITE_PAGES.includes(activeNav)) return withDesktopHeader(<SitePages page={activeNav} />);
    switch (activeNav) {
      case 'home':
        return (
          <>
            {/* Dynamic Unified Header at the top of the home feed */}
            <UnifiedHeader />

            {/* Scrollable contents below the header */}
            <div className="home-feed-scrollable">
              <GetAppStrip />
              <StorefrontAnnouncement />
              {/* Festive header: the bounded host for theme animation on the home feed */}
              <StorefrontFestiveHeader />

              {/* Category pages: the promo banner comes right after the sub-header. */}
              {!homeTab && <HeroBanner showDefault={false} />}

              {/* The home dashboard belongs to the Home tab only */}
              {homeTab && (
                <>
                  {festiveHeading('Quick explore & categories')}

                  {/* Customer discovery shortcuts */}
                  <QuickActions />

                  {/* Home: the promo banner follows the Categories / Offers / Wholesale shortcuts. */}
                  {/* Legal Services / Send a Parcel live in the Services tab (and the Services tile above), not as home cards. */}
                  <HeroBanner />

                  {/* Popular circular categories */}
                  <PopularCategories />

                  {/* Top Products section (unified) */}
                  {experience.sections.length ? <StorefrontSections /> : <TopProducts />}
                </>
              )}

              {/*
                Each storefront sells its own catalogue.

                Both branches used to render the same seven sections, so Quick
                showed shirts and televisions while Shop All showed loose
                vegetables and milk. Nothing broke — add-to-cart routes every
                item to the basket its own channel owns — but a customer in a
                30-minute grocery app was being offered parcels that take days,
                and vice versa.

                Quick home is groceries. Shop All is the e-commerce catalogue,
                and now honours its own sub-nav instead of ignoring it.
              */}
              {(() => {
                if (homeTab && experience.sections.length) return null;
                const isGroceriesTab = activeSubNav === 'groceries' || String(activeSubNav || '').endsWith('--groceries');
                const isElectronicsTab = activeSubNav === 'electronics' || String(activeSubNav || '').endsWith('--electronics');
                const isCouponsTab = activeSubNav === 'coupons' || String(activeSubNav || '').endsWith('--coupons') || activeSubNav === 'hot-deals' || String(activeSubNav || '').endsWith('--hot-deals');
                const isFashionTab = activeSubNav === 'garments' || activeSubNav === 'fashion' || String(activeSubNav || '').endsWith('--garments') || String(activeSubNav || '').endsWith('--fashion') || String(activeSubNav || '').endsWith('--clothing-and-handlooms');

                if (activeMode === 'quick') {
                  if (activeSubNav === 'grocery--home') {
                    return (
                      <>
                        <VegetablesSection />
                        <MilkSection />
                      </>
                    );
                  }
                  // Admin category tabs must query their grocery branch. Names
                  // such as Fashion or Electronics also exist in Quick and must
                  // not open the built-in Shop All sections.
                  if (isSlug(activeSubNav)) {
                    return <DynamicCategorySection channel="grocery" slug={activeSubNav} />;
                  }
                  if (isGroceriesTab) return <GroceriesSection />;
                  if (isElectronicsTab) return <ElectronicsSection />;
                  if (isCouponsTab) return <CouponsSection />;
                  if (isFashionTab) return <FashionSection />;
                  return null;
                } else {
                  if (isCouponsTab) return <CouponsSection />;
                  if (isFashionTab) {
                    return (
                      <>
                        <MensWearSection />
                        <WomenWearSection />
                        <ChildWearSection />
                      </>
                    );
                  }
                  if (activeSubNav === 'ecommerce--smart-buy') {
                    return (
                      <>
                        <ElectronicsSection />
                        <MensWearSection />
                        <WomenWearSection />
                        <ChildWearSection />
                      </>
                    );
                  }
                  if (isSlug(activeSubNav)) {
                    if (isElectronicsTab) return <ElectronicsSection />;
                    return <DynamicCategorySection channel="ecommerce" slug={activeSubNav} />;
                  }
                  // Default shop-all home feed fallback
                  return (
                    <>
                      <ElectronicsSection />
                      <MensWearSection />
                      <WomenWearSection />
                      <ChildWearSection />
                    </>
                  );
                }
              })()}
            </div>
          </>
        );
      case 'search':
        return <SearchPage />;
      case 'services':
        // Like the app, no header on phones: the bottom nav already says Services. Desktop keeps the site header.
        return withDesktopHeader(<PageErrorBoundary name="services" key={activeNav}><ServicesHub /></PageErrorBoundary>);
      case 'legal-services':
        return <><ServiceAppBar section="legal-services" onHome={() => setActiveNav('home')} /><PageErrorBoundary name="legal-services" key={activeNav}><LegalServices /></PageErrorBoundary></>;
      case 'parcel-delivery':
        return <><ServiceAppBar section="parcel-delivery" onHome={() => setActiveNav('home')} /><ParcelCustomerEntry /></>;
      case 'categories':
        return withDesktopHeader(<CategoriesPage />);
      case 'orders':
        return withDesktopHeader(<OrdersPage />);
      case 'ebooks':
        return withDesktopHeader(<DigitalLibraryPage />);
      case 'account':
        return withDesktopHeader(<ProfilePage />);
      case 'wishlist':
        return withDesktopHeader(<WishlistPage />);
      case 'support':
        return withDesktopHeader(<SupportPage />);
      case 'privacy-policy':
        return withDesktopHeader(<PrivacyPolicyPage />);
      case 'cart':
        return withDesktopHeader(<CartPage />);
      case 'checkout':
        return <CheckoutPage />;
      case 'wholesale':
        return withDesktopHeader(<WholesalePage />);
      default:
        return null;
    }
  };

  return (
    <div className={`user-landing-page-container sf-storefront mode-${activeMode} subnav-${activeSubNav}`} data-shopping-mode={activeMode} style={themeStyle(experience.theme.tokens)} data-decoration={experience.theme.tokens.decoration} data-motion={experience.theme.tokens.motion} data-category={experience.theme.tokens.category} data-product={experience.theme.tokens.product}>
      {currentUser && <RealtimeNotice />}
      {/* Scrollable Main Area */}
      <main ref={mainRef} className={`user-main-content page-${activeNav}`}>
        {productLinkPending ? <>
          <UnifiedHeader />
          <section className="pd-product-link-state" role={productDetailError ? 'alert' : 'status'} aria-live="polite">
            <p>{productDetailError || 'Loading product…'}</p>
            {productDetailError && <button type="button" onClick={retryProductDetail}>Retry product</button>}
            {productDetailError && /sign in|expired|session/i.test(productDetailError) && <button type="button" onClick={()=>{rememberWholesaleReturn(productRoute.id,productRoute.variant);if(currentUser)logoutUser?.();setSelectedProduct(null);setActiveNav('account');}}>Sign in to view Wholesale product</button>}
            <button type="button" onClick={() => closeProduct(() => setSelectedProduct(null))}>Back to storefront</button>
          </section>
        </> : <React.Fragment key={contentKey}>{renderContent()}{FOOTER_PAGES.includes(activeNav) && <SiteFooter />}</React.Fragment>}
      </main>

      <PullToRefresh scrollRef={mainRef} disabled={activeNav === 'checkout' || Boolean(selectedProduct) || isVoiceModalOpen} />

      {/* Floating Bottom Cart Bar */}
      {cartCount > 0 && (activeNav === 'home' || activeNav === 'categories') && (
        <div
          className="floating-cart-bar"
          onClick={() => setActiveNav('cart')}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 18 }}>🛒</span>
            <div style={{ textAlign: 'left' }}>
              <span style={{ fontWeight: 800, fontSize: 13, display: 'block' }}>{cartCount} {cartCount === 1 ? 'item' : 'items'} in cart</span>
              <span style={{ fontSize: 11, opacity: 0.9 }}>From local collectives & shops</span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: 13 }}>
            <span>View Cart • {formatCurrency(cartTotal)}</span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
          </div>
        </div>
      )}

      {confirmExit && <ModalPortal role="dialog" aria-modal="true" aria-label="Exit app" style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(15,23,42,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <div style={{ background: '#fff', borderRadius: 16, padding: 20, width: '100%', maxWidth: 320, textAlign: 'center' }}>
          <h3 style={{ margin: '0 0 6px', fontSize: 17 }}>Exit Bulkimart?</h3>
          <p style={{ margin: '0 0 16px', fontSize: 13, color: '#64748b' }}>Do you want to close the app?</p>
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" onClick={() => setConfirmExit(false)} style={{ flex: 1, padding: 12, borderRadius: 12, border: '1.5px solid #e2e8f0', background: '#fff', fontWeight: 700, cursor: 'pointer' }}>Stay</button>
            <button type="button" onClick={exitApp} style={{ flex: 1, padding: 12, borderRadius: 12, border: 0, background: 'var(--primary)', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>Exit</button>
          </div>
        </div>
      </ModalPortal>}

      {/* Fixed Bottom Nav Bar */}
      <BottomNav />

      {/* Product Detail Page overlay — slides over everything when a product is selected */}
      {selectedProduct && (
        <div className="product-detail-overlay">
          <ProductDetailPage key={`${selectedProduct.id}:${selectedProduct.detailSource || 'retail'}`} />
        </div>
      )}

      {/* Order Tracking Page overlay — slides over everything when an order is selected */}
      {selectedOrder && (
        <div className="product-detail-overlay">
          <OrderTrackingPage />
        </div>
      )}

      {/* Campaign landing overlay — where a Campaign banner click lands */}
      {selectedCampaignId && (
        <div className="product-detail-overlay">
          <CampaignLandingPage />
        </div>
      )}

      {/* Write Review Page overlay — opens inside mobile phone container at /review/:productId */}
      {reviewProductId && (
        <div className="product-detail-overlay">
          <WriteReviewPage
            productId={reviewProductId}
            onBack={() => setReviewProductId(null)}
          />
        </div>
      )}
      {/* Global Voice Search Modal */}
      <VoiceSearchModal
        isOpen={isVoiceModalOpen && !launchSplash}
        onClose={closeVoiceSearch}
        onSearch={(queryText) => {
          if (queryText && queryText.trim()) {
            setPendingVoiceQuery(queryText.trim());
            setActiveNav('search');
          }
        }}
      />

      {/* Location Access & Selection Modal */}
      {!launchSplash && <LocationPromptModal />}

      {/* Exit App Confirmation Modal */}
      {confirmExit && (
        <ModalPortal style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'rgba(15, 23, 42, 0.55)',
          backdropFilter: 'blur(4px)',
          zIndex: 9999,
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          padding: '20px'
        }}>
          <div role="dialog" aria-modal="true" aria-labelledby="exit-modal-title" style={{
            width: '100%',
            maxWidth: '340px',
            background: '#ffffff',
            borderRadius: '18px',
            padding: '24px 20px 20px',
            boxShadow: '0 20px 40px rgba(0,0,0,0.2)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            textAlign: 'center'
          }}>
            <div style={{
              width: '52px',
              height: '52px',
              borderRadius: '50%',
              background: '#fee2e2',
              color: '#dc2626',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: '14px'
            }}>
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" y1="12" x2="9" y2="12" />
              </svg>
            </div>
            <h3 id="exit-modal-title" style={{ margin: '0 0 8px', fontSize: '18px', fontWeight: '700', color: '#0f172a' }}>
              Exit Bulkimart?
            </h3>
            <p style={{ margin: '0 0 20px', fontSize: '14px', color: '#64748b', lineHeight: '1.4' }}>
              Are you sure you want to exit the application?
            </p>
            <div style={{ display: 'flex', gap: '12px', width: '100%' }}>
              <button
                type="button"
                onClick={() => setConfirmExit(false)}
                style={{
                  flex: 1,
                  padding: '12px',
                  borderRadius: '12px',
                  border: '1px solid #e2e8f0',
                  background: '#f8fafc',
                  color: '#475569',
                  fontSize: '14px',
                  fontWeight: '600',
                  cursor: 'pointer'
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={exitApp}
                style={{
                  flex: 1,
                  padding: '12px',
                  borderRadius: '12px',
                  border: 'none',
                  background: '#dc2626',
                  color: '#ffffff',
                  fontSize: '14px',
                  fontWeight: '600',
                  cursor: 'pointer'
                }}
              >
                Exit
              </button>
            </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
};


const LandingPage = () => {
  return (
    <UserProvider>
      <StorefrontProvider><PromotionalSplash><LandingPageContent /></PromotionalSplash></StorefrontProvider>
    </UserProvider>
  );
};

export default LandingPage;
