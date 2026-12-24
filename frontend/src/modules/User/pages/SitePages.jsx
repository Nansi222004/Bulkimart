import React from 'react';
import { useUser } from '../context/UserContext';
import AccountPageHeader from '../components/AccountPageHeader';
import PrivacyPolicyView from '../../../components/PrivacyPolicyView';
import SiteLink from '../components/site/SiteLink';
import StoreButtons from '../components/site/StoreButtons';
import { useSiteInfo } from '../components/site/siteInfo';
import customerIcon from '../../../assets/app-icon-customer.png';
import sellerIcon from '../../../assets/app-icon-seller.png';
import deliveryIcon from '../../../assets/app-icon-delivery.png';
import '../components/site/Site.css';

const POLICIES = {
  terms: 'Terms & Conditions',
  'refund-policy': 'Refund & Cancellation Policy',
  'shipping-policy': 'Shipping & Delivery Policy',
};
const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

function Page({ title, wide, children }) {
  const { setActiveNav } = useUser();
  // Public pages are often opened from a shared link: Back then goes to the shop, not to a login screen.
  const back = () => { if (window.history.state?.nav) window.history.back(); else setActiveNav('home'); };
  return <div className={`account-subpage site-page${wide ? ' site-page--wide' : ''}`}>
    <AccountPageHeader title={title} onBack={back} />
    <div className="account-subpage-body">{children}</div>
  </div>;
}

function Contact() {
  const { info, failed } = useSiteInfo();
  const hasDetails = info && (info.supportPhone || info.supportEmail || info.address || info.legalName);
  return <Page title="Contact us">
    <section className="site-card">
      <h2>Help with an order</h2>
      <p>The quickest way is Help &amp; Support: sign in, choose your order and chat with us.</p>
      <SiteLink to="support" className="site-btn">Open Help &amp; Support</SiteLink>
    </section>
    {!info && !failed && <p role="status">Loading contact details…</p>}
    {failed && <p role="alert">Contact details could not be loaded. Please refresh the page.</p>}
    {hasDetails && <section className="site-card">
      <h2>{info.legalName || 'Bulkimart'}</h2>
      <dl className="site-contact">
        {info.address && <><dt>Address</dt><dd>{info.address}</dd></>}
        {info.supportPhone && <><dt>Phone</dt><dd><a href={`tel:${info.supportPhone.replace(/[^+\d]/g, '')}`}>{info.supportPhone}</a></dd></>}
        {info.supportEmail && <><dt>Email</dt><dd><a href={`mailto:${info.supportEmail}`}>{info.supportEmail}</a></dd></>}
        {info.supportHours && <><dt>Hours</dt><dd>{info.supportHours}</dd></>}
      </dl>
    </section>}
  </Page>;
}

const Icon = ({ children }) => <svg className="site-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
const REASONS = [
  ['Two ways to sell', 'Quick Commerce for customers nearby, and Shop All for customers further away.', <path d="M4 10v10h16V10M3 10l2-6h14l2 6zM9 20v-6h6v6" />],
  ['Choose how to deliver', 'Use Bulkimart’s delivery partners and couriers, or deliver orders yourself.', <><path d="M2 6h12v10H2zM14 10h4l4 3v3h-8z" /><circle cx="7" cy="18" r="2" /><circle cx="18" cy="18" r="2" /></>],
  ['Clear earnings', 'See what each order earns, and get payouts to your bank account.', <path d="M6 4h12M6 9h12M6 4h4a5 5 0 0 1 0 10H6l8 7" />],
  ['Simple to run', 'Add products one by one or upload them from Excel, and print shipping labels.', <path d="M9 3h6v3H9zM9 4H5v17h14V4h-4M8.5 13.5l2.5 2.5 4.5-5" />],
];

function BecomeSeller() {
  const { info } = useSiteInfo();
  const fee = info?.sellerJoiningFee;
  return <Page title="Become a Seller" wide>
    <section className="site-hero">
      <div className="site-hero-text">
        <h2>Sell to customers near you and across India</h2>
        <p>List your products once and get orders on the Bulkimart app and website. Manage everything from your phone.</p>
        <div className="site-hero-actions">
          <StoreButtons play={info?.playSeller} appStore={info?.appStoreSeller} app="Bulkimart Seller" />
          <a className="site-btn site-btn--light" href="/seller">Register on the website</a>
        </div>
      </div>
      <div className="site-hero-panel">
        <h3>Keep these ready</h3>
        <ul>
          <li>Mobile number for OTP login</li>
          <li>PAN number</li>
          <li>Aadhaar card (front and back)</li>
          <li>Bank account with passbook or cancelled cheque</li>
          <li>GST number if you have one, or ask for registration help while registering</li>
        </ul>
        <p>Some products, such as food, need an extra licence.</p>
      </div>
    </section>
    <section><h2 className="site-heading">Why sell on Bulkimart</h2>
      <ul className="site-tiles">
        {REASONS.map(([title, text, icon]) => <li key={title}><Icon>{icon}</Icon><strong>{title}</strong><span>{text}</span></li>)}
      </ul>
    </section>
    <section><h2 className="site-heading">How to start</h2>
      <ol className="site-steps">
        <li><strong>Register</strong><span>Sign up with your mobile number and OTP, in the Seller app or on the website.</span></li>
        <li><strong>Add your store</strong><span>Enter your store address and bank account, and upload your documents.</span></li>
        <li><strong>Get approved</strong><span>Our team checks your details and tells you the result.</span></li>
        <li><strong>Start selling</strong><span>Add your products, accept orders, pack them and hand them over.</span></li>
      </ol>
    </section>
    <div className="site-columns">
    {info && <section className="site-card"><h2>Fees</h2>
      {fee?.enabled && <p><strong>Joining fee: {rupees(fee.feePaise)}</strong>{fee.payNowPaise < fee.feePaise ? `, or ${rupees(fee.payNowPaise)} if you pay online while registering` : ''}. You can pay it now, or let {fee.deductionPercent}% of each order’s earnings go towards it until it is paid.</p>}
      {fee && !fee.enabled && <p><strong>There is no joining fee for new sellers right now.</strong></p>}
      {info.sellerFeesNote ? <p className="site-prewrap">{info.sellerFeesNote}</p> : <p>For current commission and other charges, please <SiteLink to="contact">contact us</SiteLink> before you register.</p>}
    </section>}
    <section className="site-card"><h2>Common questions</h2>
      <details><summary>I use an iPhone. Can I sell?</summary><p>Yes. Register and manage your store on the website at bulkimart.in/seller.</p></details>
      <details><summary>Can I sell without a GST number?</summary><p>You can apply without one. What you are allowed to sell without GST depends on the law and your business.</p></details>
      <details><summary>When do I get my money?</summary><p>Earnings for an order become available after it is delivered and its return period is over.</p></details>
    </section>
    </div>
  </Page>;
}

function GetApp() {
  const { info, failed } = useSiteInfo();
  const apps = info ? [
    ['Bulkimart', 'For customers', ['Shop from nearby stores and Shop All', 'Track your orders', 'Send parcels'], customerIcon, info.playCustomer, info.appStoreCustomer],
    ['Bulkimart Seller', 'For stores', ['Add and manage products', 'Accept orders and print labels', 'See earnings and payouts'], sellerIcon, info.playSeller, info.appStoreSeller],
    ['Bulkimart Delivery', 'For delivery partners', ['Get delivery trips', 'Follow the route to each stop', 'See your earnings'], deliveryIcon, info.playDelivery, info.appStoreDelivery],
  ].filter(([, , , , play, appStore]) => play || appStore) : [];
  return <Page title="Get the app" wide>
    {!info && !failed && <p role="status">Loading apps…</p>}
    {failed && <p role="alert">App links could not be loaded. Please refresh the page.</p>}
    {apps.length > 0 && <div className="site-apps">
      {apps.map(([name, who, points, icon, play, appStore]) => <section key={name} className="site-card site-app">
        <div className="site-app-head"><img src={icon} alt="" width="64" height="64" /><div><h2>{name}</h2><p>{who}</p></div></div>
        <ul>{points.map((point) => <li key={point}>{point}</li>)}</ul>
        <StoreButtons play={play} appStore={appStore} app={name} />
      </section>)}
    </div>}
    {info && !info.appStoreCustomer && <p className="site-note"><strong>Using an iPhone?</strong> You can shop on this website, no app needed.</p>}
  </Page>;
}

export default function SitePages({ page }) {
  if (page === 'contact') return <Contact />;
  if (page === 'become-a-seller') return <BecomeSeller />;
  if (page === 'get-app') return <GetApp />;
  return <Page title={POLICIES[page]}><PrivacyPolicyView key={page} slug={page} label={POLICIES[page]} /></Page>;
}
