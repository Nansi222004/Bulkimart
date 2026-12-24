import React from 'react';
import { useUser } from '../context/UserContext';
import AccountPageHeader from '../components/AccountPageHeader';
import PrivacyPolicyView from '../../../components/PrivacyPolicyView';
import SiteLink from '../components/site/SiteLink';
import StoreButtons from '../components/site/StoreButtons';
import { useSiteInfo } from '../components/site/siteInfo';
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

function BecomeSeller() {
  const { info } = useSiteInfo();
  const fee = info?.sellerJoiningFee;
  return <Page title="Become a Seller" wide>
    <section className="site-hero">
      <h2>Sell to customers near you and across India</h2>
      <p>List your products once and get orders on the Bulkimart app and website. Manage everything from your phone.</p>
      <div className="site-hero-actions">
        <StoreButtons play={info?.playSeller} appStore={info?.appStoreSeller} app="Bulkimart Seller" />
        <a className="site-btn site-btn--light" href="/seller">Register on the website</a>
      </div>
    </section>
    <section className="site-card"><h2>Why sell on Bulkimart</h2>
      <ul className="site-tiles">
        <li><strong>Two ways to sell</strong><span>Quick Commerce for customers nearby, and Shop All for customers further away.</span></li>
        <li><strong>Choose how to deliver</strong><span>Use Bulkimart’s delivery partners and couriers, or deliver orders yourself.</span></li>
        <li><strong>Clear earnings</strong><span>See what each order earns, and get payouts to your bank account.</span></li>
        <li><strong>Simple to run</strong><span>Add products one by one or upload them from Excel, and print shipping labels.</span></li>
      </ul>
    </section>
    <section className="site-card"><h2>How to start</h2>
      <ol className="site-steps">
        <li><strong>Register</strong><span>Sign up with your mobile number and OTP, in the Seller app or on the website.</span></li>
        <li><strong>Add your store</strong><span>Enter your store address and bank account, and upload your documents.</span></li>
        <li><strong>Get approved</strong><span>Our team checks your details and tells you the result.</span></li>
        <li><strong>Start selling</strong><span>Add your products, accept orders, pack them and hand them over.</span></li>
      </ol>
    </section>
    <section className="site-card"><h2>What you need</h2>
      <ul>
        <li>Mobile number for OTP login</li>
        <li>PAN number</li>
        <li>Aadhaar card (front and back)</li>
        <li>Bank account with passbook or cancelled cheque</li>
        <li>GST number if you have one. You can also ask for GST registration help while registering.</li>
      </ul>
      <p>Some products, such as food, need an extra licence.</p>
    </section>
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
  </Page>;
}

function GetApp() {
  const { info, failed } = useSiteInfo();
  const apps = info ? [
    ['Bulkimart', 'For customers: shop, track orders and send parcels.', info.playCustomer, info.appStoreCustomer],
    ['Bulkimart Seller', 'For stores: products, orders, labels and payouts.', info.playSeller, info.appStoreSeller],
    ['Bulkimart Delivery', 'For delivery partners: trips and earnings.', info.playDelivery, info.appStoreDelivery],
  ].filter(([, , play, appStore]) => play || appStore) : [];
  return <Page title="Get the app">
    {!info && !failed && <p role="status">Loading apps…</p>}
    {failed && <p role="alert">App links could not be loaded. Please refresh the page.</p>}
    {apps.map(([name, text, play, appStore]) => <section key={name} className="site-card"><h2>{name}</h2><p>{text}</p><StoreButtons play={play} appStore={appStore} app={name} /></section>)}
    {info && !info.appStoreCustomer && <p>Using an iPhone? You can use everything for shopping on this website.</p>}
  </Page>;
}

export default function SitePages({ page }) {
  if (page === 'contact') return <Contact />;
  if (page === 'become-a-seller') return <BecomeSeller />;
  if (page === 'get-app') return <GetApp />;
  return <Page title={POLICIES[page]}><PrivacyPolicyView key={page} slug={page} label={POLICIES[page]} /></Page>;
}
