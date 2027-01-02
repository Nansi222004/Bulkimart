import { easyReturnsFormDefaults, easyReturnsFormFromProduct, easyReturnsPayload } from '../components/EasyReturnsFields';
import { payoutIntent } from '../utils/payoutIntent';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { sellerStepIssues } from '../utils/onboardingValidation';
import { boundedFetch, portalRequest, clearPortalRequests } from '../../../utils/portalRequests';
import { readSellerFinances } from '../utils/sellerFinanceRead';
import React, { createContext, useState, useContext, useEffect, useCallback } from 'react';

// Import image assets for product listings
import { apiUrl } from '../../../utils/api';
import { socket, connectSocket, disconnectSocket } from '../../../utils/socket';
import { stopRing } from '../../../utils/notificationSoundManager';
import { initPushNotifications, deregisterPushToken, getPushDeviceId } from '../../../utils/firebaseMessaging';
import { forgetReferralCode, savedReferralCode } from '../../../utils/referralCode';
import {
  clearSellerDraft,
  getSellerDraftKey,
  readSellerDraft,
  readSellerSessionDraft,
  selectedModesToChannels,
  writeSellerDraft,
  writeSellerSessionDraft,
} from '../utils/onboardingDraft';
import { normalizePhoneInput, normalizeSellerIntent, safeErrorMessage, sellerOtpPayload } from '../utils/sellerAuth';
import { SELLER_SESSION_CHANGED as SESSION_CHANGED, saveSellerSession } from '../../../utils/portalSession';
import { formatDate } from '../../../utils/dateFormat';

const SellerContext = createContext();
const getUserId = (profile) => {
  const id = profile?._id || profile?.id || profile?.userId?._id || profile?.userId;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
};
/**
 * The single variant an e-book is sold as. Stock is the seller's copy limit
 * (sent with digital.stockTracked); MRP defaults to the selling price.
 */
const ebookVariant = (form, variantId) => ({
  ...(variantId ? { _id: variantId } : {}),
  name: 'E-book',
  price: Number(form.ebookPrice),
  mrp: form.ebookMrp !== '' && form.ebookMrp !== undefined ? Number(form.ebookMrp) : Number(form.ebookPrice),
  stock: Number(form.ebookStock),
  unit: 'piece',
});

// Phone file pickers often hand over a PDF with no type; label it before upload.
const asPdfUpload = (file) => (file && !file.type ? new File([file], file.name, { type: 'application/pdf' }) : file);

const getBrowserStorage = () => {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
};

// Category details (checked by the server against the category's Admin configuration) and the common listing
// fields: HSN, barcode / GTIN, country of origin and dispatch time.
const appendListingDetails = (fd, form) => {
  fd.append('specs', JSON.stringify(form.specs || {}));
  for (const key of ['hsnCode', 'barcode', 'countryOfOrigin', 'dispatchDays']) fd.append(key, String(form[key] ?? '').trim());
  // Packed size in cm: all three or none (an empty object clears a saved size).
  const pkg = { length: form.pkgLength, breadth: form.pkgBreadth, height: form.pkgHeight };
  fd.append('dimensions', JSON.stringify(Object.values(pkg).every((v) => v === undefined || v === null || String(v).trim() === '')
    ? {} : Object.fromEntries(Object.entries(pkg).map(([k, v]) => [k, Number(v)]))));
  // Drafts: "Save as draft" on a new listing, "Publish" on a saved draft (the server ignores either elsewhere).
  if (form.saveMode === 'draft') fd.append('saveAsDraft', 'true');
  if (form.saveMode === 'publish') fd.append('publish', 'true');
  // Product videos already uploaded to the server (ProductVideosField). Only sent once the form knows the
  // product's videos, so an edit opened without them can never wipe the saved ones.
  if (Array.isArray(form.videos)) fd.append('videos', JSON.stringify(form.videos));
};

export const SellerProvider = ({ children }) => {
  const ui = useFeedback();
  const [userProfile, setUserProfile] = useState(() => {
    try { return JSON.parse(localStorage.getItem('sellerUserProfile') || 'null'); } catch { return null; }
  });
  const userId = getUserId(userProfile);
  const draftKey = getSellerDraftKey(userId);
  const [draftIdentityKey, setDraftIdentityKey] = useState(draftKey);
  const [initialDraft] = useState(() => readSellerDraft(getBrowserStorage(), draftKey));
  const [initialSessionDraft] = useState(() => readSellerSessionDraft(draftKey));
  const submitSellerApplicationLock = React.useRef(false);
  // True once the registration details are saved and only the joining fee (then Submit) is left.
  const [joiningFeeStep, setJoiningFeeStep] = useState(false);

  // GLOBAL STATES
  const [isOnboarded, setIsOnboarded] = useState(false);
  const [onboardingStep, setOnboardingStep] = useState(() => initialSessionDraft?.step || Math.min(initialDraft?.step || 1, 3));
  const [selectedTypes, setSelectedTypes] = useState(() => initialSessionDraft?.selectedTypes || initialDraft?.selectedTypes || ['ecommerce']); // can contain 'ecommerce', 'quick'
  const [activeMode, setActiveMode] = useState('ecommerce'); // 'ecommerce' | 'quick'

  // The panel toggle says "Quick"; the database calls that channel `grocery`.
  // One place to translate, so nothing downstream has to remember the mapping.
  const CHANNEL_OF_MODE = { ecommerce: 'ecommerce', quick: 'grocery' };
  const activeChannel = CHANNEL_OF_MODE[activeMode] || 'ecommerce';
  const getTabFromPath = () => {
    const pathname = window.location.pathname;
    const parts = pathname.split('/').filter(Boolean);
    // This context only runs once signed in: a leftover /seller/login (or /register) address means the dashboard.
    if (parts[0] === 'seller' && ['login', 'register', 'signin', 'sign-in'].includes(parts[1])) {
      return 'dashboard';
    }
    if (parts[1] && parts[0] === 'seller') return parts[1];
    return 'dashboard';
  };

  const [activeTab, setActiveTabState] = useState(getTabFromPath);

  useEffect(() => {
    const syncTabFromUrl = () => {
      const parts = window.location.pathname.split('/').filter(Boolean);
      if (parts[0] === 'seller' && ['login', 'register', 'signin', 'sign-in'].includes(parts[1])) {
        window.history.replaceState(null, '', '/seller' + window.location.search);
      }
      setActiveTabState(getTabFromPath());
    };
    syncTabFromUrl();
    window.addEventListener('popstate', syncTabFromUrl);
    return () => window.removeEventListener('popstate', syncTabFromUrl);
  }, []);

  const setActiveTab = (tabId) => {
    detailGeneration.current++; setSelectedOrder(null); setOrderDetailId(null); setOrderDetailLoading(false); setOrderDetailError('');
    const newPath = tabId === 'dashboard' ? '/seller' : `/seller/${tabId}`;
    if (window.location.pathname !== newPath) {
      window.history.pushState(null, '', newPath);
    }
    setActiveTabState(tabId);
  };
  const [toastMessage, setToastMessage] = useState('');

  // ONBOARDING FORM STATE
  const [otpSent, setOtpSent] = useState(false);
  const [sellerPhone, setSellerPhone] = useState('');
  const [otpVerified, setOtpVerified] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpLength, setOtpLength] = useState(4);
  const [otpTimer, setOtpTimer] = useState(0);
  // Set when /api/auth/seller/send-otp (or verify) reports this phone has
  // never registered on the customer shopping app — the seller entry point checks,
  // never auto-creates, an account. SellerLoginPage.jsx renders a dedicated
  // "not a member" screen instead of the phone/OTP form while this is true.
  const [notAMember, setNotAMember] = useState(false);
  const [aadhaarVerified, setAadhaarVerified] = useState(() => Boolean(initialSessionDraft?.aadhaarVerified));
  const [aadhaarVerifying, setAadhaarVerifying] = useState(false);
  const [aadhaarNo, setAadhaarNo] = useState(() => initialSessionDraft?.aadhaarNo || '');

  const [bizForm, setBizForm] = useState(() => ({
    storeName: initialDraft?.bizForm?.storeName || '',
    vendorType: initialDraft?.bizForm?.vendorType || 'General Vendor',
    category: initialDraft?.bizForm?.category || 'Groceries',
    description: initialDraft?.bizForm?.description || '',
    pickupEmail: '',
    leaderName: '',
    ...initialSessionDraft?.bizForm,
  }));

  /**
   * The store address, plus where it actually is.
   *
   * The defaults used to be 'Delhi' / 'New Delhi', which quietly filed every
   * seller who skipped the field under a city they had never been to.
   */
  const [addressForm, setAddressForm] = useState(() => ({
    street: '',
    landmark: '',
    state: '',
    district: '',
    pincode: '',
    lat: undefined,
    lng: undefined,
    accuracy: undefined,
    source: undefined,
    formatted: '',
    ...initialSessionDraft?.addressForm,
  }));

  const [bankForm, setBankForm] = useState(() => ({
    holderName: '',
    bankName: '',
    accountNumber: '',
    ifscCode: '',
    ...initialSessionDraft?.bankForm,
  }));

  // Real File objects picked from the user's device (not placeholders).
  const [uploadedDocs, setUploadedDocs] = useState(() => ({
    aadhaarFront: null,
    aadhaarBack: null,
    pan: null,
    passbook: null,
    businessCert: null,
    ...initialSessionDraft?.uploadedDocs,
  }));

  const [panNumber, setPanNumber] = useState(() => initialSessionDraft?.panNumber || '');
  const [gstDecision, setGstDecision] = useState(() => ({ choice: '', gstin: '', contactName: '', message: '', consent: false, ...initialSessionDraft?.gstDecision }));
  // Default delivery method for Shop All products, chosen at registration, changeable later from Store profile (Easy Ship / Self Delivery / FBB).
  // The registered default delivery method, read-only, with what it still needs (GET /api/sellers/me → deliveryDefault).
  const [sellerDeliveryDefault, setSellerDeliveryDefault] = useState(null);
  const [deliveryChoice, setDeliveryChoice] = useState(() => ({ method: '', fbbChargesAccepted: false, ...initialSessionDraft?.deliveryChoice }));
  // Quick Commerce delivery radius (km) chosen at registration; required for Quick Commerce stores.
  const [quickRadius, setQuickRadius] = useState(() => (initialSessionDraft?.quickRadius != null ? String(initialSessionDraft.quickRadius) : ''));

  // Live application state returned by the backend
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submittedSeller, setSubmittedSeller] = useState(null);

  const [applicationId] = useState(() => 'APP' + Math.floor(10000000 + Math.random() * 90000000));
  const [applicationDate] = useState(() => formatDate(new Date()));

  useEffect(() => {
    if (draftKey !== draftIdentityKey) {
      const switchingAccounts = Boolean(draftIdentityKey && draftKey && draftIdentityKey !== draftKey);
      clearSellerDraft(getBrowserStorage(), draftIdentityKey);
      const draft = readSellerDraft(getBrowserStorage(), draftKey);
      if (draft || switchingAccounts) {
        // Stored drafts omit identity and documents, so resume before those
        // steps rather than restoring Review with empty required fields.
        setOnboardingStep(Math.min(draft?.step || 1, 3));
        setSelectedTypes(draft?.selectedTypes || ['ecommerce']);
        setActiveMode(draft?.selectedTypes?.includes('quick') && !draft?.selectedTypes?.includes('ecommerce') ? 'quick' : 'ecommerce');
        setBizForm((current) => ({
          ...current,
          storeName: draft?.bizForm?.storeName || '',
          vendorType: draft?.bizForm?.vendorType || 'General Vendor',
          category: draft?.bizForm?.category || 'Groceries',
          description: draft?.bizForm?.description || '',
          pickupEmail: '',
        }));
      }
      if (switchingAccounts) {
        // Sensitive inputs and browser File objects must be re-entered after an
        // account change; they are never copied into another seller's session.
        setOtpSent(false); setOtpCode(''); setSellerPhone(''); setOtpVerified(false);
        setAadhaarNo(''); setAadhaarVerified(false);
        setAddressForm({ street: '', landmark: '', state: '', district: '', pincode: '', lat: undefined, lng: undefined, accuracy: undefined, source: undefined, formatted: '' });
        setBankForm({ holderName: '', bankName: '', accountNumber: '', ifscCode: '' });
        setUploadedDocs({ aadhaarFront: null, aadhaarBack: null, pan: null, passbook: null, businessCert: null });
        setPanNumber('');
        setGstDecision({ choice: '', gstin: '', contactName: '', message: '', consent: false });
        setDeliveryChoice({ method: '', fbbChargesAccepted: false });
        setSubmittedSeller(null);
      }
      setDraftIdentityKey(draftKey);
      return;
    }

    if (!draftKey) return;
    if (submittedSeller || onboardingStep >= 9) {
      clearSellerDraft(getBrowserStorage(), draftKey);
      return;
    }
    writeSellerDraft(getBrowserStorage(), draftKey, { step: onboardingStep, selectedTypes, bizForm });
    writeSellerSessionDraft(draftKey, { step: onboardingStep, selectedTypes, bizForm, aadhaarNo, aadhaarVerified, addressForm, bankForm, uploadedDocs, panNumber, gstDecision, deliveryChoice: { ...deliveryChoice }, quickRadius });
  }, [draftKey, draftIdentityKey, onboardingStep, selectedTypes, bizForm, submittedSeller, aadhaarNo, aadhaarVerified, addressForm, bankForm, uploadedDocs, panNumber, gstDecision, deliveryChoice, quickRadius]);

  // ACTIVE SELLER PANEL DATA STATES
  const [searchQuery, setSearchQuery] = useState('');
  const [activeProductTab, setActiveProductTab] = useState('All'); // All, Active, Pending, Rejected
  const [activeOrderTab, setActiveOrderTab] = useState('All'); // All, Pending, Confirmed, Shipped, Delivered, Cancelled
  const [activeFinanceTab, setActiveFinanceTab] = useState('Overview'); // Overview, Payouts, Support

  // Modals & Subpages states
  const [showAddProductModal, setShowAddProductModal] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [trackingOrder, setTrackingOrder] = useState(null);
  const [showReturnPanel, setShowReturnPanel] = useState(false);
  const [selectedReturn, setSelectedReturn] = useState(null);
  const [activeActionsMenuId, setActiveActionsMenuId] = useState(null);

  // Form states
  const [newProductForm, setNewProductForm] = useState({
    fulfillmentType: 'physical',
    name: '',
    categoryId: '',      // a real Category _id, never a display name
    desc: '',
    brandName: '',
    gstRate: '', gstPriceType: 'inclusive', // QA #16: not chosen yet; the category default applies if left empty
    ebookPrice: '', ebookMrp: '', ebookStock: '',
    author: '',
    language: '',
    licenseTerms: '',
    // Pricing, stock, unit and weight live per-variant now, not on the
    // product root — a listing always starts with one default variant so
    // there is somewhere to type them.
    variants: [{ name: 'Default', price: '', mrp: '', stock: '', unit: 'piece', weight: '' }],
    // Same-Day is off unless the seller says otherwise — Shop All listings only.
    sameDayEnabled: false,
    processingMinutes: '',
    // Seller return preference; a blank window uses the category default.
    returnable: false,
    returnWindowDays: '',
    ...easyReturnsFormDefaults,
  });

  const [payoutAmount, setPayoutAmount] = useState('');
  const [payoutSubmitting, setPayoutSubmitting] = useState(false);
  const payoutSubmissionLock = React.useRef(false);

  // ==========================================================================
  // SELLER PANEL DATA — live from the API. Mock rows removed: a seller who has
  // uploaded nothing must see an empty store, not somebody else's demo catalogue.
  // ==========================================================================
  const [products, setProducts] = useState([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState('');
  const [productListingMode, setProductListingMode] = useState('retail');
  const productListEpoch = React.useRef(0);
  const productListRequest = React.useRef(null);
  useEffect(() => () => { productListEpoch.current++; productListRequest.current?.abort(); }, []);

  /**
   * Platform ceilings, filled in from GET /api/sellers/me.
   *
   * The fallbacks here are only what the form shows before that call lands —
   * the server sends the real numbers and refuses anything past them regardless
   * of what this holds.
   */
  const [platformLimits, setPlatformLimits] = useState({
    sameDayMaxRadiusKm: 20,
    sameDayMaxProcessingMinutes: 480,
  });

  const [sellerKpis, setSellerKpis] = useState({
    rating: 0, totalOrders: 0, totalRevenue: 0, avgOrderValue: 0, lowStockCount: 0,
  });

  // Revenue and order count per storefront, for the hybrid seller's breakdown.
  const [channelKpis, setChannelKpis] = useState({
    ecommerce: { revenue: 0, orders: 0 },
    grocery: { revenue: 0, orders: 0 },
  });
  const [salesPerformance, setSalesPerformance] = useState([]);
  const [sellerKpisLoading, setSellerKpisLoading] = useState(false);
  const [sellerKpisError, setSellerKpisError] = useState('');
  const kpiGeneration = React.useRef(0);

  const authHeader = () => {
    const token = localStorage.getItem('sellerToken');
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  /** Coordinates to address fields, for the store-location step. */
  const lookupStoreAddress = async (lat, lng, accuracy) => {
    try {
      const res = await fetch(apiUrl(`/api/geo/reverse?lat=${lat}&lng=${lng}${accuracy ? `&accuracy=${Math.round(accuracy)}` : ''}`), { headers: authHeader() });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, message: body.message || 'Could not look up that address' };
      return { ok: true, address: body.data };
    } catch (err) {
      return { ok: false, message: err.message || 'Could not reach the address service' };
    }
  };

  /**
   * Which listing is being edited, if any.
   *
   * The Edit button used to raise a toast saying the form had opened
   * "(simulation)" — no form appeared and nothing changed. The add-product modal
   * is reused for editing rather than a second one being built: the fields are
   * the same fields, and two forms for one shape is two places to add the next
   * one to.
   */
  /**
   * The whole listing, not just its id.
   *
   * The form needs more than an id to reopen faithfully: the category picker has
   * to walk its tree back to the saved category, and the images already on the
   * product have to be shown so the seller can see they are still there. Holding
   * only the id meant both came back blank.
   */
  const [editingProduct, setEditingProduct] = useState(null);
  const productSaveLock = React.useRef(false);
  const productDraftGeneration = React.useRef(0);
  const editingIdentity = React.useRef(null);
  const editingProductId = editingProduct?._id || editingProduct?.id || null;
  editingIdentity.current = editingProductId;
  const setEditingProductId = (v) => { if (!v) setEditingProduct(null); };

  /**
   * Open the modal on an existing listing.
   *
   * Takes the raw API product rather than the flattened row the table renders,
   * because the form needs the category id and the same-day settings, and the
   * row only carries what the table shows.
   */
  const [wholesaleVariantId, setWholesaleVariantId] = useState(null);
  const startEditProduct = (raw, variantId = null) => {
    if (!raw) return;
    productDraftGeneration.current++;
    setWholesaleVariantId(variantId ? String(variantId) : null);
    setProductError('');
    setEditingProduct(raw);
    setNewProductForm({
      sellingChannels: raw.sellingChannels,
      fulfillmentType: raw.fulfillmentType || 'physical',
      name: raw.name || '',
      categoryId: raw.category?._id || raw.category || '',
      desc: raw.description || '',
      brandName: raw.brandName || '',
      gstRate: raw.gstRate ?? '',
      gstPriceType: 'inclusive',
      ebookPrice: raw.price ?? '',
      ebookMrp: raw.variants?.[0]?.mrp ?? raw.mrp ?? '',
      // Unlimited (older) e-books start with an empty copy limit for the seller to set.
      ebookStock: raw.digital?.stockTracked ? (raw.variants?.[0]?.stock ?? raw.stock ?? '') : '',
      author: raw.digital?.author || '',
      language: raw.digital?.language || '',
      licenseTerms: raw.digital?.licenseTerms || '',
      // Every saved product carries at least its synced "Default" variant
      // (the model's pre-validate hook guarantees this), so this is never
      // empty for a real listing — but fall back to a blank one just in
      // case the form ever opens before a fetch has landed.
      variants: raw.variants?.length
        ? raw.variants.map((v) => ({ ...v, options: Object.fromEntries((v.options || []).map((o) => [o.code, o.value])) }))
        : [{ name: 'Default', price: raw.price ?? '', mrp: raw.mrp ?? '', stock: raw.stock ?? '', unit: raw.unit || 'piece', weight: raw.weight ?? '' }],
      // Category details and the common listing fields (Developer Guide §3–4).
      specs: Object.fromEntries((raw.specs || []).map((x) => [x.code, x.value])),
      hsnCode: raw.hsnCode || '', barcode: raw.barcode || '', countryOfOrigin: raw.countryOfOrigin || '', dispatchDays: raw.dispatchDays ?? '',
      pkgLength: raw.dimensions?.length ?? '', pkgBreadth: raw.dimensions?.breadth ?? '', pkgHeight: raw.dimensions?.height ?? '',
      videos: Array.isArray(raw.videos) ? raw.videos : [],
      sameDayEnabled: Boolean(raw.sameDay?.enabled),
      processingMinutes: raw.sameDay?.processingMinutes ?? '',
      // Absent on every product listed before delivery methods existed = Easy Ship.
      deliveryMethod: raw.deliveryMethod || 'easy_ship',
      returnable: raw.type === 'grocery' ? Boolean(raw.returnable) : raw.returnSettings?.enabled !== false,
      returnWindowDays: raw.returnSettings?.windowDays ?? '',
      ...easyReturnsFormFromProduct(raw),
    });
    setShowAddProductModal(true);
  };

  const startNewProduct = () => {
    productDraftGeneration.current++;
    setEditingProduct(null); setProductError('');
    setNewProductForm({ fulfillmentType: 'physical', name: '', categoryId: '', desc: '', brandName: '', gstRate: '', gstPriceType: 'inclusive', ebookPrice: '', ebookMrp: '', ebookStock: '', author: '', language: '', licenseTerms: '', variants: [{ name: 'Default', price: '', mrp: '', stock: '', unit: 'piece', weight: '' }], sameDayEnabled: false, processingMinutes: '', deliveryMethod: 'easy_ship', returnable: false, ...easyReturnsFormDefaults });
    setShowAddProductModal(true);
  };

  const applySavedWholesaleTerms = (id, result) => {
    const update = product => product && String(product._id) === String(id) ? {
      ...product, __v: result.version,
      variants: product.variants.map(variant => ({ ...variant, wholesalePricing: result.variants.find(entry => String(entry.variantId) === String(variant._id))?.wholesalePricing || variant.wholesalePricing })),
    } : product;
    setEditingProduct(update);
    setNewProductForm(form => ({ ...form, variants: form.variants.map(variant => ({ ...variant, wholesalePricing: result.variants.find(entry => String(entry.variantId) === String(variant._id))?.wholesalePricing || variant.wholesalePricing })) }));
  };

  const startNewWholesaleProduct = () => {
    productDraftGeneration.current++;
    setEditingProduct(null); setWholesaleVariantId(null); setProductError('');
    setNewProductForm({ sellingChannels: ['wholesale'], fulfillmentType: 'physical', name: '', categoryId: '', desc: '', brandName: '', gstRate: '', gstPriceType: 'inclusive', variants: [{ name: 'Default', price: 0, mrp: 0, stock: '', unit: 'piece', weight: '', wholesalePricing: { enabled: true, minimumQuantity: 1, quantityIncrement: 1, priceTiers: [{ minimumQuantity: 1, unitPrice: '' }] } }] });
    setShowAddProductModal(true);
  };

  /**
   * Save an edit. PUT /api/products/:id, which has existed and been tested since
   * Phase 5 — only the screen for it was missing.
   *
   * Images are not resent: the update endpoint keeps the existing ones when none
   * are attached, and re-uploading unchanged photos on every text edit would cost
   * bandwidth and a Cloudinary write for nothing.
   *
   * `sameDay` is always sent, including when switched off, because leaving it out
   * means "no change" to the server — which would make disabling impossible.
   */
  const submitProductEdit = async (form, files = null, ebookFile = null) => {
    if (productSaveLock.current) return { ok: false };
    productSaveLock.current = true;
    const token = localStorage.getItem('sellerToken');
    const generation = productDraftGeneration.current;
    const current = () => token === localStorage.getItem('sellerToken') && editingIdentity.current === editingProductId && generation === productDraftGeneration.current;
    let actualFiles = files;
    let actualEbookFile = ebookFile;
    if (files instanceof File || (files && !Array.isArray(files) && files.name)) {
      actualEbookFile = files;
      actualFiles = null;
    }
    setSavingProduct(true);
    setProductError('');
    try {
      if (!form.categoryId) throw new Error('Please select a category.');
      if (form.fulfillmentType !== 'digital' && (!Array.isArray(form.variants) || form.variants.length === 0)) {
        throw new Error('Please add at least one variant with pricing and stock.');
      }

      const fd = new FormData();
      if (form.sellingChannels?.length === 1 && form.sellingChannels[0] === 'wholesale') fd.append('version', editingProduct.__v ?? 0);
      fd.append('name', form.name.trim());
      fd.append('category', form.categoryId);
      if (form.desc) fd.append('description', form.desc);
      if (form.brandName !== undefined) fd.append('brandName', form.brandName);
      // QA #16: send only a chosen rate; an empty one means "use the category's default" (refused if it has none).
      if (form.fulfillmentType === 'digital') fd.append('gstRate', 0);
      else if (form.gstRate !== '' && form.gstRate != null) fd.append('gstRate', form.gstRate);
      fd.append('gstPriceType', 'inclusive'); // Prices always include GST.

      // Wholesale terms have their own narrow endpoint so normal retail
      // product saves cannot accidentally rewrite those fields.
      const editVariants = form.fulfillmentType === 'digital'
        ? [ebookVariant(form, editingProduct?.variants?.[0]?._id)]
        : form.variants.map(({ wholesalePricing, ...variant }) => ({
            ...(form.sellingChannels?.length === 1 && form.sellingChannels[0] === 'wholesale' ? { wholesalePricing, attributes: variant.attributes } : {}),
            ...(variant.sku !== undefined ? { sku: String(variant.sku ?? '').trim() } : {}), // empty = assigned by the server
            ...(variant._id ? { _id: variant._id } : {}),
            name: String(variant.name || '').trim(),
            price: Number(variant.price),
            mrp: variant.mrp !== '' && variant.mrp !== undefined ? Number(variant.mrp) : Number(variant.price),
            stock: Number(variant.stock),
            unit: variant.unit || 'piece',
            ...(variant.weight !== '' && variant.weight !== undefined ? { weight: Number(variant.weight) } : {}),
            ...(variant.options && Object.keys(variant.options).length ? { options: variant.options } : {}),
            ...(Array.isArray(variant.images) ? { images: variant.images.filter(Boolean) } : {}),
          }));
      fd.append('variants', JSON.stringify(editVariants));
      appendListingDetails(fd, form);
      if (form.fulfillmentType === 'digital') {
        fd.append('digital', JSON.stringify({
          author: String(form.author || '').trim(),
          language: String(form.language || '').trim(),
          format: 'pdf',
          licenseTerms: String(form.licenseTerms || '').trim(),
          stockTracked: true,
        }));
      }

      if (form.fulfillmentType !== 'digital' && !(form.sellingChannels?.length === 1 && form.sellingChannels[0] === 'wholesale') && (editingProduct?.type || activeChannel) === 'ecommerce') {
        fd.append('sameDay', JSON.stringify(
          form.sameDayEnabled
            ? { enabled: true, processingMinutes: Number(form.processingMinutes) }
            : { enabled: false }
        ));
      }

      // Delivery method is never sent from the edit form: it changes only through "Change Delivery Method"
      // on the product list (POST /api/products/:id/delivery-method).

      // Quick Commerce only — the backend ignores this for any other
      // channel, but it's kept off the request entirely here too, so an
      // E-commerce edit's request body is unchanged by this feature.
      if (form.fulfillmentType !== 'digital' && !(form.sellingChannels?.length === 1 && form.sellingChannels[0] === 'wholesale') && ['grocery','ecommerce'].includes(editingProduct?.type || activeChannel)) {
        fd.append('returnable', form.returnable ? 'true' : 'false');
        fd.append('returnWindowDays', form.returnable ? (form.returnWindowDays ?? '') : '');
        fd.append('easyReturns', easyReturnsPayload(form));
      }

      if (Array.isArray(actualFiles) && actualFiles.length > 0) {
        actualFiles.forEach(({ file }) => { if (file) fd.append('images', file); });
      }

      const res = await fetch(apiUrl(`/api/products/${editingProductId}`), {
        method: 'PUT',
        headers: { Authorization: 'Bearer ' + token },
        body: fd,
      });
      const body = await res.json().catch(() => ({}));
      if (!current()) return { ok: false, stale: true };
      if (!res.ok) throw new Error(body.message || 'Could not save your changes');

      if (actualEbookFile) {
        const fileData = new FormData();
        fileData.append('file', asPdfUpload(actualEbookFile));
        const fileRes = await fetch(apiUrl(`/api/products/${editingProductId}/digital-file`), {
          method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fileData,
        });
        const fileBody = await fileRes.json().catch(() => ({}));
        if (!fileRes.ok) throw new Error(fileBody.message || 'Metadata saved, but the private PDF upload failed. You can retry the upload.');
      }

      if (!current()) return { ok: false, stale: true };
      triggerToast(form.fulfillmentType === 'digital' ? 'E-book changes submitted for admin review.' : body.product?.isDraft ? 'Draft saved. Customers cannot see it yet.' : form.saveMode === 'publish' && body.product?.status === 'approved' ? 'Product published — it is live for customers now.' : body.product?.status === 'pending' ? 'Product updated. It is waiting for admin review before customers can see it.' : 'Product updated.');
      setShowAddProductModal(false);
      setEditingProduct(null);
      await fetchMyProducts();
      return { ok: true };
    } catch (err) {
      if (!current()) return { ok: false, stale: true };
      setProductError(err.message);
      triggerToast(err.message, {type:'error'});
      return { ok: false };
    } finally {
      productSaveLock.current = false;
      setSavingProduct(false);
    }
  };

  /** GET /api/products/seller/mine — this seller's own listings only. */
  const fetchMyProducts = useCallback(async () => {
    const generation = ++productListEpoch.current;
    productListRequest.current?.abort();
    const controller = new AbortController(); productListRequest.current = controller;
    const token = localStorage.getItem('sellerToken');
    const current = () => !controller.signal.aborted && generation === productListEpoch.current && token === localStorage.getItem('sellerToken');
    setProductsLoading(true);
    setProductsError(''); setProducts([]);
    try {
      const scope = activeTab === 'products' && productListingMode === 'wholesale' ? '' : `type=${activeChannel}&`;
      const res = await boundedFetch(apiUrl(`/api/products/seller/mine?${scope}roleContext=seller`), { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
      const body = await res.json();
      if (!current()) return;
      if (!res.ok) throw new Error(body.message || 'Could not load your products');
      const rows = Array.isArray(body) ? body : (body.data || body.products || []);
      setProducts(rows.map(p => ({
        id: p._id,
        name: p.name,
        category: p.category?.name || '—',
        price: p.price,
        stock: p.stock,
        // backend: status pending|approved|rejected + isActive
        status: p.isDraft ? 'Draft' : p.status === 'approved' ? (p.isActive ? 'Active' : 'Inactive')
          : p.status === 'rejected' ? 'Rejected' : 'Pending Approval',
        img: p.images?.[0] || null,
        raw: p,
      })));
    } catch (error) {
      if (current()) { setProducts([]); setProductsError(error.message || 'Could not load your products'); }
    } finally {
      if (current()) setProductsLoading(false);
    }
  }, [activeChannel, activeTab, productListingMode]);

  /**
   * GET /api/sellers/me — the seller's own registration record: business info,
   * store address, bank details and uploaded documents, exactly as submitted
   * during onboarding.
   */
  const [sellerProfile, setSellerProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(() => Boolean(localStorage.getItem('sellerToken')));
  const [profileError, setProfileError] = useState('');
  const profileEpoch = React.useRef(0);
  useEffect(() => () => { profileEpoch.current++; }, []);

  const fetchSellerProfile = useCallback(async (options = {}) => {
    const generation = ++profileEpoch.current;
    const token = localStorage.getItem('sellerToken');
    setProfileLoading(true);
    setProfileError('');
    try {
      const res = await portalRequest('seller', token, '/api/sellers/me', { cacheMs: 1000, fresh: options.fresh });
      if (generation !== profileEpoch.current || token !== localStorage.getItem('sellerToken')) return;
      const body = await res.json();
      if (!res.ok) throw new Error(body.message || 'Could not load seller profile');
      if (generation !== profileEpoch.current || token !== localStorage.getItem('sellerToken')) return;
      const seller = body.seller || null;
      if (body.success && body.seller === null) {
        setSellerProfile(null);
        return { ok: true, seller: null };
      }
      if (!seller?._id && !seller?.id) throw new Error('Seller profile response is unavailable. Retry loading your profile.');
      if (seller?.userId?._id) {
        setUserProfile(seller.userId);
        localStorage.setItem('sellerUserProfile', JSON.stringify(seller.userId));
      }
      setSellerProfile(seller);
      setSellerDeliveryDefault(body.deliveryDefault || null);
      // Platform ceilings come from the server so the form cannot disagree with
      // the validation that actually enforces them.
      if (body.limits) setPlatformLimits(body.limits);

      // Restore the saved channel selection so a refresh does not reset it.
      const saved = seller?.salesChannels;
      const hasDraft = Boolean(readSellerDraft(getBrowserStorage(), draftKey));
      // A registration draft is never authoritative for an approved seller.
      if ((!hasDraft || seller.status === 'approved') && Array.isArray(saved) && saved.length) {
        const modes = saved.filter((channel) => channel === 'ecommerce' || channel === 'grocery')
          .map((channel) => (channel === 'grocery' ? 'quick' : 'ecommerce'));
        if (!modes.length) return;
        setSelectedTypes(modes);
        setActiveMode((cur) => (modes.includes(cur) ? cur : modes[0]));
      }
      return { ok: true, seller };
    } catch (error) {
      if (generation === profileEpoch.current && token === localStorage.getItem('sellerToken')) { setSellerProfile(null); setProfileError(error.message || 'Could not load seller profile'); }
      return { ok: false, message: error.message };
    } finally {
      if (generation === profileEpoch.current) setProfileLoading(false);
    }
  }, [draftKey]);

  const profileSaveLock = React.useRef(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const updateSellerProfile = async values => {
    if (profileSaveLock.current) return { ok: false, message: 'A profile update is already saving' };
    const token = localStorage.getItem('sellerToken');
    const generation = profileEpoch.current;
    profileSaveLock.current = true; setProfileSaving(true);
    try {
      const allowed = ['name', 'description', 'phone', 'email', 'address', 'city', 'state', 'pincode'];
      const payload = Object.fromEntries(allowed.filter(key => Object.hasOwn(values, key)).map(key => [key, values[key]]));
      payload.version = sellerProfile?.__v ?? 0;
      const response = await boundedFetch(apiUrl('/api/sellers/profile'), { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const body = await response.json();
      if (token !== localStorage.getItem('sellerToken') || generation !== profileEpoch.current) return { ok: false, stale: true };
      if (!response.ok) throw new Error(body.message || 'Could not save profile');
      const refreshed = await fetchSellerProfile({ fresh: true });
      return refreshed?.ok ? { ok: true } : { ok: false, message: 'Profile saved, but refresh failed. Retry loading your profile.' };
    } catch (error) { return { ok: false, message: error.message || 'Could not save profile' }; }
    finally { profileSaveLock.current = false; setProfileSaving(false); }
  };


  // Push registration, independent of whether the seller is currently
  // viewing the dashboard.
  useEffect(() => {
    if (sellerProfile && sellerProfile.status === 'approved') {
      initPushNotifications().catch(() => {});
    }
  }, [sellerProfile]);

  // --- Socket IO connections and events for Seller ---
  useEffect(() => {
    const token = localStorage.getItem('sellerToken');
    if (token && sellerProfile && sellerProfile.status === 'approved') {
      connectSocket(token, 'seller', sellerProfile._id);
    }

    return () => {
      disconnectSocket();
    };
  }, [sellerProfile]);

  /**
   * Save the shop's Same-Day hours and reach.
   *
   * Goes through the existing PUT /api/sellers/profile rather than a new
   * endpoint — that route already accepts a partial profile and ignores what is
   * absent, so sending only `sameDay` leaves the store name, address and pin
   * exactly as they were.
   *
   * Sent as JSON inside a multipart field because that route takes file uploads;
   * the server parses it back. The radius is checked in the form for a quick
   * message and again on the server, which is the check that actually counts.
   */
  const saveSameDaySettings = async (settings) => {
    try {
      const fd = new FormData();
      fd.append('sameDay', JSON.stringify(settings));

      const res = await fetch(apiUrl('/api/sellers/profile'), {
        method: 'PUT',
        headers: authHeader(),          // no Content-Type — the browser sets the boundary
        body: fd,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, message: body.message || 'Could not save your same-day settings' };

      await fetchSellerProfile();
      return { ok: true };
    } catch (err) {
      return { ok: false, message: err.message || 'Network error — is the server running?' };
    }
  };

  /** GET /api/sellers/dashboard — real KPIs (zeros for a brand-new store). */
  const fetchSellerKpis = useCallback(async () => {
    const generation = ++kpiGeneration.current;
    const token = localStorage.getItem('sellerToken');
    setSellerKpisLoading(true); setSellerKpisError('');
    try {
      const res = await fetch(apiUrl('/api/sellers/dashboard'), { headers: authHeader() });
      const body = await res.json();
      if (generation !== kpiGeneration.current || token !== localStorage.getItem('sellerToken')) return;
      if (!res.ok) throw new Error(body.message || 'Could not load dashboard figures');
      if (body.kpis) setSellerKpis(body.kpis);
      // The per-storefront split, so a hybrid seller sees both channels at once
      // rather than only whichever toggle happens to be active.
      if (body.byChannel) setChannelKpis(body.byChannel);
      setSalesPerformance(body.salesPerformance || []);
    } catch (error) {
      if (generation === kpiGeneration.current && token === localStorage.getItem('sellerToken')) setSellerKpisError(error.message || 'Could not load dashboard figures');
    } finally { if (generation === kpiGeneration.current) setSellerKpisLoading(false); }
  }, []);

  useEffect(() => {
    if (activeTab !== 'dashboard' || sellerProfile?.status !== 'approved' || profileLoading || profileError) return;
    const refresh = () => { void fetchSellerKpis(); };
    refresh();
    window.addEventListener('focus', refresh);
    socket.on('new_order', refresh); socket.on('notification_new', refresh);
    return () => { window.removeEventListener('focus', refresh); socket.off('new_order', refresh); socket.off('notification_new', refresh); };
  }, [activeTab, sellerProfile?.status, profileLoading, profileError, fetchSellerKpis]);

  useEffect(() => {
    if (localStorage.getItem('sellerToken')) {
      fetchSellerProfile();
    }
  }, [fetchSellerProfile]);

  useEffect(() => {
    if (sellerProfile?.status !== 'approved' || profileLoading || profileError) return;
    fetchMyProducts();
    if (activeTab !== 'dashboard') fetchSellerKpis();
  }, [sellerProfile?._id, sellerProfile?.status, profileLoading, profileError, fetchMyProducts, fetchSellerKpis]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Orders — live from GET /api/sellers/orders.
   *
   * The server returns only this seller's own line items out of each order, so a
   * shared basket never leaks a competitor's sales into this list.
   */
  const [orders, setOrders] = useState([]);
  const [ordersPagination, setOrdersPagination] = useState({ page: 1, limit: 50, total: 0, pages: 1 });
  const [orderListState, setOrderListState] = useState({ tab: 'all', search: '' });
  const orderFilter = React.useRef('all');
  orderFilter.current = 'all';
  const orderListGeneration = React.useRef(0);
  // The page the orders list is showing, and for which channel/scope/status: a reload after an order action
  // (no page given) stays on that page instead of jumping back to page 1 under the page buttons.
  const ordersPageRef = React.useRef(1);
  const ordersQueryKey = React.useRef('');
  const [orderDetailId, setOrderDetailId] = useState(() => window.location.pathname.match(/^\/seller\/orders\/([^/]+)$/)?.[1] || null);
  const [orderDetailLoading, setOrderDetailLoading] = useState(false);
  const [orderDetailError, setOrderDetailError] = useState('');
  const orderReturnPath = React.useRef('/seller/orders');
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState('');

  const detailGeneration = React.useRef(0);
  const detailRequests = React.useRef(new Map());
  const sessionToken = React.useRef(localStorage.getItem('sellerToken'));
  useEffect(() => {
    const changed = () => {
      const token = localStorage.getItem('sellerToken');
      if (token === sessionToken.current) return;
      clearPortalRequests('seller', sessionToken.current);
      sessionToken.current = token;
      financeEpoch.current++; setFinanceSummary(null); setPayouts([]); setLedgerEntries([]); setFinanceError(''); setFinanceLoading(false);
      detailGeneration.current++; detailRequests.current.clear();
      profileEpoch.current++; productListEpoch.current++; productListRequest.current?.abort(); setProducts([]); setProductsError('');
      disconnectSocket(); setSelectedOrder(null); setOrders([]); setOrdersPagination({ page: 1, limit: 50, total: 0, pages: 1 }); ordersPageRef.current = 1; ordersQueryKey.current = ''; setLedgerPagination({ page: 1, limit: 25, total: 0, pages: 1 }); setSellerProfile(null);
      setOrderDetailId(null); setOrderDetailError(''); setOrderDetailLoading(false); setOrderListState({ tab: 'all', search: '' });
      try { setUserProfile(JSON.parse(localStorage.getItem('sellerUserProfile') || 'null')); } catch { setUserProfile(null); }
      if (token) fetchSellerProfile();
    };
    window.addEventListener('storage', changed); window.addEventListener(SESSION_CHANGED, changed);
    return () => { detailGeneration.current++; window.removeEventListener('storage', changed); window.removeEventListener(SESSION_CHANGED, changed); };
  }, [fetchSellerProfile]);
  const fetchSellerOrder = useCallback((id) => {
    if (!/^[a-f\d]{24}$/i.test(String(id))) return Promise.resolve({ ok: false, message: 'Order unavailable' });
    const token = localStorage.getItem('sellerToken');
    const key = `${token}:${id}`;
    if (detailRequests.current.has(key)) return detailRequests.current.get(key);
    const request = (async () => {
      try {
        const response = await fetch(apiUrl(`/api/sellers/orders/${id}`), { headers: { Authorization: `Bearer ${token}` } });
        const body = await response.json();
        if (token !== localStorage.getItem('sellerToken')) return { ok: false, message: 'Session changed' };
        return response.ok ? { ok: true, data: body.data } : { ok: false, message: 'Order unavailable or access denied' };
      } catch { return { ok: false, message: 'Could not load order. Please retry.' }; }
      finally { detailRequests.current.delete(key); }
    })();
    detailRequests.current.set(key, request);
    return request;
  }, []);
  const openSellerOrder = useCallback(async (id, notificationId) => {
    const generation = ++detailGeneration.current;
    const token = localStorage.getItem('sellerToken');
    if (!window.location.pathname.startsWith('/seller/orders/')) orderReturnPath.current = window.location.pathname === '/seller/orders' ? window.location.pathname + window.location.search : '/seller/orders';
    const path = '/seller/orders/' + encodeURIComponent(id);
    if (window.location.pathname !== path) window.history.pushState(null, '', path);
    setOrderDetailId(String(id)); setOrderDetailLoading(true); setOrderDetailError('');
    setSelectedOrder(current => String(current?._id) === String(id) ? current : null);
    setActiveTabState('orders');
    const result = await fetchSellerOrder(id);
    if (generation !== detailGeneration.current || token !== localStorage.getItem('sellerToken')) return false;
    setOrderDetailLoading(false);
    if (!result.ok) { setSelectedOrder(null); setOrderDetailError(result.message); triggerToast(result.message); return false; }
    setSelectedOrder(result.data);
    setActiveMode(result.data.channel === 'grocery' ? 'quick' : 'ecommerce');
    if (window.location.search) window.history.replaceState(null, '', path);
    setActiveTabState('orders');
    if (/^[a-f\d]{24}$/i.test(String(notificationId || ''))) {
      try {
        const response = await fetch(apiUrl(`/api/notifications/${notificationId}/read`), { method: 'PATCH', headers: { Authorization: `Bearer ${token}` } });
        if (response.ok && token === localStorage.getItem('sellerToken')) window.dispatchEvent(new CustomEvent('notification_read', { detail: { id: notificationId } }));
      } catch { /* Opening the order must not depend on read-state delivery. */ }
    }
    return true;
  }, [fetchSellerOrder]);
  const closeSellerOrder = useCallback(() => {
    detailGeneration.current++;
    setSelectedOrder(null);
    setOrderDetailId(null); setOrderDetailError(''); setOrderDetailLoading(false);
    window.history.pushState(null, '', orderReturnPath.current); setActiveTabState('orders');
  }, []);
  useEffect(() => {
    if (sellerProfile?.status !== 'approved') return;
    const openLink = () => {
      const params = new URLSearchParams(window.location.search);
      const id = window.location.pathname.match(/^\/seller\/orders\/([^/]+)$/)?.[1] || (window.location.pathname === '/seller/orders' && params.get('order'));
      if (id) openSellerOrder(id, params.get('notification'));
      else { detailGeneration.current++; setSelectedOrder(null); setOrderDetailId(null); setOrderDetailLoading(false); setActiveTabState(getTabFromPath()); }
    };
    openLink(); window.addEventListener('popstate', openLink);
    return () => { detailGeneration.current++; window.removeEventListener('popstate', openLink); };
  }, [sellerProfile?._id, sellerProfile?.status, openSellerOrder]);



  const fetchSellerOrders = useCallback(async (status = orderFilter.current, page, search = '') => {
    const generation = ++orderListGeneration.current;
    const token = localStorage.getItem('sellerToken');
    const cleanSearch = String(search || '').trim();
    const queryKey = `${orderListState.scope}|${activeChannel}|${status}|${cleanSearch}`;
    const targetPage = Math.max(1, Number(page ?? (ordersQueryKey.current === queryKey ? ordersPageRef.current : 1)) || 1);
    ordersQueryKey.current = queryKey;
    ordersPageRef.current = targetPage;
    setOrdersLoading(true);
    setOrdersError('');
    try {
      const qs = new URLSearchParams({ status, page: String(targetPage), limit: '50' });
      if (orderListState.scope !== 'all') qs.set('type', activeChannel);
      if (cleanSearch) qs.set('search', cleanSearch);
      const res = await fetch(
        apiUrl(`/api/sellers/orders?${qs.toString()}`),
        { headers: authHeader() }
      );
      const body = await res.json().catch(() => ({}));
      if (generation !== orderListGeneration.current || token !== localStorage.getItem('sellerToken')) return;
      if (!res.ok) {
        setOrdersError(body.message || 'Could not load your orders');
        setOrders([]);
        setOrdersPagination({ page: 1, limit: 50, total: 0, pages: 1 });
        return;
      }
      const data = body.data || [];
      setOrders(data);
      const total = Number(body.meta?.total ?? data.length);
      const limit = Number(body.meta?.limit ?? 50);
      const pages = Math.max(1, Number(body.meta?.totalPages ?? body.meta?.pages ?? Math.ceil(total / limit)));
      setOrdersPagination({ page: Number(body.meta?.page ?? targetPage), limit, total, pages });

    } catch (err) {
      if (generation !== orderListGeneration.current || token !== localStorage.getItem('sellerToken')) return;
      setOrdersError(err.message || 'Network error — is the server running?');
      setOrders([]);
      setOrdersPagination({ page: 1, limit: 50, total: 0, pages: 1 });
    } finally {
      if (generation === orderListGeneration.current) setOrdersLoading(false);
    }
  }, [activeChannel, orderListState.scope]);

  /**
   * Move an order along — the real thing, not a repainted pill.
   *
   * The orders list used to carry Accept / Ship / Deliver buttons wired to a
   * local state setter, so a seller could believe they had dispatched something
   * the customer still saw as pending. This goes to the server first and re-reads
   * the list from it afterwards, so what is on screen is what the order is.
   *
   * `extra` carries the courier name and waybill number when dispatching a Shop
   * All parcel — the server refuses that transition without them, because once a
   * courier has it those two strings are the only thread the customer has left.
   */
  const updateOrderStatus = useCallback(async (orderId, status, extra = {}) => {
    try {
      const res = await fetch(apiUrl(`/api/sellers/orders/${orderId}/status`), {
        method: 'PATCH',
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, ...extra }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, message: body.message || 'Could not update this order' };

      await fetchSellerOrders();
      const fresh = await fetchSellerOrder(orderId);
      if (fresh.ok) setSelectedOrder(current => String(current?._id) === String(orderId) ? fresh.data : current);
      return { ok: true, message: body.message };
    } catch (err) {
      return { ok: false, message: err.message || 'Network error — is the server running?' };
    }
  }, [fetchSellerOrders]);

  // Quick orders with no rider: the store delivers. start → the customer gets a code; complete { otp } → delivered.
  const selfDeliveryCall = useCallback(async (orderId, step, payload = {}) => {
    try {
      const res = await fetch(apiUrl(`/api/sellers/orders/${orderId}/self-delivery/${step}`), {
        method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, message: body.message || 'Could not update the delivery' };
      await fetchSellerOrders();
      const fresh = await fetchSellerOrder(orderId);
      if (fresh.ok) setSelectedOrder(current => String(current?._id) === String(orderId) ? fresh.data : current);
      return { ok: true, message: body.message };
    } catch (err) { return { ok: false, message: err.message }; }
  }, [fetchSellerOrders]);
  const startSelfDelivery = useCallback((orderId) => selfDeliveryCall(orderId, 'start'), [selfDeliveryCall]);
  // COD: the store confirms it took the cash (recorded against the store, never a rider).
  const completeSelfDelivery = useCallback((orderId, otp, cashCollected = false) => selfDeliveryCall(orderId, 'complete', { otp, ...(cashCollected ? { cashCollected: true } : {}) }), [selfDeliveryCall]);
  // Where the store stands before cancelling an accepted order (null if it could not be read).
  const getSellerCancelStanding = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/sellers/cancel-standing'), { headers: authHeader() });
      const body = await res.json().catch(() => ({}));
      return res.ok ? body.data || null : null;
    } catch { return null; }
  }, []);

  const getFulfillmentOptions = useCallback(async (orderId) => {
    try {
      const res = await fetch(apiUrl(`/api/sellers/orders/${orderId}/fulfillment-options`), { headers: authHeader() });
      const body = await res.json().catch(() => ({}));
      return res.ok ? { ok: true, data: body.data } : { ok: false, message: body.message || 'Could not evaluate fulfillment options' };
    } catch (err) { return { ok: false, message: err.message }; }
  }, []);

  // Riders are assigned automatically (owner decision 2026-12-15): the seller only sends the order to riders.
  const selectManualFulfillment = useCallback(async (orderId) => {
    try {
      const res = await fetch(apiUrl(`/api/sellers/orders/${orderId}/fulfillment/manual`), {
        method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' }, body: JSON.stringify({}),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, message: body.message || 'Could not select manual delivery' };
      await fetchSellerOrders();
      const fresh = await fetchSellerOrder(orderId);
      if (fresh.ok) setSelectedOrder(current => String(current?._id) === String(orderId) ? fresh.data : current);
      return { ok: true, message: body.message };
    } catch (err) { return { ok: false, message: err.message }; }
  }, [fetchSellerOrders]);

  const createShiprocketShipment = useCallback(async (orderId, packageSize, quotedCourierCharge) => {
    try {
      const res = await fetch(apiUrl(`/api/sellers/orders/${orderId}/fulfillment/shiprocket`), {
        method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true, package: packageSize, quotedCourierCharge }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, message: body.message || 'Shipment creation failed' };
      await fetchSellerOrders();
      const fresh = await fetchSellerOrder(orderId);
      if (fresh.ok) setSelectedOrder(current => String(current?._id) === String(orderId) ? fresh.data : current);
      return { ok: true, message: body.message, data: body.data };
    } catch (err) { return { ok: false, message: err.message }; }
  }, [fetchSellerOrders]);

  // Self Delivery: hand the parcel to the seller's own courier (tracking required).
  const dispatchExternalCourier = useCallback(async (orderId, details) => {
    try {
      const res = await fetch(apiUrl(`/api/sellers/orders/${orderId}/fulfillment/external`), {
        method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json' }, body: JSON.stringify(details),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, message: body.message || 'Could not save the courier hand-off' };
      await fetchSellerOrders();
      const fresh = await fetchSellerOrder(orderId);
      if (fresh.ok) setSelectedOrder(current => String(current?._id) === String(orderId) ? fresh.data : current);
      return { ok: true, message: body.message };
    } catch (err) { return { ok: false, message: err.message }; }
  }, [fetchSellerOrders]);

  // Self Delivery after hand-off: correct tracking or report a failed attempt.
  const updateExternalCourier = useCallback(async (orderId, body) => {
    try {
      const res = await fetch(apiUrl(`/api/sellers/orders/${orderId}/fulfillment/external`), {
        method: 'PATCH', headers: { ...authHeader(), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, message: result.message || 'Could not update the courier delivery' };
      const fresh = await fetchSellerOrder(orderId);
      if (fresh.ok) setSelectedOrder(current => String(current?._id) === String(orderId) ? fresh.data : current);
      return { ok: true, message: result.message };
    } catch (err) { return { ok: false, message: err.message }; }
  }, []);

  // Its own effect rather than a line in the one above, because that effect is
  // declared before this callback exists — naming it there would read the
  // binding before initialisation.
  useEffect(() => {
    if (sellerProfile?.status === 'approved' && !profileLoading && !profileError) fetchSellerOrders();
  }, [sellerProfile?._id, sellerProfile?.status, profileLoading, profileError, fetchSellerOrders]);

  const [payouts, setPayouts] = useState([]);
  useEffect(() => {
    if (sellerProfile?.status !== 'approved' || !orderDetailId) return;
    let active = true;
    const token = localStorage.getItem('sellerToken');
    const refresh = async hint => {
      if (hint?.orderId && String(hint.orderId) !== String(orderDetailId)) return;
      const result = await fetchSellerOrder(orderDetailId);
      if (active && token === localStorage.getItem('sellerToken') && result.ok) {
        setSelectedOrder(current => String(current?._id) === String(orderDetailId) ? result.data : current);
      }
    };
    const events = ['rider_assigned', 'rider_assignment_released', 'no_rider_found'];
    events.forEach(event => socket.on(event, refresh));
    window.addEventListener('focus', refresh);
    const timer = setInterval(refresh, 15000);
    return () => { active = false; clearInterval(timer); events.forEach(event => socket.off(event, refresh)); window.removeEventListener('focus', refresh); };
  }, [sellerProfile?.status, orderDetailId, fetchSellerOrder]);
  const [financeSummary, setFinanceSummary] = useState(null);
  const [ledgerEntries, setLedgerEntries] = useState([]);
  const [ledgerPagination, setLedgerPagination] = useState({ page: 1, limit: 25, total: 0, pages: 1 });
  const [financeLoading, setFinanceLoading] = useState(false);
  const [financeError, setFinanceError] = useState('');
  const financeEpoch = React.useRef(0);
  useEffect(() => () => { financeEpoch.current++; }, []);

  const fetchSellerFinances = useCallback(async (ledgerPage = 1) => {
    const generation = ++financeEpoch.current;
    const token = localStorage.getItem('sellerToken');
    const targetPage = Math.max(1, Number(ledgerPage) || 1);
    const current = () => generation === financeEpoch.current && token === localStorage.getItem('sellerToken');
    setFinanceLoading(true); setFinanceError('');
    try {
      const [summaryRes, ledgerRes] = await Promise.all([
        portalRequest('seller', token, '/api/sellers/finances/summary'),
        portalRequest('seller', token, `/api/sellers/finances/ledger?page=${targetPage}&limit=25`),
      ]);
      const summaryBody = await summaryRes.json().catch(() => ({}));
      const ledgerBody = await ledgerRes.json().catch(() => ({}));
      if (!current()) return;
      if (!summaryRes.ok) throw new Error(summaryBody.message || 'Could not load seller balances');
      if (!ledgerRes.ok) throw new Error(ledgerBody.message || 'Could not load seller ledger');
      const { summary, entries } = readSellerFinances(summaryBody, ledgerBody);
      setFinanceSummary(summary);
      setPayouts(summary.payouts);
      setLedgerEntries(entries);
      const total = Number(ledgerBody.meta?.total ?? entries.length);
      const limit = Number(ledgerBody.meta?.limit ?? 25);
      const pages = Math.max(1, Number(ledgerBody.meta?.totalPages ?? ledgerBody.meta?.pages ?? Math.ceil(total / limit)));
      setLedgerPagination({ page: Number(ledgerBody.meta?.page ?? targetPage), limit, total, pages });
    } catch (error) {
      if (!current()) return;
      setFinanceError(error.message || 'Could not load seller finances');
      setFinanceSummary(null); setPayouts([]); setLedgerEntries([]); setLedgerPagination({ page: 1, limit: 25, total: 0, pages: 1 });
    } finally { if (current()) setFinanceLoading(false); }
  }, []);

  const getOrderFinancialBreakdown = useCallback(async (orderId) => {
    try {
      const res = await fetch(apiUrl(`/api/sellers/orders/${orderId}/financial-breakdown`), { headers: authHeader() });
      const body = await res.json().catch(() => ({}));
      return res.ok ? { ok: true, data: body.data } : { ok: false, message: body.message || 'Could not load financial breakdown' };
    } catch (error) { return { ok: false, message: error.message }; }
  }, []);

  useEffect(() => {
    financeEpoch.current++;
    setFinanceSummary(null); setPayouts([]); setLedgerEntries([]); setFinanceError(''); setFinanceLoading(false);
    if (sellerProfile?.status === 'approved' && !profileLoading && !profileError && ['earnings', 'paymenthistory', 'moneyrequest'].includes(activeTab)) fetchSellerFinances();
  }, [activeTab, userProfile, sellerProfile?.status, profileLoading, profileError, fetchSellerFinances]);



  // TOAST TRIGGER
  const triggerToast = (message, options) => ui.notify(message, options);

  /**
   * Toggle a sales channel and PERSIST it.
   *
   * These checkboxes used to be local state only, so a refresh reverted them.
   * They are now saved to Seller.salesChannels via PATCH /api/sellers/channels,
   * and loaded back from GET /api/sellers/me on mount.
   *
   * `type` is the UI value ('ecommerce' | 'quick'); the API stores the channel
   * value ('ecommerce' | 'grocery').
   */
  const toggleSellerType = async (type) => {
    const prev = selectedTypes;
    let updated;

    if (prev.includes(type)) {
      if (prev.length === 1) {
        triggerToast('At least one sales channel must be enabled.');
        return;
      }
      updated = prev.filter((t) => t !== type);
    } else {
      updated = [...prev, type];
    }

    // Optimistic: flip the checkbox immediately, roll back if the save fails.
    setSelectedTypes(updated);

    // If the seller just disabled the channel they were viewing, move them to
    // one that is still enabled.
    if (!updated.includes(activeMode)) setActiveMode(updated[0]);

    try {
      const res = await fetch(apiUrl('/api/sellers/channels'), {
        method: 'PATCH',
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ channels: updated.map((t) => CHANNEL_OF_MODE[t]) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || 'Could not save sales channels');

      const enabled = updated.includes(type);
      triggerToast(`${type === 'quick' ? 'Quick Commerce' : 'E-Commerce'} ${enabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      setSelectedTypes(prev);           // roll back
      if (!prev.includes(activeMode)) setActiveMode(prev[0]);
      triggerToast(err.message, {type:'error'});
    }
  };

  const [wholesaleRequestBusy, setWholesaleRequestBusy] = useState(false);
  const wholesaleRequestLock = React.useRef(false);
  const requestWholesaleChannel = async () => {
    if (wholesaleRequestLock.current) return { ok: false };
    wholesaleRequestLock.current = true;
    const token = localStorage.getItem('sellerToken');
    setWholesaleRequestBusy(true);
    try {
      const res = await boundedFetch(apiUrl('/api/sellers/wholesale-request'), {
        method: 'POST',
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const body = await res.json().catch(() => ({}));
      if (token !== localStorage.getItem('sellerToken')) return { ok: false, stale: true };
      if (!res.ok) throw new Error(body.message || 'Could not request Wholesale access');
      setSellerProfile((current) => current ? {
        ...current,
        wholesaleChannel: { ...(current.wholesaleChannel || {}), status: body.status },
        salesChannels: body.salesChannels || current.salesChannels,
      } : current);
      triggerToast(body.status === 'approved' ? 'Wholesale access is already approved.' : 'Wholesale access request sent for admin review.');
      await fetchSellerProfile({ fresh: true });
      return { ok: true, status: body.status };
    } catch (err) {
      triggerToast(err.message || 'Could not request Wholesale access', {type:'error'});
      return { ok: false, message: err.message };
    } finally {
      wholesaleRequestLock.current = false;
      setWholesaleRequestBusy(false);
    }
  };

  // OTP TIMER
  useEffect(() => {
    if (otpTimer > 0) {
      const timer = setTimeout(() => setOtpTimer(otpTimer - 1), 1000);
      return () => clearTimeout(timer);
    }
  }, [otpTimer]);

  /**
   * Real OTP login, shared with the buyer app.
   *
   * The number entered here becomes the seller's permanent login identity — the
   * seller profile is created against this account, and they sign in with the
   * same number afterwards. Previously this step was a mock that created no
   * session at all, so submitting the application failed with "please log in".
   */
  const sendOtp = async (intent = 'login') => {
    const phone = normalizePhoneInput(sellerPhone);
    const safeIntent = normalizeSellerIntent(intent);
    if (phone.length !== 10) {
      triggerToast('Please enter a valid 10-digit mobile number.');
      return { ok: false, message: 'Please enter a valid 10-digit mobile number.' };
    }
    setNotAMember(false);
    try {
      // Seller-specific endpoint — checks the phone is already a registered
      // Bulkimart customer rather than auto-creating one (see
      // auth.controller.js's requestSellerOTP doc comment: a seller account
      // is always an extension of an existing customer identity).
      const res = await fetch(apiUrl('/api/auth/seller/send-otp'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sellerOtpPayload(phone, safeIntent)),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (body.meta?.code === 'NOT_A_MEMBER') {
          triggerToast(body.message || 'Mobile number not registered. Please register your store.');
          return { ok: false, code: 'NOT_A_MEMBER', message: body.message };
        }
        if (body.meta?.code === 'SELLER_EXISTS' || body.meta?.code === 'SELLER_NOT_FOUND') {
          triggerToast(body.message);
          return { ok: false, code: body.meta.code, message: body.message };
        }
        throw new Error(body.message || 'Could not send OTP');
      }

      const len = Number(body.otpLength) || 4;
      setOtpLength(len);
      setOtpSent(true);
      setOtpTimer(Number(body.resendAfter) || 30);
      // In mock mode the server returns the OTP so it can be shown while testing.
      triggerToast(body.otp ? `OTP sent. Test code: ${body.otp}` : 'OTP sent to your mobile.');
      return { ok: true, otpLength: len };
    } catch (err) {
      const message = safeErrorMessage(err, 'Could not send OTP');
      triggerToast(message, {type:'error'});
      return { ok: false, message };
    }
  };

  const completeSellerAuthSession = async (body, intent = 'login', referralCode = savedReferralCode('seller')) => {
    const safeIntent = normalizeSellerIntent(intent);
    saveSellerSession(body);
    if (body.user) {
      localStorage.setItem('sellerUserProfile', JSON.stringify(body.user));
      setUserProfile(body.user);
    }
    setOtpVerified(true);
    if (safeIntent === 'register' && referralCode) {
      forgetReferralCode('seller');
      if (body.referral && !body.referral.applied) triggerToast(body.referral.message || 'The referral code was not applied.');
    }
    await fetchSellerProfile();
    await fetchMyProducts();
    await fetchSellerKpis();
    return { ok: true, user: body.user };
  };

  /** Verify the OTP and store the session the rest of the flow depends on. */
  const verifyOtpAndLogin = async (intent = 'login', referralCode = savedReferralCode('seller')) => {
    const phone = normalizePhoneInput(sellerPhone);
    const safeIntent = normalizeSellerIntent(intent);
    if (!otpCode) {
      triggerToast('Please enter the OTP.');
      return { ok: false };
    }
    try {
      const res = await fetch(apiUrl('/api/auth/seller/verify-otp'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...sellerOtpPayload(phone, safeIntent, otpCode), ...(safeIntent === 'register' && referralCode ? { referralCode, deviceId: getPushDeviceId() } : {}) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (body.meta?.code === 'NOT_A_MEMBER') {
          triggerToast(body.message || 'Mobile number not registered. Please register your store.');
          return { ok: false, code: 'NOT_A_MEMBER' };
        }
        if (body.meta?.code === 'SELLER_EXISTS' || body.meta?.code === 'SELLER_NOT_FOUND') {
          triggerToast(body.message);
          return { ok: false, code: body.meta.code, message: body.message };
        }
        throw new Error(body.message || 'OTP verification failed');
      }

      saveSellerSession(body);
      if (body.user) {
        localStorage.setItem('sellerUserProfile', JSON.stringify(body.user));
        setUserProfile(body.user);
      }

      setOtpVerified(true);
      triggerToast('Mobile number verified.');
      if (safeIntent === 'register' && referralCode) {
        forgetReferralCode('seller');
        if (body.referral && !body.referral.applied) triggerToast(body.referral.message || 'The referral code was not applied.');
      }

      await fetchSellerProfile();
      await fetchMyProducts();
      await fetchSellerKpis();

      return { ok: true, user: body.user };
    } catch (err) {
      const message = safeErrorMessage(err, 'OTP verification failed');
      triggerToast(message, {type:'error'});
      return { ok: false, message };
    }
  };

  const verifyAadhaar = () => {
    if (!/^[0-9]{12}$/.test(aadhaarNo)) {
      triggerToast('Aadhaar number must be 12 digits');
      return;
    }
    setAadhaarVerifying(true);
    setTimeout(() => {
      setAadhaarVerifying(false);
      setAadhaarVerified(true);
      triggerToast('Aadhaar verified successfully!');
    }, 1500);
  };

  /** Store the actual File the user selected. Uploaded to Cloudinary on submit. */
  const handleDocUpload = (docKey, file) => {
    if (!file) return;
    const MAX = 5 * 1024 * 1024; // server limit
    if (file.size > MAX) {
      triggerToast('File is too large — maximum size is 5 MB.');
      return;
    }
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
    if (!allowed.includes(file.type)) {
      triggerToast('Only JPG, PNG, WEBP images or PDF files are allowed.');
      return;
    }
    setUploadedDocs(prev => ({ ...prev, [docKey]: file }));
    triggerToast(`${file.name} attached.`);
  };

  /**
   * Submit the whole application to the backend.
   * Runs the real onboarding chain: start → step 1..4 → submit.
   * Documents are uploaded to Cloudinary by the server during steps 2-4.
   */
  /**
   * Joining fee (when switched on): the details are saved first, then the seller chooses "Pay now" or "Pay from
   * earnings" (SellerJoiningFeeCard) and sends the application with { submitOnly: true }, which skips re-uploading.
   */
  const submitSellerApplication = async ({ submitOnly = false } = {}) => {
    if (submitSellerApplicationLock.current) return { ok: false };
    submitSellerApplicationLock.current = true;
    setSubmitting(true);
    setSubmitError('');

    const token = localStorage.getItem('sellerToken');
    if (!token) {
      setSubmitting(false);
      submitSellerApplicationLock.current = false;
      setSubmitError('Please log in with your mobile number before registering as a seller.');
      return { ok: false };
    }

    const AUTH = { Authorization: `Bearer ${token}` };
    const JSON_H = { ...AUTH, 'Content-Type': 'application/json' };
    let profile = {};
    try { profile = JSON.parse(localStorage.getItem('sellerUserProfile') || '{}'); } catch { /* ignore */ }

    const call = async (path, options, label) => {
      const res = await fetch(apiUrl(path), options);
      const body = await res.json().catch(() => ({}));

      // A 401 here means the stored token is no longer usable — expired, or the
      // account it belongs to no longer exists (e.g. the database was re-seeded).
      // Clear the dead session rather than leaving the user stuck on an error.
      if (res.status === 401) {
        deregisterPushToken('seller').catch(() => {});
        localStorage.removeItem('sellerToken');
        localStorage.removeItem('sellerUserProfile');
        throw new Error('Your session has expired. Please log in again with your mobile number, then re-open Become a Seller.');
      }

      if (!res.ok) throw new Error(`${label}: ${body.message || res.status}`);
      return body;
    };

    try {
      if (!submitOnly) {
      const salesChannels = selectedModesToChannels(selectedTypes);
      const registration = { aadhaarNo, bizForm, addressForm, bankForm, uploadedDocs, panNumber, gstDecision, userProfile: profile, selectedTypes, deliveryChoice, quickRadius };
      for (const step of [3, 4, 5, 6, 7]) {
        const issues = sellerStepIssues(step, registration);
        if (issues.length) {
          throw new Error(issues.join(' '));
        }
      }
      await call('/api/sellers/start', {
        method: 'POST',
        headers: JSON_H,
        // The default delivery method is sent only for Shop All; the server stores it once and never lets it change.
        body: JSON.stringify({
          salesChannels,
          ...(salesChannels.includes('ecommerce') ? { defaultDeliveryMethod: deliveryChoice.method, ...(deliveryChoice.method === 'fbb' ? { fbbChargesAccepted: deliveryChoice.fbbChargesAccepted === true } : {}) } : {}),
          ...(salesChannels.includes('grocery') ? { quickRadiusKm: Number(quickRadius) } : {}),
        }),
      }, 'Start');

      await call('/api/sellers/step/1', {
        method: 'PUT',
        headers: JSON_H,
        body: JSON.stringify({
          businessName: bizForm.storeName,
          businessType: 'proprietorship',
          storeDetails: {
            name: bizForm.storeName,
            description: bizForm.description,
            address: addressForm.street,
            landmark: addressForm.landmark,
            city: addressForm.district,
            state: addressForm.state,
            pincode: addressForm.pincode,
            // Quick Commerce needs these to know who this store can reach.
            lat: addressForm.lat,
            lng: addressForm.lng,
            accuracy: addressForm.accuracy,
            source: addressForm.source,
            phone: profile.phone || '',
            email: bizForm.pickupEmail || profile.email || ''
          }
        })
      }, 'Business details');

      const f2 = new FormData();
      f2.append('aadhaarNumber', aadhaarNo);
      f2.append('aadhaarFront', uploadedDocs.aadhaarFront);
      f2.append('aadhaarBack', uploadedDocs.aadhaarBack);
      await call('/api/sellers/step/2', { method: 'PUT', headers: AUTH, body: f2 }, 'Aadhaar KYC');

      const f3 = new FormData();
      f3.append('accountNo', bankForm.accountNumber);
      f3.append('ifsc', bankForm.ifscCode);
      f3.append('holderName', bankForm.holderName);
      f3.append('bankName', bankForm.bankName);
      f3.append('passbookUrl', uploadedDocs.passbook);
      await call('/api/sellers/step/3', { method: 'PUT', headers: AUTH, body: f3 }, 'Bank details');

      const f4 = new FormData();
      f4.append('pan', panNumber);
      f4.append('gstChoice', gstDecision.choice);
      if (gstDecision.choice === 'has_gstin') f4.append('gstin', gstDecision.gstin);
      if (gstDecision.choice === 'assistance') {
        f4.append('gstAssistanceConsent', String(gstDecision.consent));
        f4.append('gstContactName', gstDecision.contactName);
        f4.append('gstAssistanceMessage', gstDecision.message);
      }
      if (uploadedDocs.pan) f4.append('pan_card', uploadedDocs.pan);
      if (uploadedDocs.businessCert) f4.append('trade_license', uploadedDocs.businessCert);
      await call('/api/sellers/step/4', { method: 'PUT', headers: AUTH, body: f4 }, 'Legal documents');

      // Details saved. A joining fee still to choose or pay stops here; the review page shows the choice.
      const joiningFee = await call('/api/sellers/joining-fee', { headers: AUTH }, 'Joining fee');
      if (joiningFee?.data?.required) {
        setJoiningFeeStep(true);
        triggerToast('Your details are saved. Choose how to pay the joining fee to send your application.');
        return { ok: false, joiningFee: true };
      }
      }

      const done = await call('/api/sellers/submit', { method: 'POST', headers: JSON_H }, 'Submit');
      setJoiningFeeStep(false);

      clearSellerDraft(getBrowserStorage(), draftKey);
      setSubmittedSeller(done.seller);
      triggerToast('Application submitted for verification.');
      return { ok: true, seller: done.seller };
    } catch (err) {
      setSubmitError(err.message);
      triggerToast(err.message, {type:'error'});
      return { ok: false };
    } finally {
      setSubmitting(false);
      submitSellerApplicationLock.current = false;
    }
  };

  const handleDocDelete = (docKey) => {
    setUploadedDocs(prev => ({
      ...prev,
      [docKey]: null
    }));
    triggerToast(`Document deleted.`);
  };

  // ADD NEW PRODUCT HANDLER
  const [savingProduct, setSavingProduct] = useState(false);
  const [productError, setProductError] = useState('');

  /**
   * Create a product for real: POST /api/products as multipart.
   *
   * The server re-validates everything (category must be an active LEAF in this
   * seller's channel, 1-5 images, price/stock sanity), so the form's checks are
   * only there to give faster feedback.
   */
  const submitNewProduct = async (form, files, ebookFile = null) => {
    if (productSaveLock.current) return { ok: false };
    productSaveLock.current = true;
    const token = localStorage.getItem('sellerToken');
    const generation = productDraftGeneration.current;
    const current = () => token === localStorage.getItem('sellerToken') && generation === productDraftGeneration.current;
    setSavingProduct(true);
    setProductError('');

    try {
      if (!token) throw new Error('Your session expired. Please sign in again.');
      if (form.fulfillmentType === 'digital' && activeChannel !== 'ecommerce') throw new Error('E-books can only be added from Shop All.');
      if (!form.categoryId) throw new Error('Please select a category.');
      if (form.saveMode !== 'draft' && (!files || files.length === 0)) throw new Error('Please add at least one product image.');
      if (form.fulfillmentType !== 'digital' && (!Array.isArray(form.variants) || form.variants.length === 0)) {
        throw new Error('Please add at least one variant with pricing and stock.');
      }
      if (form.fulfillmentType === 'digital' && !ebookFile) throw new Error('Choose a PDF e-book file before submitting.');

      const fd = new FormData();
      fd.append('roleContext', 'seller');
      fd.append('type', form.sellingChannels?.length === 1 && form.sellingChannels[0] === 'wholesale' ? 'ecommerce' : form.fulfillmentType === 'digital' ? 'ecommerce' : activeChannel);
      if (form.sellingChannels) fd.append('sellingChannels', JSON.stringify(form.sellingChannels));
      fd.append('fulfillmentType', form.fulfillmentType || 'physical');
      fd.append('name', form.name.trim());
      fd.append('category', form.categoryId);
      if (form.desc) fd.append('description', form.desc);
      if (form.brandName) fd.append('brandName', form.brandName);
      // QA #16: send only a chosen rate; an empty one means "use the category's default" (refused if it has none).
      if (form.fulfillmentType === 'digital') fd.append('gstRate', 0);
      else if (form.gstRate !== '' && form.gstRate != null) fd.append('gstRate', form.gstRate);
      fd.append('gstPriceType', 'inclusive'); // Prices always include GST.
      // A new product's own SKU is never sent — the backend always
      // auto-generates it (see Product.js's pre-validate hook), so a
      // seller can never collide with, or guess, another listing's code.
      const createVariants = form.fulfillmentType === 'digital'
        ? [ebookVariant(form)]
        : form.variants.map((v) => ({
            ...(form.sellingChannels?.includes('wholesale') ? { wholesalePricing: v.wholesalePricing, attributes: v.attributes } : {}),
            ...(v.sku !== undefined ? { sku: String(v.sku ?? '').trim() } : {}), // empty = assigned by the server
            name: String(v.name || '').trim(),
            price: Number(v.price),
            mrp: v.mrp !== '' && v.mrp !== undefined ? Number(v.mrp) : Number(v.price),
            stock: Number(v.stock),
            unit: v.unit || 'piece',
            ...(v.weight !== '' && v.weight !== undefined ? { weight: Number(v.weight) } : {}),
            ...(v.options && Object.keys(v.options).length ? { options: v.options } : {}),
            ...(Array.isArray(v.images) ? { images: v.images.filter(Boolean) } : {}),
          }));
      fd.append('variants', JSON.stringify(createVariants));
      appendListingDetails(fd, form);
      if (form.fulfillmentType === 'digital') {
        fd.append('digital', JSON.stringify({
          author: String(form.author || '').trim(),
          language: String(form.language || '').trim(),
          format: 'pdf',
          licenseTerms: String(form.licenseTerms || '').trim(),
          stockTracked: true,
        }));
      }

      /**
       * Same-Day, only when the seller asked for it and only on Shop All.
       *
       * Sent as JSON in a multipart field, the same way `dimensions` already
       * travels — a FormData value is a string, and the server parses it back.
       * Omitted entirely when off, so a listing that never opts in is stored
       * with no `sameDay` field, exactly like every product made before this.
       *
       * Note what is not here: no price. Same-Day changes how the item is
       * delivered, never what it costs.
       */
      if (!form.sellingChannels?.includes('wholesale') && form.fulfillmentType !== 'digital' && activeChannel === 'ecommerce' && form.sameDayEnabled) {
        fd.append('sameDay', JSON.stringify({
          enabled: true,
          processingMinutes: Number(form.processingMinutes),
        }));
      }

      // Delivery method is not sent: the server applies the seller's registered default. When that default is
      // FBB the form carries the charge version the seller accepted (the server refuses a missing or stale one).
      if (!form.sellingChannels?.includes('wholesale') && form.fulfillmentType !== 'digital' && activeChannel === 'ecommerce'
        && form.deliveryMethod === 'fbb' && form.fbbChargeVersion != null) {
        fd.append('fbbChargeVersion', String(form.fbbChargeVersion));
      }

      // Quick Commerce only — see the identical guard in submitProductEdit.
      if (form.fulfillmentType !== 'digital' && !(form.sellingChannels?.length === 1 && form.sellingChannels[0] === 'wholesale') && ['grocery','ecommerce'].includes(activeChannel)) {
        fd.append('returnable', form.returnable ? 'true' : 'false');
        fd.append('returnWindowDays', form.returnable ? (form.returnWindowDays ?? '') : '');
        fd.append('easyReturns', easyReturnsPayload(form));
      }

      files.forEach(({ file }) => fd.append('images', file));

      // NOTE: do not set Content-Type. The browser must generate the multipart
      // boundary itself, otherwise multer cannot parse the request.
      const res = await fetch(apiUrl('/api/products'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: fd,
      });
      const body = await res.json().catch(() => ({}));
      if (!current()) return { ok: false, stale: true };
      if (!res.ok) throw new Error(body.message || 'Could not save the product');

      if (form.fulfillmentType === 'digital') {
        // Keep the draft ID in the editor so a failed upload retry updates this
        // same listing instead of accidentally creating duplicate drafts.
        setEditingProduct(body.product);
        const fileData = new FormData();
        fileData.append('file', asPdfUpload(ebookFile));
        const fileRes = await fetch(apiUrl(`/api/products/${body.product._id}/digital-file`), {
          method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fileData,
        });
        const fileBody = await fileRes.json().catch(() => ({}));
        if (!fileRes.ok) {
          // The listing exists now, so show it in the list and say plainly what is left to do.
          fetchMyProducts().catch(() => {});
          throw new Error(`Your e-book was saved as a draft, but the PDF did not upload${fileBody.message ? `: ${fileBody.message}` : '.'} Tap “Retry PDF Upload”, or close and upload it later from Edit.`);
        }
      }

      if (!current()) return { ok: false, stale: true };
      if (body.product?.isDraft) triggerToast('Draft saved. Customers cannot see it until you publish it.');
      else if (form.fulfillmentType !== 'digital' && body.product?.status === 'pending') triggerToast('Product saved and sent for admin review. It goes live once approved.');
      else triggerToast(form.fulfillmentType === 'digital'
        ? 'E-book listing created and submitted for admin review.'
        : form.sellingChannels?.includes('wholesale') ? 'Wholesale product published.' : 'Product published — it is live for customers now.');
      setShowAddProductModal(false);
      // An e-book create left its draft loaded for a PDF retry; the listing is done now.
      setEditingProduct(null);
      setNewProductForm({
        fulfillmentType: 'physical',
        name: '', categoryId: '', desc: '',
        brandName: '', gstRate: '', gstPriceType: 'inclusive',
        ebookPrice: '', ebookMrp: '', ebookStock: '', author: '', language: '', licenseTerms: '',
        variants: [{ name: 'Default', price: '', mrp: '', stock: '', unit: 'piece', weight: '' }],
        sameDayEnabled: false, processingMinutes: '', returnable: false,
      });
      await fetchMyProducts();
      return { ok: true };
    } catch (err) {
      if (!current()) return { ok: false, stale: true };
      setProductError(err.message);
      triggerToast(err.message, {type:'error'});
      return { ok: false };
    } finally {
      productSaveLock.current = false;
      setSavingProduct(false);
    }
  };

  // UPDATE INVENTORY STOCK — PATCH /api/products/:id/stock, an atomic $inc
  // on the server (see product.controller.js::adjustProductStock) so two
  // rapid adjustments can never lose one to the other. `change` is the
  // signed delta the caller already computed (e.g. StockTab's stepper).
  // Local state is never mutated optimistically here — the row only ever
  // shows what the server just confirmed, via a full re-fetch on success.
  const [stockUpdatingId, setStockUpdatingId] = useState(null);
  // `variantId` (optional) picks which variant changes; omitted = the product's first variant.
  const handleUpdateStock = async (productId, change, variantId) => {
    if (stockUpdatingId) return; // one adjustment in flight at a time
    if (!change) return; // nothing changed
    setStockUpdatingId(productId);
    try {
      const res = await fetch(apiUrl(`/api/products/${productId}/stock`), {
        method: 'PATCH',
        headers: { ...authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify(variantId ? { delta: change, variantId } : { delta: change }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        triggerToast(body.message || 'Could not update stock');
        return;
      }
      await fetchMyProducts();
      triggerToast('Stock updated successfully!');
    } catch (err) {
      triggerToast(err.message || 'Network error updating stock', {type:'error'});
    } finally {
      setStockUpdatingId(null);
    }
  };

  // CHANGE PRODUCT STATUS (ACTIVE/INACTIVE)
  //
  // No real backend flow exists for a seller-controlled visibility toggle.
  // `Product.isActive` is exclusively the admin approval "go live" flag
  // (see product.controller.js::deleteProduct's own comment, and
  // admin.controller.js::approveProduct — never seller-writable), and no
  // route accepts a seller-facing `status` field. This handler is not
  // wired into any Seller UI.
  const handleToggleProductStatus = (productId, newStatus) => {
    setActiveActionsMenuId(null);
    triggerToast('Active/inactive toggle has no backend yet — not available.');
  };

  // DELETE PRODUCT — DELETE /api/products/:id (real soft-delete: sets
  // isDeleted + isActive false server-side, ownership-checked). Local
  // state is only updated by re-fetching from the server after a
  // confirmed 200, never by filtering the array on the assumption the
  // request will succeed.
  const [deletingProductId, setDeletingProductId] = useState(null);
  const handleDeleteProduct = async (productId) => {
    return ui.perform('Are you sure you want to delete this product from listings?', async () => {
    if (deletingProductId) return; // one delete in flight at a time
    setDeletingProductId(productId);
    try {
      const res = await fetch(apiUrl(`/api/products/${productId}`), {
        method: 'DELETE',
        headers: authHeader(),
      });
      const body = await res.json().catch(() => ({}));
      setActiveActionsMenuId(null);
      if (!res.ok) {
        triggerToast(body.message || 'Could not delete this product');
        return;
      }
      await fetchMyProducts();
      triggerToast('Product deleted successfully');
    } catch (err) {
      triggerToast(err.message || 'Network error deleting product', {type:'error'});
    } finally {
      setDeletingProductId(null);
    }

});
};

  // TRANSITION FULFILLMENT ORDER STATUS
  // handleUpdateOrderStatus removed. It repainted the status in local state and
  // told the seller "Order status updated" without calling anything — the
  // customer's view never changed. A button that lies about dispatching an order
  // is worse than no button, so it is gone until there is an endpoint behind it.

  // SUBMIT PAYOUT REQUEST
  const handleRequestPayout = async (e) => {
    e.preventDefault();
    if (payoutSubmissionLock.current) return { ok: false };
    if (!financeSummary?.payoutActionsEnabled) return { ok: false, message: 'Payout requests are unavailable' };
    const amount = Number(payoutAmount);
    if (!amount || amount <= 0) {
      triggerToast('Please enter a valid amount');
      return;
    }
    if (amount > Number(financeSummary?.balances?.eligible || 0)) {
      triggerToast('Insufficient withdrawable balance!');
      return { ok: false };
    }
    const payoutSessionToken = localStorage.getItem('sellerToken');
    payoutSubmissionLock.current = true; setPayoutSubmitting(true);
    try {
      const intent = payoutIntent(sessionStorage, sellerProfile?._id, amount, () => crypto.randomUUID());
      const idempotencyKey = intent.key;
      const res = await fetch(apiUrl('/api/sellers/payouts'), {
        method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ amount }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.success !== true || !body.data?._id || body.data.amount !== amount || !['PENDING', 'APPROVED', 'REJECTED'].includes(body.data.status)) throw new Error(body.message || 'Payout request could not be confirmed; retry uses the same request reference');
      if (payoutSessionToken !== localStorage.getItem('sellerToken')) return { ok: false, sessionChanged: true };
      intent.complete();
      setPayoutAmount(''); setActiveFinanceTab('Overview');
      await fetchSellerFinances(); triggerToast('Payout request submitted.');
      return { ok: true };
    } catch (error) { if (payoutSessionToken !== localStorage.getItem('sellerToken')) return { ok: false, sessionChanged: true }; triggerToast(error.message, {type:'error'}); return { ok: false, message: error.message }; }
    finally { payoutSubmissionLock.current = false; setPayoutSubmitting(false); }
  };


  // SUBMIT SUPPORT TICKET
  const logoutSeller = useCallback(async () => {
    clearPortalRequests('seller');
    stopRing();
    detailGeneration.current++;
    setSelectedOrder(null);
    disconnectSocket();
    await deregisterPushToken('seller').catch(() => {});
    try {
      const token = localStorage.getItem('sellerToken');
      if (token) {
        await boundedFetch(apiUrl('/api/auth/logout'), {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` }
        }, 5000).catch(() => {});
      }
    } finally {
      clearSellerDraft(getBrowserStorage(), draftKey);
      localStorage.removeItem('sellerToken');
      localStorage.removeItem('sellerUserProfile');
      setIsOnboarded(false);
      setSellerProfile(null);
      setUserProfile(null);
      window.location.href = '/seller';
    }
  }, [draftKey]);

  useEffect(() => {
    if (window.location.pathname === '/seller/logout') {
      logoutSeller();
    }
  }, [logoutSeller]);

  return (
    <SellerContext.Provider
      value={{
        logoutSeller,
        userProfile,
        setUserProfile,
        isOnboarded,
        setIsOnboarded,
        onboardingStep,
        setOnboardingStep,
        selectedTypes,
        setSelectedTypes,
        deliveryChoice,
        setDeliveryChoice,
        quickRadius,
        setQuickRadius,
        sellerDeliveryDefault,
        activeMode,
        activeChannel,
        setActiveMode,
        toggleSellerType,
        activeTab,
        setActiveTab,
        toastMessage,
        triggerToast,
        otpSent,
        setOtpSent,
        otpCode,
        setOtpCode,
        otpLength,
        otpTimer,
        setOtpTimer,
        sendOtp,
        sellerPhone,
        setSellerPhone,
        otpVerified,
        verifyOtpAndLogin,
        completeSellerAuthSession,
        setUserProfile,
        notAMember,
        setNotAMember,
        aadhaarVerified,
        setAadhaarVerified,
        aadhaarVerifying,
        setAadhaarVerifying,
        aadhaarNo,
        setAadhaarNo,
        verifyAadhaar,
        bizForm,
        setBizForm,
        addressForm,
        lookupStoreAddress,
        setAddressForm,
        bankForm,
        setBankForm,
        uploadedDocs,
        panNumber,
        setPanNumber,
        gstDecision,
        setGstDecision,
        submitting,
        submitError,
        submittedSeller,
        submitSellerApplication,
        joiningFeeStep,
        setJoiningFeeStep,
        setUploadedDocs,
        handleDocUpload,
        handleDocDelete,
        applicationId,
        applicationDate,
        searchQuery,
        setSearchQuery,
        activeProductTab,
        setActiveProductTab,
        activeOrderTab,
        setActiveOrderTab,
        activeFinanceTab,
        setActiveFinanceTab,
        showAddProductModal,
        setShowAddProductModal,
        selectedOrder,
        setSelectedOrder,
        openSellerOrder, closeSellerOrder, fetchSellerOrder, orderDetailId, orderDetailLoading, orderDetailError, orderListState, setOrderListState,
        trackingOrder,
        setTrackingOrder,
        showReturnPanel,
        setShowReturnPanel,
        selectedReturn,
        setSelectedReturn,
        activeActionsMenuId,
        setActiveActionsMenuId,
        newProductForm,
        setNewProductForm,
        submitNewProduct,
        savingProduct,
        productError,
        handleUpdateStock,
        stockUpdatingId,
        handleToggleProductStatus,
        handleDeleteProduct,
        deletingProductId,
        payoutSubmitting,
        payoutAmount,
        setPayoutAmount,
        handleRequestPayout,
        products,
        productsLoading,
        productsError, productListingMode, setProductListingMode,
        fetchMyProducts,
        sellerKpis,
        salesPerformance,
        sellerKpisLoading, sellerKpisError,
        channelKpis,
        ordersLoading,
        ordersError,
        ordersPagination,
        fetchSellerOrders,
        ledgerPagination,
        updateOrderStatus,
        getFulfillmentOptions,
        selectManualFulfillment,
        startSelfDelivery,
        completeSelfDelivery,
        getSellerCancelStanding,
        createShiprocketShipment,
        dispatchExternalCourier,
        updateExternalCourier,
        getOrderFinancialBreakdown,
        fetchSellerKpis,
        sellerProfile,
        requestWholesaleChannel,
        wholesaleRequestBusy,
        profileLoading,
        profileError, profileSaving, updateSellerProfile,
        fetchSellerProfile,
        saveSameDaySettings,
        platformLimits,
        editingProduct,
        editingProductId,
        setEditingProductId,
        startEditProduct,
        wholesaleVariantId,
        startNewProduct,
        startNewWholesaleProduct,
        applySavedWholesaleTerms,
        submitProductEdit,
        orders,
        payouts,
        financeSummary,
        ledgerEntries,
        financeLoading,
        financeError,
        fetchSellerFinances,
      }}
    >
      {children}
    </SellerContext.Provider>
  );
};

export const useSeller = () => {
  const context = useContext(SellerContext);
  if (!context) {
    throw new Error('useSeller must be used within a SellerProvider');
  }
  return context;
};

export default SellerContext;
