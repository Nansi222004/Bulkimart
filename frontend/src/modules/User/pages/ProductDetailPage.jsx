import ModalPortal from '../../../components/ModalPortal';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { openWholesaleProduct, rememberWholesaleReturn, closeProduct, deeperProductState } from '../utils/productRoute';
import { useWholesaleRecommendations } from '../hooks/useWholesaleRecommendations';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useUser } from '../context/UserContext';
import { useProducts } from '../hooks/useProducts';
import { useProductDeliveryOptions } from '../hooks/useDeliveryOptions';
import { formatCurrency } from '../utils/helpers';
import { optionState, variantForImage, variantForOption, variantId, variantOptionGroups } from '../utils/variantOptions';
import { apiUrl } from '../../../utils/api';
import ProductWholesaleOffer from '../components/ProductWholesaleOffer';
import { useProductWholesale } from '../hooks/useProductWholesale';
import EasyReturnsSheet from '../components/EasyReturnsSheet';
import { formatDate, formatTime12h } from '../../../utils/dateFormat';

// Star component
const Stars = ({ rating, size = 14 }) => {
  const full = Math.floor(rating);
  const half = rating % 1 >= 0.5;
  return (
    <span style={{ display: 'inline-flex', gap: 1 }}>
      {[1, 2, 3, 4, 5].map(i => (
        <svg key={i} width={size} height={size} viewBox="0 0 24 24" fill={i <= full ? '#f59e0b' : i === full + 1 && half ? 'url(#half)' : '#e2e8f0'} stroke="none">
          <defs>
            <linearGradient id="half">
              <stop offset="50%" stopColor="#f59e0b" />
              <stop offset="50%" stopColor="#e2e8f0" />
            </linearGradient>
          </defs>
          <polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26" />
        </svg>
      ))}
    </span>
  );
};

// Rating bar row
const RatingBar = ({ label, pct, count }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
    <span style={{ fontSize: 11, fontWeight: 700, color: '#475569', width: 14 }}>{label}</span>
    <svg width="10" height="10" viewBox="0 0 24 24" fill="#f59e0b"><polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26" /></svg>
    <div style={{ flex: 1, height: 5, backgroundColor: '#e2e8f0', borderRadius: 99, overflow: 'hidden' }}>
      <div style={{ width: `${pct}%`, height: '100%', backgroundColor: 'var(--primary)', borderRadius: 99 }} />
    </div>
    <span style={{ fontSize: 10, color: '#94a3b8', width: 28, textAlign: 'right' }}>{count}</span>
  </div>
);

// Shared by both states of the bottom bar's left button — Add to Cart and
// Go to Cart are the same basket, so they carry the same mark.
const CartIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
    <circle cx="9" cy="21" r="1" /><circle cx="20" cy="21" r="1" />
    <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
  </svg>
);

// Variant weight is stored in grams.
const formatWeight = (grams) => {
  const value = Number(grams);
  if (!(value > 0)) return '';
  return value >= 1000 ? `${Number((value / 1000).toFixed(2))} kg` : `${value} g`;
};

/** What one unit of this variant is, from the seller's own variant data (e.g. "Family pack · 500 g · per pack"). */
export const variantPackLabel = (variant) => [
  variant?.name && variant.name !== 'Default' ? variant.name : '',
  formatWeight(variant?.weight),
  variant?.unit ? `per ${variant.unit}` : '',
].filter(Boolean).join(' · ');

/** Whole-percent saving of the price paid against the MRP; 0 when there is none. */
export const discountPercent = (mrp, pricePaid) => {
  const reference = Number(mrp), paid = Number(pricePaid);
  return reference > 0 && paid >= 0 && paid < reference ? Math.round((reference - paid) / reference * 100) : 0;
};

const ProductDetailPage = () => {
  const ui = useFeedback();
  const {
    selectedProduct, setSelectedProduct, addToCart, getItemQty,
    getDeliveryPoint, getSelectedAddress, getLocationDisplayName, setActiveNav,
    isWishlisted, toggleWishlist, currentUser, logoutUser, serverCart, startGuestPurchase,
  } = useUser();
  const product = selectedProduct;
  const wholesaleDetail = product?.detailSource === 'wholesale';
  const retailAvailable = product?.retailAvailable !== false;
  const isDigital = product?.fulfillmentType === 'digital' || product?.raw?.fulfillmentType === 'digital';
  const [loadedVariants, setLoadedVariants] = useState([]);
  const [loadedProductId, setLoadedProductId] = useState('');
  const productVariants = loadedProductId === String(product?.id)
    ? loadedVariants
    : (product?.variants || product?.raw?.variants || []);
  const [selectedVariantId, setSelectedVariantId] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get('variant');
    return productVariants.some(item => String(item.id || item._id) === requested) ? requested : productVariants[0]?.id || productVariants[0]?._id || '';
  });
  const selectedVariant = productVariants.find((variant) => String(variant.id || variant._id) === String(selectedVariantId)) || productVariants[0] || null;
  // The seller's own figures: the live campaign deal is applied below, never twice (cards carry the deal in `price`).
  const selectedPrice = selectedVariant?.price ?? product?.listPrice ?? product?.price;
  const selectedMrp = selectedVariant?.mrp ?? (product?.listMrp !== undefined ? product.listMrp : product?.mrp);
  // An e-book is unlimited unless its seller set a copy limit.
  const limitedEbook = isDigital && Boolean(product?.digital?.stockTracked || product?.raw?.digital?.stockTracked);
  const selectedStock = isDigital && !limitedEbook ? 1 : (selectedVariant?.stock ?? product?.stock);
  const [qty, setQty] = useState(() => getItemQty(product?.id, selectedVariantId));
  const [cartActionPending, setCartActionPending] = useState(false);
  const [cartActionError, setCartActionError] = useState('');
  const signInForWholesale = () => {
    rememberWholesaleReturn(product.id, selectedVariantId);
    if (currentUser) logoutUser?.();
    setSelectedProduct(null); setActiveNav('account');
  };
  const wholesale = useProductWholesale({
    productId: product?.id, variantId: String(selectedVariant?.id || selectedVariant?._id || ''), currentUser, enabled: !isDigital, retailAvailable, wholesaleDetail,
    openCart: () => { setSelectedProduct(null); setActiveNav('cart'); },
    onSignIn: signInForWholesale,
  });
  const [activeTab, setActiveTab] = useState('desc');
  const productInfoRef = useRef(null);
  // "View details" opens the Product Info tab and brings it into view.
  const showProductInfo = () => { setActiveTab('details'); productInfoRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const [activeImageIndex, setActiveImageIndex] = useState(0);
  useEffect(() => setActiveImageIndex(0), [selectedVariantId]);

  /**
   * Reviews, and the score built from them.
   *
   * Both come from GET /api/products/:id/reviews, which returns approved
   * reviews only and computes the summary from that same list — so the bars
   * can never claim something the reviews underneath them don't show. The
   * `product.rating` carried on the list row is not used here: it is a
   * snapshot from whenever the card was fetched.
   */
  const [reviews, setReviews] = useState([]);
  const [ratingSummary, setRatingSummary] = useState({ average: 0, count: 0, breakdown: [] });
  const [reviewsLoading, setReviewsLoading] = useState(true);

  const [myRating, setMyRating] = useState(0);
  const [myComment, setMyComment] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);
  const [reviewError, setReviewError] = useState('');

  const loadReviews = useCallback(async () => {
    if (!product?.id) return;
    if (wholesaleDetail) {
      setReviews(product.raw?.reviewData?.reviews || []);
      setRatingSummary(product.raw?.reviewData?.summary || {average:0,count:0,breakdown:[]});
      setReviewsLoading(false);return;
    }
    setReviewsLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/products/${product.id}/reviews`));
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || 'Could not load reviews');
      setReviews(body.data?.reviews || []);
      setRatingSummary(body.data?.summary || { average: 0, count: 0, breakdown: [] });
    } catch {
      setReviews([]);
      setRatingSummary({ average: 0, count: 0, breakdown: [] });
    } finally {
      setReviewsLoading(false);
    }
  }, [product?.id, wholesaleDetail]);

  useEffect(() => { loadReviews(); }, [loadReviews]);

  // Reviews are for verified purchases: ask the server whether to show the review box (null while unknown).
  const [reviewEligibility, setReviewEligibility] = useState(null);
  const loadReviewEligibility = useCallback(async () => {
    const token = currentUser ? localStorage.getItem('userToken') : null;
    if (!product?.id || !token || wholesaleDetail) { setReviewEligibility(null); return; }
    try {
      const res = await fetch(apiUrl(`/api/products/${product.id}/reviews/eligibility`), { headers: { Authorization: `Bearer ${token}` } });
      const body = await res.json().catch(() => ({}));
      setReviewEligibility(res.ok ? body.data : null);
    } catch { setReviewEligibility(null); }
  }, [product?.id, currentUser, wholesaleDetail]);
  useEffect(() => { loadReviewEligibility(); }, [loadReviewEligibility]);

  const submitReview = async () => {
    if (!myRating) return;
    setSubmittingReview(true);
    setReviewError('');
    try {
      const token = localStorage.getItem('userToken');
      if (!token) throw new Error('Please sign in to review this product.');

      const res = await fetch(apiUrl(`/api/products/${product.id}/reviews`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ rating: myRating, comment: myComment.trim() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || 'Could not submit your review');

      setMyRating(0);
      setMyComment('');
      // Refetch reviews immediately so the newly published review appears live!
      loadReviews();
      loadReviewEligibility();
    } catch (err) {
      setReviewError(err.message);
    } finally {
      setSubmittingReview(false);
    }
  };

  /**
   * Answered Q&A, and the shopper's own pending question.
   *
   * Answered list comes from GET /api/products/:id/faqs (public, answered
   * only — an unanswered question is between the shopper and the seller
   * until there is something to show for it). Asking is a small modal
   * rather than inline, so it doesn't compete with the star-rating form a
   * few sections down.
   */
  const [faqs, setFaqs] = useState([]);
  const [faqsLoading, setFaqsLoading] = useState(true);
  const [showAskModal, setShowAskModal] = useState(false);
  const [questionText, setQuestionText] = useState('');
  const [submittingQuestion, setSubmittingQuestion] = useState(false);
  const [questionError, setQuestionError] = useState('');
  const [questionSent, setQuestionSent] = useState(false);

  const loadFaqs = useCallback(async () => {
    if (!product?.id) return;
    if (wholesaleDetail) {setFaqs(product.raw?.faqs || []);setFaqsLoading(false);return;}
    setFaqsLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/products/${product.id}/faqs`));
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || 'Could not load Q&A');
      setFaqs(body.data?.faqs || []);
    } catch {
      setFaqs([]);
    } finally {
      setFaqsLoading(false);
    }
  }, [product?.id]);

  useEffect(() => { loadFaqs(); }, [loadFaqs]);

  const openAskModal = () => {
    setQuestionText('');
    setQuestionError('');
    setQuestionSent(false);
    setShowAskModal(true);
  };

  const submitQuestion = async () => {
    const question = questionText.trim();
    if (!question) return;
    setSubmittingQuestion(true);
    setQuestionError('');
    try {
      const token = localStorage.getItem('userToken');
      if (!token) throw new Error('Please sign in to ask a question.');

      const res = await fetch(apiUrl(`/api/products/${product.id}/faqs`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ question }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || 'Could not submit your question');

      setQuestionSent(true);
    } catch (err) {
      setQuestionError(err.message);
    } finally {
      setSubmittingQuestion(false);
    }
  };

  // The chosen variant's own photos (e.g. this colour) come first, then the product photos.
  const productImages = Array.isArray(product?.images) && product.images.length > 0
    ? product.images
    : [product?.image].filter(Boolean);
  const variantImages = selectedVariant?.images || [];
  const allImages = variantImages.length ? [...variantImages, ...productImages.filter((img) => !variantImages.includes(img))] : productImages;
  // Product videos come after the photos in the same gallery.
  const productVideos = Array.isArray(product?.videos) ? product.videos : [];
  const gallery = [...allImages.map((url) => ({ type: 'image', url })), ...productVideos.map((url) => ({ type: 'video', url }))];
  const activeMedia = gallery[activeImageIndex] || null;
  const activeImage = activeMedia?.type === 'image' ? activeMedia.url : (activeMedia ? null : product?.image);

  // A live Campaign deal, if this product has one right now — never
  // trusted from whatever the card that opened this page already had in
  // memory, since a deal can start or end between browsing and opening.
  const [campaignDeal, setCampaignDeal] = useState(null);
  const campaignPriceForVariant = campaignDeal?.discountValue != null && selectedPrice != null
    ? Math.round(Number(selectedPrice) * (1 - Number(campaignDeal.discountValue) / 100) * 100) / 100
    : campaignDeal?.price;
  // Same reference as the price line: during a deal the struck price is the seller's price, otherwise the MRP (QA #1).
  const savingPercent = campaignDeal ? discountPercent(selectedPrice, campaignPriceForVariant) : discountPercent(selectedMrp, selectedPrice);
  // Live, server-resolved return terms for the selected physical retail product.
  const [returnInfo, setReturnInfo] = useState(null);
  // Easy Returns config from the live product; when set, Add to Cart / Buy Now open the purchase popup.
  const [easyReturns, setEasyReturns] = useState(null);
  const [returnSheet, setReturnSheet] = useState(null); // null | 'cart' | 'buy'
  useEffect(() => {
    if (!product?.id || wholesaleDetail) return;
    setReturnInfo(null);
    setEasyReturns(null);
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(apiUrl(`/api/products/${product.id}`));
        const data = await res.json();
        if (!cancelled) {
          if (Array.isArray(data?.variants)) {
            setLoadedVariants(data.variants.map((variant) => ({ ...variant, id: String(variant._id) })));
            setLoadedProductId(String(product.id));
          }
          setCampaignDeal(data?.campaignPrice ? {
            price: data.campaignPrice, discountValue: data.campaignDiscountValue, title: data.campaignTitle,
          } : null);
          setReturnInfo(data?.returnPolicy || null);
          setEasyReturns(data?.easyReturns?.enabled && !isDigital ? data.easyReturns : null);
        }
      } catch { /* leave it purchasable rather than blocking on a network blip */ }
    })();
    return () => { cancelled = true; };
  }, [product?.id]);

  /**
   * What delivery this customer can actually get for this item.
   *
   * Asked with the quantity on screen, because three of something is a
   * different question from one when only two are in stock — which is exactly
   * the sort of promise a listing badge cannot make and a product page must.
   */
  const deliveryPoint = getDeliveryPoint();
  const isEcom = product?.type === 'ecommerce';
  const { options: deliveryOptions, loading: deliveryLoading } =
    useProductDeliveryOptions(isEcom && !isDigital && wholesale.mode === 'retail' ? product?.id : null, deliveryPoint, Math.max(1, wholesale.mode === 'wholesale' ? wholesale.quantity : qty), selectedVariantId || null);
  const sameDay = deliveryOptions?.sameDay;

  useEffect(() => {
    const restoreVariant = () => {
      const first = productVariants[0];
      const requested = new URLSearchParams(window.location.search).get('variant');
      setSelectedVariantId(productVariants.some(item => String(item.id || item._id) === requested) ? requested : first ? String(first.id || first._id || '') : '');
    };
    restoreVariant();
    window.addEventListener('popstate', restoreVariant);window.addEventListener('app:locationchange',restoreVariant);
    return () => {window.removeEventListener('popstate',restoreVariant);window.removeEventListener('app:locationchange',restoreVariant);};
  }, [product?.id, loadedProductId]);
  useEffect(() => setQty(getItemQty(product?.id, selectedVariantId)), [product?.id, selectedVariantId]);

  /**
   * Coupons for this product's storefront, from the same endpoint the cart
   * uses. It needs a session because each coupon is checked against the
   * shopper's own cart, so a signed-out shopper is asked to sign in instead.
   */
  const couponChannel = product?.type === 'grocery' ? 'grocery' : 'ecommerce';
  const [offers, setOffers] = useState({ state: 'idle', items: [] });
  const [showOffers, setShowOffers] = useState(false);
  const offerCartRevision = JSON.stringify((serverCart?.items || []).map(item => [item.productId, item.variantId, item.qty, item.price]));
  useEffect(() => {
    const token = currentUser ? localStorage.getItem('userToken') : null;
    if (!product?.id || isDigital || !token) { setOffers({ state: token ? 'idle' : 'signed-out', items: [] }); return; }
    let cancelled = false;
    setOffers({ state: 'loading', items: [] });
    (async () => {
      try {
        const res = await fetch(apiUrl(`/api/coupons/available?channel=${couponChannel}`), { headers: { Authorization: `Bearer ${token}` } });
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) throw new Error(body.message || 'Offers could not be loaded.');
        setOffers({ state: 'ready', cartSubtotal: body.meta?.cartSubtotal, items: (Array.isArray(body.data) ? body.data : []).filter((coupon) => coupon.isPublic !== false) });
      } catch (error) {
        if (!cancelled) setOffers({ state: 'error', items: [], message: error.message });
      }
    })();
    return () => { cancelled = true; };
  }, [product?.id, couponChannel, currentUser, isDigital, offerCartRevision, showOffers]);

  // Related products (others)
  // Related items come from the same storefront as the product being viewed.
  const { products: catalogue } = useProducts({ type: selectedProduct?.type, limit: 12, enabled: wholesale.mode === 'retail' });
  const wholesaleRelated = useWholesaleRecommendations(wholesale.mode === 'wholesale', product?.id);
  const related = (wholesale.mode === 'wholesale' ? wholesaleRelated : catalogue || []).filter((p) => p.id !== product?.id).slice(0, 8);

  if (!product) return null;

  // Size / Colour … as buttons when the options tell every variant apart; otherwise the plain variant list.
  const optionGroups = variantOptionGroups(productVariants);
  const chooseVariant = (id) => {
    const params = new URLSearchParams(window.location.search);
    params.set('variant', id);
    window.history.pushState(deeperProductState(), '', window.location.pathname + '?' + params);
    setSelectedVariantId(id);
    window.dispatchEvent(new Event('app:locationchange'));
  };

  /** Guests go straight to sign-up; afterwards the item is in their cart and `next` opens. */
  const guestSignUp = (next, returnOption) => {
    if (currentUser) return false;
    setCartActionError('');
    setReturnSheet(null);
    startGuestPurchase({ productId: product.id, variantId: selectedVariantId, type: product.type, next, returnOption: typeof returnOption === 'string' ? returnOption : undefined });
    return true;
  };

  const handleAddToCart = async (returnOption) => {
    if (cartActionPending || wholesale.mode !== 'retail' || !retailAvailable || wholesaleDetail) return;
    if (easyReturns && typeof returnOption !== 'string') { setCartActionError(''); setReturnSheet('cart'); return; }
    if (guestSignUp('cart', returnOption)) return;
    setCartActionPending(true);
    setCartActionError('');
    const result = await addToCart(product.id, 1, selectedVariantId || undefined, typeof returnOption === 'string' ? { returnOption } : {});
    setCartActionPending(false);
    if (!result?.ok) {
      setCartActionError(result?.message || 'Could not add this item to your cart. Please try again.');
      return;
    }
    setReturnSheet(null);
    // Only reflect a quantity the server actually accepted. The previous
    // optimistic increment turned the CTA into “GO TO CART (1)” after a failed
    // request, which then led to an empty basket.
    setQty(result.data?.items?.find((item) => String(item.productId) === String(product.id)
      && String(item.variantId || '') === String(result.variantId || ''))?.qty || 1);
  };

  /**
   * Share this product. The address bar already identifies it (?product=…,
   * plus the chosen variant and retail/wholesale mode), so the link opens the
   * same page. Uses the phone's share sheet when there is one, otherwise
   * copies the link.
   */
  const shareProduct = async () => {
    const url = window.location.href;
    const data = { title: product.name, text: `Check out ${product.name} on Bulkimart`, url };
    try {
      if (navigator.share && (!navigator.canShare || navigator.canShare(data))) { await navigator.share(data); return; }
      await navigator.clipboard.writeText(url);
      ui.notify('Product link copied.', { type: 'success' });
    } catch (error) {
      if (error?.name === 'AbortError') return; // the shopper closed the share sheet
      ui.notify('Could not share this product. Copy the link from the address bar instead.', { type: 'error' });
    }
  };

  const describeCoupon = (coupon) => {
    const saving = coupon.discountType === 'percentage' ? `${coupon.value}% off${coupon.maxDiscount ? ` (up to ${formatCurrency(coupon.maxDiscount)})` : ''}`
      : coupon.discountType === 'free_shipping' ? 'Free delivery' : `${formatCurrency(coupon.value)} off`;
    return `${saving}${coupon.minOrderValue ? ` on orders above ${formatCurrency(coupon.minOrderValue)}` : ''}`;
  };
  const offerSummary = offers.state === 'signed-out' ? 'Sign in to see coupons you can use.'
    : offers.state === 'loading' ? 'Checking offers…'
    : offers.state === 'error' ? 'Offers could not be loaded right now.'
    : offers.items.length ? `${offers.items.length} coupon${offers.items.length === 1 ? '' : 's'} · ${offers.items[0].code}: ${describeCoupon(offers.items[0])}`
    : 'No coupons are running right now.';

  /** Close the detail view and land on the basket. */
  const goToCart = () => {
    setSelectedProduct(null);
    setActiveNav('cart');
  };

  /**
   * Buy Now is Add to Cart followed by going straight there — so the add is
   * awaited rather than fired off. Navigating first would open the basket
   * before the server had the line, and the shopper would see it empty for
   * the moment it took to arrive.
   */
  const handleBuyNow = async (returnOption) => {
    if (cartActionPending || wholesale.mode !== 'retail' || !retailAvailable || wholesaleDetail) return;
    // Already in the cart: its return option can be changed there.
    if (easyReturns && (!currentUser || qty === 0) && typeof returnOption !== 'string') { setCartActionError(''); setReturnSheet('buy'); return; }
    if (guestSignUp('checkout', returnOption)) return;
    setCartActionPending(true);
    setCartActionError('');
    if (qty === 0) {
      const result = await addToCart(product.id, 1, selectedVariantId || undefined, typeof returnOption === 'string' ? { returnOption } : {});
      if (!result?.ok) {
        setCartActionPending(false);
        setCartActionError(result?.message || 'Could not add this item to your cart. Please try again.');
        return;
      }
    }
    setCartActionPending(false);
    setReturnSheet(null);
    setSelectedProduct(null);
    setActiveNav('checkout');
  };

  return (
    <div className="product-detail-page" data-purchase-mode={wholesale.mode}>
      {/* Sticky header bar */}
      <div className="pd-sticky-header">
        <button className="pd-back-btn" onClick={() => closeProduct(() => setSelectedProduct(null))} aria-label="Go back">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>
        <div className="pd-header-actions">
          <button className="pd-icon-btn" aria-label="Share" onClick={shareProduct}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" />
              <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" /><line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
            </svg>
          </button>
          <button
            className="pd-icon-btn"
            aria-label={isWishlisted(product.id) ? 'Remove from Wishlist' : 'Add to Wishlist'}
            aria-pressed={isWishlisted(product.id)} disabled={!retailAvailable}
            onClick={async () => {
              const r = await toggleWishlist(product.id);
              if (r && r.ok === false) ui.notify(r.message || 'Could not update your wishlist.');
            }}
          >
            <svg
              width="18" height="18" viewBox="0 0 24 24"
              fill={isWishlisted(product.id) ? '#ef4444' : 'none'}
              stroke={isWishlisted(product.id) ? '#ef4444' : 'currentColor'}
              strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
            >
              <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
            </svg>
          </button>
        </div>
      </div>

      {/* Product image hero */}
      <div className="pd-image-hero">
        {activeMedia?.type === 'video'
          ? <video key={activeMedia.url} src={activeMedia.url} className="pd-hero-img" controls playsInline preload="metadata" aria-label={`${product.name} video`} style={{ background: '#000', objectFit: 'contain' }} />
          : activeImage ? <img src={activeImage} alt={product.name} className="pd-hero-img" /> : <span className="pd-image-unavailable" role="img" aria-label="Product image unavailable">Image unavailable</span>}
        {/* Offer badge */}
        {/* Real saving against MRP for the selected variant, including a running deal. */}
        {wholesale.mode === 'retail' && savingPercent > 0 && <div className="pd-offer-badge">{savingPercent}% OFF</div>}
      </div>

      {/* Horizontal thumbnail gallery carousel */}
      {gallery.length > 1 && (
        <div className="pd-thumbnails-container">
          {gallery.map((item, idx) => (
            <button
              key={`${item.type}-${idx}`}
              type="button"
              className={`pd-thumbnail-btn ${activeImageIndex === idx ? 'active' : ''}`}
              onClick={() => {
                setActiveImageIndex(idx);
                if (item.type === 'image') {
                  const next = variantForImage(productVariants, selectedVariant, item.url);
                  if (next && variantId(next) !== String(selectedVariantId)) chooseVariant(variantId(next));
                }
              }}
              aria-label={item.type === 'video' ? `Play video ${idx - allImages.length + 1}` : undefined}
            >
              {item.type === 'video' ? (
                <span style={{ position: 'relative', display: 'block', width: '100%', height: '100%' }}>
                  <video src={`${item.url}#t=0.5`} muted playsInline preload="metadata" style={{ width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' }} />
                  <span aria-hidden="true" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 20, background: 'rgba(0,0,0,0.35)' }}>▶</span>
                </span>
              ) : (
                <img src={item.url} alt={`${product.name} ${idx + 1}`} />
              )}
            </button>
          ))}
        </div>
      )}

      {/* Product info card */}
      <div className="pd-info-card">
        <div className="pd-info-top">
          <div>
            <h1 className="pd-product-name">{product.name}</h1>
            <p className="pd-pack-info">{isDigital ? `Digital E-book · ${product.digital?.author || product.raw?.digital?.author || 'Author not listed'}` : wholesale.mode === 'wholesale' ? [product.category,selectedVariant?.name,selectedVariant?.unit].filter(Boolean).join(' · ') : variantPackLabel(selectedVariant || { unit: product.unit })}</p>
          </div>
          <button type="button" className="pd-view-details-btn" onClick={showProductInfo}>View details</button>
        </div>

        {optionGroups.map((group) => (
          <div key={group.code} className="pd-options">
            <span id={`pd-option-${group.code}`} className="pd-options-label">{group.label}</span>
            <div className="pd-options-row" role="group" aria-labelledby={`pd-option-${group.code}`}>
              {group.values.map(({ value, text }) => {
                const state = optionState(productVariants, selectedVariant, group.code, value);
                return (
                  <button key={value} type="button" className={`pd-option is-${state}`} aria-pressed={state === 'selected'} disabled={wholesale.pending} title={state === 'out' ? 'Out of stock' : undefined}
                    onClick={() => { const next = variantForOption(productVariants, selectedVariant, group.code, value); if (next && state !== 'selected') chooseVariant(variantId(next)); }}>
                    {text}{state === 'out' && <span className="pd-option-note"> (out of stock)</span>}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        {!optionGroups.length && productVariants.length > 1 && (
          <label style={{ display: 'grid', gap: 6, margin: '12px 0', color: '#172B4D', fontWeight: 700, fontSize: 13 }}>
            Choose pack / variant
            <select aria-label="Choose pack / variant" disabled={wholesale.pending} value={selectedVariantId} onChange={(event) => chooseVariant(event.target.value)} style={{ minHeight: 42, border: '1px solid #E2E8F0', borderRadius: 10, padding: '0 12px', background: '#fff', color: '#172B4D' }}>
              {productVariants.map((variant) => {
                const id = String(variant.id || variant._id || '');
                const attrs = (variant.attributes || []).map((attribute) => `${attribute.name}: ${attribute.value}`).join(', ');
                return <option key={id} value={id} disabled={!isDigital && Number(variant.stock) < 1}>{variant.name}{attrs ? ` · ${attrs}` : ''}{wholesale.mode === 'retail' ? ` · ${formatCurrency(campaignDeal?.discountValue != null ? Math.round(Number(variant.price) * (1 - Number(campaignDeal.discountValue) / 100) * 100) / 100 : variant.price)}` : ''}{!isDigital && Number(variant.stock) < 1 ? ' · Out of stock' : ''}</option>;
              })}
            </select>
          </label>
        )}

        {/* Rating row */}
        <div className="pd-rating-row">
          <Stars rating={ratingSummary.average} size={13} />
          <span className="pd-rating-count">{ratingSummary.count ? ratingSummary.average : '—'} ({ratingSummary.count} ratings)</span>
        </div>

        {/* Price row */}
        {wholesale.mode === 'retail' && <div className="pd-price-row">
          {campaignDeal ? (
            <>
              <span className="pd-price" style={{ color: '#b91c1c' }}>{formatCurrency(campaignPriceForVariant)}</span>
              <span className="pd-mrp"><s style={{ color: '#94a3b8' }}>{formatCurrency(selectedPrice)}</s></span>
              <span style={{ fontSize: 11.5, fontWeight: 900, color: '#b91c1c' }}>{campaignDeal.discountValue}% OFF</span>
            </>
          ) : (
            <>
              <span className="pd-price">{formatCurrency(selectedPrice)}</span>
              {selectedMrp > selectedPrice && (
                <span className="pd-mrp">MRP <s style={{ color: '#94a3b8' }}>{formatCurrency(selectedMrp)}</s></span>
              )}
            </>
          )}
        </div>}
        {wholesale.mode === 'retail' && campaignDeal?.title && (
          <p style={{ margin: '2px 0 0', fontSize: 11, fontWeight: 700, color: '#b91c1c' }}>🔥 {campaignDeal.title}</p>
        )}

        {!isDigital && <ProductWholesaleOffer wholesale={wholesale} />}
        {!isDigital && (!currentUser || /sign in|session|unauthorized|expired/i.test(wholesale.error)) && <button type="button" className="pd-wholesale-signin" onClick={signInForWholesale}>Sign in to buy Wholesale</button>}

        {/* Seller */}
        <p className="pd-seller-info">Sold by <strong>{product.sellerName}</strong></p>

        {wholesale.mode === 'retail' && <p style={{ margin: '8px 0 0', color: selectedStock > 0 ? '#64748B' : '#DC2626', fontSize: 12 }}>{isDigital ? (limitedEbook && !(selectedStock > 0) ? 'Sold out' : `Digital download · available after verified payment${limitedEbook ? ` · ${selectedStock} copies left` : ''}`) : selectedStock > 0 ? `${selectedStock} available` : 'Currently out of stock'}</p>}
      </div>

      {/* Offers section */}
      {!isDigital ? wholesale.mode === 'retail' && <div className="pd-section-card">
        <h3 className="pd-section-title">
          <span style={{ color: '#FF8500' }}>%</span> Offers &amp; Coupons
        </h3>
        <div className="pd-offer-row">
          <div className="pd-offer-icon">🎁</div>
          <div>
            <p className="pd-offer-headline">Promotions &amp; Coupons</p>
            <p className="pd-offer-subtext">{offerSummary}</p>
          </div>
        </div>
        <button type="button" className="pd-see-all-btn" onClick={() => {
          if (offers.state === 'signed-out') { ui.notify('Please sign in to see coupons.', { type: 'info' }); return; }
          setShowOffers(true);
        }}>See all offers →</button>
      </div> : (
        <div className="pd-section-card">
          <h3 className="pd-section-title">📘 E-book details</h3>
          <div style={{ fontSize: 12.5, color: '#475569', lineHeight: 1.6 }}>
            <div><strong>Author:</strong> {product.digital?.author || product.raw?.digital?.author || '—'}</div>
            <div><strong>Language:</strong> {product.digital?.language || product.raw?.digital?.language || '—'}</div>
            <div><strong>Format:</strong> PDF</div>
            {(product.digital?.licenseTerms || product.raw?.digital?.licenseTerms) && <div><strong>License:</strong> {product.digital?.licenseTerms || product.raw?.digital?.licenseTerms}</div>}
          </div>
        </div>
      )}

      {/*
        Delivery, for this address and this product.

        Everything here used to be painted in — "New Delhi, 110001", "Express
        30–60 min", "Standard 2–4 days" — regardless of who was looking or what
        they were looking at. It now shows the customer's own address and the
        server's verdict, including the reason when same-day is not on offer.
        A refusal with a reason is worth more than a missing row.
      */}
      {!isDigital && <div className="pd-section-card">
        <h3 className="pd-section-title">🚚 Delivery Details</h3>
        <div className="pd-delivery-row">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--primary-hover)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" /><circle cx="12" cy="10" r="3" /></svg>
          <div style={{ flex: 1 }}>
            <span className="pd-delivery-label">Deliver to</span>
            <span className="pd-delivery-address">
              {getLocationDisplayName(getSelectedAddress()) || 'Set your location'}
            </span>
          </div>
          <button className="pd-change-btn" onClick={() => setActiveNav('account')}>Change</button>
        </div>

        {isEcom && product?.fulfilledByBulkimart && (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', margin: '4px 0 6px', borderRadius: 999, background: '#e0e7ff', color: '#3730a3', fontSize: 12, fontWeight: 700 }}>
            ✓ Fulfilled by Bulkimart <span style={{ fontWeight: 500 }}>· stored, packed and shipped by Bulkimart</span>
          </div>
        )}
        {wholesale.mode === 'wholesale' && <p className="pd-description-text">Delivery availability and charges are confirmed for your address in the Wholesale cart.</p>}
        {wholesale.mode === 'retail' && isEcom && (
          deliveryPoint ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
              {/*
                Same-Day is shown only when it is genuinely on offer.

                It used to render greyed-out with the server's reason attached,
                on the theory that a stated refusal beats a missing row. For a
                product the customer is deciding about, that reads as a service
                being withheld — most of the reasons ("this store is not
                offering same-day delivery") are about a shop that simply never
                opted in, which is not news the shopper needs. Absent is the
                honest default; Scheduled below is what they actually get.
              */}
              {sameDay?.available && (
                <div style={{
                  display: 'flex', alignItems: 'flex-start', gap: 9, padding: '9px 11px',
                  borderRadius: 10, background: '#dcfce7',
                }}>
                  <span style={{ fontSize: 14 }}>⚡</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 800, color: '#166534' }}>
                      Same-day delivery
                    </div>
                    <div style={{ fontSize: 10.5, color: '#166534', marginTop: 1 }}>
                      Arrives by {formatTime12h(sameDay.promisedBy)}
                      {/* The premium, not the whole delivery line — same reason
                          the checkout writes it with a plus. */}
                      {' · +₹'}{sameDay.customerDeliveryCharge} for same-day
                    </div>
                  </div>
                </div>
              )}

              <div style={{
                display: 'flex', alignItems: 'flex-start', gap: 9, padding: '9px 11px',
                borderRadius: 10, background: '#f1f5f9',
              }}>
                <span style={{ fontSize: 14 }}>📦</span>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 800, color: '#334155' }}>Scheduled delivery</div>
                  <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 1 }}>
                    Sent by courier · the delivery date is shown once the seller ships
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div style={{
              padding: '10px 12px', borderRadius: 10, background: '#f1f5f9',
              fontSize: 11, color: '#64748b', fontWeight: 600, marginTop: 4,
            }}>
              Add a delivery address to see whether this can reach you today.
            </div>
          )
        )}
      </div>}

      {/*
        Return Policy — QUICK COMMERCE ONLY.
        `returnInfo` (= product.returnPolicy from the API) is only ever set
        for a grocery-type product, so this block simply never renders on
        an E-commerce product page. The day count is never computed here —
        it's whatever the server already resolved from Admin's Category
        Return Policy (product.controller.js::getProductById).
      */}
      {wholesale.mode === 'retail' && returnInfo && (
        <div className="pd-section-card">
          <h3 className="pd-section-title">Return Policy</h3>
          <div style={{
            display: 'flex', alignItems: 'center', gap: 9, padding: '9px 11px',
            borderRadius: 10, background: returnInfo.eligible ? '#dcfce7' : '#fee2e2',
          }}>
            <span style={{ fontSize: 14 }}>{returnInfo.eligible ? '✓' : '✕'}</span>
            <span style={{ fontSize: 12.5, fontWeight: 800, color: returnInfo.eligible ? '#166534' : '#991b1b' }}>
              {returnInfo.eligible ? `${returnInfo.returnWindowDays} Days Return Available` : 'Non-Returnable'}
            </span>
          </div>
        </div>
      )}

      {/* Tabs for description / details */}
      <div className="pd-section-card" style={{ paddingBottom: 0 }} ref={productInfoRef}>
        <div className="pd-tabs-row">
          {['desc', 'details'].map(t => (
            <button
              key={t}
              className={`pd-tab-btn ${activeTab === t ? 'active' : ''}`}
              onClick={() => setActiveTab(t)}
            >
              {t === 'desc' ? 'Description' : 'Product Info'}
            </button>
          ))}
        </div>

        <div className="pd-tab-content">
          {activeTab === 'desc' && (
            <p className="pd-description-text">
              {product.description || 'The seller has not added a description for this product yet.'}
            </p>
          )}
          {activeTab === 'details' && (
            <div>
              {/* Only facts the listing actually carries; rows without data are left out. */}
              {[
                ['Seller', product.sellerName],
                ['Category', typeof product.category === 'object' ? product.category?.name : product.category],
                ['Brand', product.brandName],
                ['Variant', selectedVariant?.name && selectedVariant.name !== 'Default' ? selectedVariant.name : ''],
                ['Weight', formatWeight(selectedVariant?.weight)],
                ['Sold per', selectedVariant?.unit || product.unit],
                ['SKU', selectedVariant?.sku || product.sku],
                ...(selectedVariant?.attributes || []).map(a => [a.name, a.value]),
                // Category details set by the seller (Fabric, RAM, Purity …), labelled and ordered by the server.
                ...(product.specifications || []).map(s => [s.label, s.value]),
                ['Country of origin', product.countryOfOrigin],
                ['Dispatch', Number.isInteger(product.dispatchDays) ? (product.dispatchDays === 0 ? 'Ships the same day' : `Ships within ${product.dispatchDays} day${product.dispatchDays === 1 ? '' : 's'}`) : ''],
                ['Fulfillment', wholesale.mode === 'wholesale' ? 'Wholesale · confirmed at checkout' : isDigital ? 'Digital download after payment' : 'See Delivery Details above for your address'],
              ].filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '').map(([k, v], i) => (
                <div key={`${k}-${i}`} className="pd-info-row">
                  <span className="pd-info-key">{k}</span>
                  <span className="pd-info-val">{v}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* You may also like */}
      <div className="pd-section-card">
        <h3 className="pd-section-title">You may also like</h3>
        <div className="pd-related-scroll">
          {related.map(rp => (
            <div
              key={rp.id}
              className="pd-related-card"
              onClick={() => wholesale.mode === 'wholesale' ? openWholesaleProduct(rp.id,rp.variantId) : setSelectedProduct(rp)}
            >
              <div className="pd-related-img-wrap">
                {rp.image ? <img src={rp.image} alt={rp.name} className="pd-related-img" /> : <span className="pd-image-unavailable" role="img" aria-label="Product image unavailable">Image unavailable</span>}
              </div>
              <div className="pd-related-info">
                <p className="pd-related-name">{rp.name}</p>
                <p className="pd-related-pack">{wholesale.mode === 'wholesale' ? rp.variants?.[0]?.unit : variantPackLabel(rp.variants?.[0] || { unit: rp.unit })}</p>
                <div className="pd-related-footer">
                  <span className="pd-related-price">{wholesale.mode === 'wholesale' ? 'From '+formatCurrency(rp.startingPrice) : formatCurrency(rp.price)}</span>
                  <button
                    className="pd-related-add"
                    onClick={e => { e.stopPropagation();if(wholesale.mode === 'wholesale')openWholesaleProduct(rp.id,rp.variantId);else addToCart(rp); }}
                    aria-label={`${wholesale.mode === 'wholesale' ? 'View Wholesale offer for' : 'Add'} ${rp.name}`}
                  >
                    +
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Q&A Section */}
      <div className="pd-section-card">
        <h3 className="pd-section-title">Questions &amp; Answers</h3>
        {faqsLoading ? (
          <p style={{ fontSize: 12.5, color: '#64748b', textAlign: 'center', padding: '12px 0' }}>
            Loading questions…
          </p>
        ) : faqs.length === 0 ? (
          <p style={{ fontSize: 12.5, color: '#94a3b8', padding: '4px 0 8px' }}>
            {wholesaleDetail ? 'No answered questions are available for this product yet.' : 'No questions answered yet — be the first to ask.'}
          </p>
        ) : (
          faqs.map((faq) => (
            <div key={faq._id} className="pd-faq-item">
              <p className="pd-faq-q">Q. {faq.question}</p>
              <p className="pd-faq-a">{faq.answer}</p>
            </div>
          ))
        )}
        {retailAvailable && !wholesaleDetail && <button className="pd-see-all-btn" onClick={openAskModal}>Ask a question →</button>}
      </div>

      {/* Ratings & Reviews — approved reviews only, straight from the server */}
      <div className="pd-section-card">
        <h3 className="pd-section-title">Ratings &amp; Reviews</h3>

        <div className="pd-rating-summary">
          <div className="pd-rating-big">
            <span className="pd-rating-score">{ratingSummary.count ? ratingSummary.average : '—'}</span>
            <Stars rating={ratingSummary.average} size={16} />
            <span className="pd-rating-total">
              {ratingSummary.count} {ratingSummary.count === 1 ? 'rating' : 'ratings'}
            </span>
          </div>
          <div className="pd-rating-bars">
            {ratingSummary.breakdown.map(rd => (
              <RatingBar key={rd.star} label={String(rd.star)} pct={rd.percent} count={rd.count} />
            ))}
          </div>
        </div>

        {/* Write a review: verified purchases only, so the box is shown only when the server says this customer may review. */}
        {retailAvailable && !wholesaleDetail && !reviewEligibility?.canReview && (
          <p className="pd-rate-prompt">
            {!currentUser ? 'Sign in and buy this product to review it.'
              : reviewEligibility?.reason === 'REVIEW_ALREADY_SUBMITTED' ? 'Thanks — you have already reviewed this product.'
                : reviewEligibility?.reason === 'REVIEW_OWN_PRODUCT' ? 'You cannot review a product from your own store.'
                  : 'Only customers who received this product can review it.'}
          </p>
        )}
        {retailAvailable && !wholesaleDetail && reviewEligibility?.canReview && <>
        <p className="pd-rate-prompt">
          {myRating ? 'Your rating — add a comment below' : 'Tap to rate this product'}
        </p>
        <div className="pd-rate-stars">
          {[1, 2, 3, 4, 5].map(i => (
            <svg
              key={i}
              onClick={() => retailAvailable && setMyRating(i)}
              role="button"
              aria-label={`Rate ${i} star${i === 1 ? '' : 's'}`}
              width="32" height="32" viewBox="0 0 24 24"
              fill={i <= myRating ? '#f59e0b' : '#e2e8f0'}
              stroke="none"
              style={{ cursor: 'pointer' }}
            >
              <polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26" />
            </svg>
          ))}
        </div>

        {retailAvailable && myRating > 0 && (
          <div style={{ marginTop: 12 }}>
            <textarea
              value={myComment}
              onChange={(e) => setMyComment(e.target.value)}
              placeholder="What did you think of it? (optional)"
              rows={3}
              style={{
                width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 12,
                border: '1.5px solid #e2e8f0', fontSize: 13, fontFamily: 'inherit', resize: 'vertical',
              }}
            />
            {reviewError && (
              <p style={{ margin: '8px 0 0', fontSize: 12, color: '#b91c1c' }}>{reviewError}</p>
            )}
            <button
              onClick={submitReview}
              disabled={submittingReview}
              style={{
                marginTop: 10, width: '100%', padding: '12px 0', borderRadius: 12, border: 'none',
                background: submittingReview ? '#94a3b8' : 'var(--primary)', color: '#fff',
                fontSize: 13, fontWeight: 900, cursor: submittingReview ? 'not-allowed' : 'pointer',
              }}
            >
              {submittingReview ? 'Submitting…' : 'Submit Review'}
            </button>
          </div>
        )}

        </>}
        {/* Individual reviews */}
        <div style={{ marginTop: 16 }}>
          {reviewsLoading ? (
            <p style={{ fontSize: 12.5, color: '#64748b', textAlign: 'center', padding: '16px 0' }}>
              Loading reviews…
            </p>
          ) : reviews.length === 0 ? (
            <p style={{ fontSize: 12.5, color: '#94a3b8', textAlign: 'center', padding: '16px 0' }}>
              {wholesaleDetail ? 'No approved reviews are available for this product yet.' : 'No reviews yet — be the first to review this product.'}
            </p>
          ) : (
            reviews.map((rev) => (
              <div key={rev._id} className="pd-review-item">
                <div className="pd-review-header">
                  <div className="pd-reviewer-avatar">{(rev.userName || 'S').charAt(0).toUpperCase()}</div>
                  <div>
                    <span className="pd-reviewer-name">{rev.userName}</span>
                    <Stars rating={rev.rating} size={11} />
                  </div>
                  <span className="pd-review-date">
                    {rev.createdAt
                      ? formatDate(rev.createdAt)
                      : ''}
                  </span>
                </div>
                {rev.comment && <p className="pd-review-text">{rev.comment}</p>}

                {Array.isArray(rev.images) && rev.images.length > 0 && (
                  <div style={{ display: 'flex', gap: 8, marginTop: 10, overflowX: 'auto', paddingBottom: 4 }}>
                    {rev.images.map((imgUrl, imgIdx) => (
                      <img
                        key={imgIdx}
                        src={imgUrl}
                        alt={`Review photo ${imgIdx + 1}`}
                        style={{
                          width: 72,
                          height: 72,
                          borderRadius: 10,
                          objectFit: 'cover',
                          border: '1.5px solid #e2e8f0',
                          cursor: 'pointer',
                          boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
                        }}
                        onClick={() => window.open(imgUrl, '_blank')}
                      />
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {/* Spacer for sticky CTA */}
      <div style={{ height: 90 }} />

      {/* Sticky bottom CTA — the price is not repeated here; it already sits
          in the product header a few hundred pixels up, and this bar is for
          the two decisions a shopper makes at this point. */}
      {cartActionError && (
        <div className="cart-action-feedback" role="alert" style={{ position: 'absolute', left: 12, right: 12, bottom: 72, zIndex: 101 }}>
          {cartActionError}
        </div>
      )}
      {/* Wholesale results show beside the buttons that caused them; the
          offer panel above is usually scrolled out of view by then. */}
      {wholesale.mode === 'wholesale' && (wholesale.error || wholesale.message) && (
        <div className={`pd-wholesale-feedback ${wholesale.error ? 'is-error' : 'is-success'}`} role={wholesale.error ? 'alert' : 'status'}>
          {wholesale.error || wholesale.message}
        </div>
      )}
      <div className="pd-sticky-cta">
        {wholesale.mode === 'wholesale' ? <>
          {wholesale.cartQty > 0
            ? <button type="button" className="pd-flipkart-btn go-cart" disabled={wholesale.pending} onClick={wholesale.openCart}>Go to Wholesale Cart ({wholesale.cartQty})</button>
            : <button type="button" className="pd-flipkart-btn add-cart" disabled={!wholesale.canPurchase} onClick={() => wholesale.add()}>{wholesale.pending ? 'Adding…' : 'Add to Wholesale Cart'}</button>}
          <button type="button" className="pd-flipkart-btn buy-now" disabled={!wholesale.canBuyNow} onClick={() => wholesale.buyNow()}>{wholesale.pending ? 'Please wait…' : 'Buy Wholesale Now'}</button>
        </> : (
          <>
            {qty === 0 ? (
              <button className="pd-flipkart-btn add-cart" onClick={handleAddToCart} disabled={cartActionPending || !(selectedStock > 0) || (productVariants.length > 1 && !selectedVariantId)}>
                <CartIcon />
                {cartActionPending ? 'ADDING…' : 'ADD TO CART'}
              </button>
            ) : (
              <button className="pd-flipkart-btn go-cart" onClick={goToCart}>
                <CartIcon />
                GO TO CART ({qty})
              </button>
            )}

            <button className="pd-flipkart-btn buy-now" onClick={handleBuyNow} disabled={cartActionPending || !(selectedStock > 0) || (productVariants.length > 1 && !selectedVariantId)}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
              </svg>
              {cartActionPending ? 'PLEASE WAIT…' : 'BUY NOW'}
            </button>
          </>
        )}
      </div>

      {/* All offers sheet */}
      {showOffers && (
        <ModalPortal
          onClick={() => setShowOffers(false)}
          style={{ position: 'absolute', inset: 0, background: 'rgba(15, 23, 42, 0.65)', zIndex: 1000, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', padding: '16px 12px', boxSizing: 'border-box' }}
        >
          <div role="dialog" aria-label="Offers and coupons" onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: 440, maxHeight: '75%', overflowY: 'auto', background: '#fff', borderRadius: 20, padding: '18px 16px', boxSizing: 'border-box' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <h3 style={{ margin: 0, fontSize: 16, color: '#172B4D' }}>Offers &amp; Coupons</h3>
              <button type="button" aria-label="Close offers" onClick={() => setShowOffers(false)} style={{ border: 0, background: 'transparent', fontSize: 20, cursor: 'pointer' }}>×</button>
            </div>
            {offers.state === 'loading' && <p role="status">Checking offers…</p>}
            {offers.state === 'error' && <p role="alert">{offers.message || 'Offers could not be loaded right now.'}</p>}
            {offers.state === 'ready' && !offers.items.length && <p>No coupons are running right now.</p>}
            {offers.items.map((coupon) => (
              <div key={coupon.code} style={{ border: '1px dashed #FDBA74', borderRadius: 12, padding: 12, marginBottom: 10, background: '#FFF7ED' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                  <strong style={{ fontSize: 14, letterSpacing: 0.5, color: '#C2410C' }}>{coupon.code}</strong>
                  <span style={{ fontSize: 11, fontWeight: 700, color: coupon.applicable ? '#15803D' : '#64748B' }}>{coupon.applicable ? 'Applies to your cart' : offers.cartSubtotal === 0 ? 'Check in cart' : 'Not usable yet'}</span>
                </div>
                {coupon.title && <p style={{ margin: '6px 0 0', fontSize: 13, fontWeight: 700, color: '#172B4D' }}>{coupon.title}</p>}
                <p style={{ margin: '4px 0 0', fontSize: 12.5, color: '#475569' }}>{describeCoupon(coupon)}</p>
                {!coupon.applicable && offers.cartSubtotal !== 0 && coupon.reason && <p style={{ margin: '4px 0 0', fontSize: 11.5, color: '#64748B' }}>{coupon.reason}</p>}
                {coupon.expiresAt && <p style={{ margin: '4px 0 0', fontSize: 11, color: '#94A3B8' }}>Valid till {formatDate(coupon.expiresAt)}</p>}
              </div>
            ))}
            <p style={{ margin: '6px 0 0', fontSize: 11.5, color: '#64748B' }}>{offers.cartSubtotal === 0 ? 'Add this product to your cart to check coupon eligibility. The best eligible offer is applied automatically.' : 'Offers are checked against your current cart. The best eligible offer is applied automatically; you can change or remove it at checkout.'}</p>
          </div>
        </ModalPortal>
      )}

      {/* Ask a Question modal */}
      {showAskModal && (
        <ModalPortal
          className="user-action-modal"
          onClick={() => !submittingQuestion && setShowAskModal(false)}
          style={{
            position: 'absolute',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            zIndex: 1000,
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'center',
            padding: '16px 12px 16px 12px',
            boxSizing: 'border-box',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 440,
              background: '#fff',
              borderRadius: 20,
              padding: 18,
              boxSizing: 'border-box',
              maxHeight: '90%',
              overflowY: 'auto',
              boxShadow: '0 8px 30px rgba(0,0,0,0.25)',
              scrollbarWidth: 'none',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: '#0f172a' }}>Ask a question</h3>
              <button
                onClick={() => setShowAskModal(false)}
                style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: '#64748b' }}
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            {questionSent ? (
              <div style={{ textAlign: 'center', padding: '20px 0' }}>
                <p style={{ fontSize: 13.5, color: '#166534', fontWeight: 700, margin: '0 0 16px' }}>
                  Thank you! Your question has been submitted and a seller will answer it soon.
                </p>
                <button
                  onClick={() => setShowAskModal(false)}
                  style={{ padding: '10px 20px', borderRadius: 10, border: 'none', background: 'var(--primary)', color: '#fff', fontWeight: 800, cursor: 'pointer' }}
                >
                  Close
                </button>
              </div>
            ) : (
              <>
                <p style={{ fontSize: 12, color: '#64748b', margin: '0 0 10px' }}>
                  Asking about <strong>{product.name}</strong>
                </p>
                <textarea
                  value={questionText}
                  onChange={(e) => setQuestionText(e.target.value)}
                  placeholder="e.g. Does this come with a warranty?"
                  rows={3}
                  style={{
                    width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 12,
                    border: '1.5px solid #e2e8f0', fontSize: 13, fontFamily: 'inherit', resize: 'vertical',
                  }}
                />
                {questionError && (
                  <p style={{ margin: '8px 0 0', fontSize: 12, color: '#b91c1c' }}>{questionError}</p>
                )}
                <div className="user-form-actions" style={{ display: 'flex', gap: 10, marginTop: 14 }}>
                  <button
                    onClick={() => setShowAskModal(false)}
                    disabled={submittingQuestion}
                    style={{
                      flex: 1, padding: '12px 0', borderRadius: 12, border: '1.5px solid #e2e8f0',
                      background: '#fff', color: '#475569', fontSize: 13, fontWeight: 800, cursor: 'pointer',
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    onClick={submitQuestion}
                    disabled={submittingQuestion || !questionText.trim()}
                    style={{
                      flex: 1, padding: '12px 0', borderRadius: 12, border: 'none',
                      background: submittingQuestion || !questionText.trim() ? '#94a3b8' : 'var(--primary)',
                      color: '#fff', fontSize: 13, fontWeight: 900,
                      cursor: submittingQuestion || !questionText.trim() ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {submittingQuestion ? 'Submitting…' : 'Submit Question'}
                  </button>
                </div>
              </>
            )}
          </div>
        </ModalPortal>
      )}
      <EasyReturnsSheet
        open={Boolean(returnSheet)}
        onClose={() => { if (!cartActionPending) { setReturnSheet(null); setCartActionError(''); } }}
        product={product}
        image={product?.image || product?.images?.[0] || product?.raw?.images?.[0]}
        variants={productVariants}
        selectedVariantId={selectedVariantId}
        onVariantChange={setSelectedVariantId}
        basePrice={campaignDeal ? campaignPriceForVariant : selectedPrice}
        mrp={selectedMrp}
        easyReturns={easyReturns}
        actionLabel={returnSheet === 'buy' ? 'Continue to buy' : 'Add to cart'}
        pending={cartActionPending}
        error={returnSheet ? cartActionError : ''}
        onConfirm={(option) => (returnSheet === 'buy' ? handleBuyNow(option) : handleAddToCart(option))}
      />
    </div>
  );
};

export default ProductDetailPage;
