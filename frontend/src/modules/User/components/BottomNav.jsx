import React from 'react';
import { useUser } from '../context/UserContext';
import useTypingFocus from '../../../hooks/useTypingFocus';
import { SERVICES_TAB_EVENT, useParcelServiceName } from '../../../components/services/ServicesHub';

const ICONS = {
  home: (color, active) => (
    <svg width="23" height="23" viewBox="0 0 24 24" fill={active ? color : 'none'} stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <polyline points="9 22 9 12 15 12 15 22" />
    </svg>
  ),
  categories: (color) => (
    <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
    </svg>
  ),
  // Same truck icon as the customer app's Parcel tab (mobile-user/src/components/icons.jsx TruckIcon).
  services: (color) => (
    <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="1" y="3" width="15" height="13" />
      <polygon points="16 8 20 8 23 11 23 16 16 16 16 8" />
      <circle cx="5.5" cy="18.5" r="2.5" />
      <circle cx="18.5" cy="18.5" r="2.5" />
    </svg>
  ),
  orders: (color) => (
    <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 2h12l3 5-9 5-9-5 3-5z" />
      <path d="M3 7v10l9 5 9-5V7" />
      <path d="M12 12v10" />
    </svg>
  ),
  account: (color) => (
    <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  ),
};

const BottomNav = () => {
  const { activeNav, setActiveNav } = useUser();
  const typing = useTypingFocus();
  // The admin may rename the parcel service (e.g. "Transport"); its short name labels this tab.
  const parcelNames = useParcelServiceName();
  const items = [
    { id: 'home', label: 'Home' },
    { id: 'categories', label: 'Categories' },
    // The Services page with its Parcel toggle selected, as in the customer app's tab bar.
    // The Home "Services" quick action opens the same page on Legal Services (/services?tab=legal).
    { id: 'services', label: parcelNames.shortName },
    { id: 'orders', label: 'Orders' },
    { id: 'account', label: 'Profile' },
  ];

  if (typing) return null;

  return (
    <nav className="bottom-nav-bar" aria-label="Customer navigation">
      {items.map((item) => {
        // Stays highlighted inside the Services page and the parcel / legal screens it opens.
        const active = activeNav === item.id || (item.id === 'services' && ['legal-services', 'parcel-delivery'].includes(activeNav));
        const open = () => {
          // Already on Services (perhaps on Legal Services): switch the toggle back to Parcel.
          if (item.id === 'services' && window.location.pathname === '/services') window.dispatchEvent(new CustomEvent(SERVICES_TAB_EVENT, { detail: 'parcel' }));
          setActiveNav(item.id);
        };
        const color = active ? 'var(--nav-active-color, var(--primary))' : 'var(--nav-inactive-color, var(--text-secondary))';
        return (
          <button key={item.id} type="button" className={`nav-item ${active ? 'active' : ''}`} onClick={open} aria-current={active ? 'page' : undefined}>
            <span className="nav-icon-container">
              {ICONS[item.id](color, active)}
            </span>
            <span className="nav-label">{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
};

export default BottomNav;
