import React from 'react';
import { useUser } from '../../context/UserContext';
import bulkimartIcon from '../../../../assets/logo-icon-transparent.png';
import SiteLink from './SiteLink';
import StoreButtons from './StoreButtons';
import { useSiteInfo } from './siteInfo';
import './Site.css';

export default function SiteFooter() {
  const { setActiveNav, setActiveMode, setActiveSubNav } = useUser();
  const { info } = useSiteInfo();
  const openStore = (mode) => () => { setActiveNav('home'); setActiveMode(mode); setActiveSubNav(mode === 'quick' ? 'grocery--home' : 'ecommerce--smart-buy'); };
  return <footer className="site-footer">
    <div className="site-footer-inner">
      <div className="site-footer-grid">
        <section className="site-footer-about" aria-label="About Bulkimart">
          <span className="site-footer-brand"><img src={bulkimartIcon} alt="" width="40" height="40" /><span><strong>Bulkimart</strong><small>Sabse Smart Bulkimart</small></span></span>
          <p>Daily needs from nearby stores and Shop All products, delivered to your door.</p>
          {(info?.legalName || info?.address) && <address>{info.legalName && <strong>{info.legalName}</strong>}{info.address && <span>{info.address}</span>}</address>}
          {info?.supportPhone && <a href={`tel:${info.supportPhone.replace(/[^+\d]/g, '')}`}>{info.supportPhone}</a>}
          {info?.supportEmail && <a href={`mailto:${info.supportEmail}`}>{info.supportEmail}</a>}
        </section>
        <nav className="site-footer-shop" aria-label="Shop"><h2>Shop</h2>
          <SiteLink to="home" onOpen={openStore('shop-all')}>Shop All</SiteLink>
          <SiteLink to="home" onOpen={openStore('quick')}>Quick Commerce</SiteLink>
          <SiteLink to="services">Services</SiteLink>
          <SiteLink to="orders">My orders</SiteLink>
        </nav>
        <nav className="site-footer-work" aria-label="Work with us"><h2>Work with us</h2>
          <SiteLink to="become-a-seller">Become a Seller</SiteLink>
          <a href="/seller">Seller login</a>
          {info?.playDelivery && <a href={info.playDelivery} target="_blank" rel="noopener noreferrer">Become a Delivery Partner</a>}
        </nav>
        <nav className="site-footer-help" aria-label="Help and policies"><h2>Help &amp; policies</h2>
          <SiteLink to="contact">Contact us</SiteLink>
          <SiteLink to="terms">Terms &amp; Conditions</SiteLink>
          <SiteLink to="refund-policy">Refund &amp; Cancellation</SiteLink>
          <SiteLink to="shipping-policy">Shipping &amp; Delivery</SiteLink>
          <SiteLink to="privacy-policy">Privacy Policy</SiteLink>
        </nav>
        <div className="site-footer-app"><h2>Get the app</h2>
          <p>Shop, track orders and send parcels from your phone.</p>
          <StoreButtons play={info?.playCustomer} appStore={info?.appStoreCustomer} app="Bulkimart" />
          <SiteLink to="get-app">All Bulkimart apps</SiteLink>
        </div>
      </div>
      <div className="site-footer-legal">
        <small>© {new Date().getFullYear()} {info?.legalName || 'Bulkimart'}. All rights reserved.</small>
      </div>
    </div>
  </footer>;
}
