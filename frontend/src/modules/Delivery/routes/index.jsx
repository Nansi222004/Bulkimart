import React, { useState, useEffect, useRef } from 'react';
import PullToRefresh from '../../../components/pullToRefresh/PullToRefresh';
import { useRefreshHandler } from '../../../utils/refreshRegistry';
import { DeliveryProvider, useDelivery } from '../context/DeliveryContext';
import DeliveryAuthPage from '../pages/DeliveryAuthPage';
import DeliveryOnboardingPage from '../pages/DeliveryOnboardingPage';
import DeliveryDashboardPage from '../pages/DeliveryDashboardPage';
import ActiveDeliveryPage from '../pages/ActiveDeliveryPage';
import EarningsPage from '../pages/EarningsPage';
import RiderHistoryPage from '../pages/RiderHistoryPage';
import ReturnPickupsPage from '../pages/ReturnPickupsPage';
import DeliveryProfilePage from '../pages/DeliveryProfilePage';
import DeliverySupportPage from '../pages/DeliverySupportPage';
import PrivacyPolicyView from '../../../components/PrivacyPolicyView';
import ParcelOperations from '../../../components/parcels/ParcelOperations';
import DeliveryNavbar from '../components/DeliveryNavbar';
import DeliveryNotifications, { DeliveryNotificationBell } from '../components/DeliveryNotifications';
import ReturnPickupPingModal from '../components/ReturnPickupPingModal';
import ParcelOfferPopup from '../../../components/parcels/ParcelOfferPopup';
import '../Delivery.css';
import { DELIVERY_SESSION_CHANGED } from '../../../utils/deliverySession';
import ReferEarnPanel from '../../../components/referral/ReferEarnPanel';
import OnboardingTrainingPrompt from '../../shared/OnboardingTrainingPrompt';

const PAGE_TITLES = { earnings: 'Earnings', history: 'Trip History', returns: 'Return Pickups', profile: 'My Profile', support: 'Help & Support', 'privacy-policy': 'Privacy Policy', refer: 'Refer & Earn' };

const DeliveryRoutesContent = () => {
  const {
    isOnboarded, riderAuthed, bootstrapping, activeOrder, toastMessage, sessionError, retrySession,
    returnPickupPingOffer, acceptReturnPickup, declineReturnPickup, expireReturnPickup,
    refreshRiderFinances, refreshRiderStatus, isOnline, riderProfile,
  } = useDelivery();
  const mainScroll = useRef(null);
  // Pull down to refresh the rider's profile, earnings and balances. A page with its own refresh overrides this.
  useRefreshHandler(async () => {
    await Promise.allSettled([refreshRiderFinances?.(), refreshRiderStatus?.()]);
    window.dispatchEvent(new Event('focus'));
  });
  const [currentPath, setCurrentPath] = useState(window.location.pathname);

  // Sync state with location change events (popstate, pushstate, replacestate)
  useEffect(() => {
    const handleLocationChange = () => {
      setCurrentPath(window.location.pathname);
    };
    
    window.addEventListener('popstate', handleLocationChange);
    
    // Add listeners for dynamic context shifts (when App.jsx pushes new states)
    const interval = setInterval(() => {
      if (window.location.pathname !== currentPath) {
        setCurrentPath(window.location.pathname);
      }
    }, 200);

    return () => {
      window.removeEventListener('popstate', handleLocationChange);
      clearInterval(interval);
    };
  }, [currentPath]);

  // Determine active tab from URL subpath
  const getActiveTab = () => {
    if (currentPath.endsWith('/parcels')) return 'parcels';
    if (currentPath.endsWith('/earnings')) return 'earnings';
    if (currentPath.endsWith('/history')) return 'history';
    // /delivery/returns/<id> is one pickup's full-page view inside the Returns tab.
    if (/\/returns(?:\/[a-f\d]{24})?$/i.test(currentPath)) return 'returns';
    if (currentPath.endsWith('/profile')) return 'profile';
    if (currentPath.endsWith('/support')) return 'support';
    if (currentPath.endsWith('/privacy-policy')) return 'privacy-policy';
    if (currentPath.endsWith('/refer')) return 'refer';
    return 'dashboard';
  };

  const activeTab = getActiveTab();

  const handleTabChange = (tabName) => {
    const pathSuffix = tabName === 'dashboard' ? 'dashboard' : tabName;
    window.history.pushState(null, '', `/delivery/${pathSuffix}`);
    setCurrentPath(`/delivery/${pathSuffix}`);
  };

  // An existing token is still being checked. Rendering the sign-in form now
  // would flash it at a rider who is already signed in.
  if (sessionError) return <div className="delivery-app-container" role="alert">{sessionError}<button type="button" onClick={retrySession}>Retry verification</button></div>;
  if (bootstrapping) {
    return (
      <div className="delivery-app-container">
        <div className="delivery-loading-text" style={{ padding: 40, textAlign: 'center' }}>
          Loading…
        </div>
      </div>
    );
  }

  // Nothing in the rider flow works without a session — the onboarding steps,
  // the location save and the document uploads all call authenticated endpoints.
  // So the phone check comes first, before any of it is shown.
  if (!riderAuthed) {
    return (
      <div className="delivery-app-container delivery-auth-viewport">
        {toastMessage && <div className="delivery-toast-banner">{toastMessage}</div>}
        <DeliveryAuthPage />
      </div>
    );
  }

  // If driver has not onboarded, force Onboarding Page layout
  if (!isOnboarded) {
    return (
      <div className="delivery-app-container">
        {toastMessage && <div className="delivery-toast-banner">{toastMessage}</div>}
        <div className="delivery-main-viewport delivery-onboarding-viewport">
          <DeliveryOnboardingPage />
        </div>
      </div>
    );
  }

  // Mirrors renderActiveView: parcels first, then an active trip, then the tab.
  const pageTitle = activeTab === 'parcels' ? 'Parcels' : activeOrder ? 'Current delivery' : PAGE_TITLES[activeTab];

  // Active delivery overlay overrides subpaths if an active order is being processed
  const renderActiveView = () => {
    if (activeTab === 'parcels') return <ParcelOperations />;
    if (activeOrder) {
      return <ActiveDeliveryPage />;
    }
    
    switch (activeTab) {
      case 'dashboard':
        return <DeliveryDashboardPage />;
      case 'earnings':
        return <EarningsPage />;
      case 'history':
        return <RiderHistoryPage />;
      case 'returns':
        return <ReturnPickupsPage />;
      case 'profile':
        return <DeliveryProfilePage />;
      case 'support':
        return <DeliverySupportPage />;
      case 'refer':
        return <div style={{ padding: 16 }}><ReferEarnPanel tokenKey="deliveryToken" /></div>;
      case 'privacy-policy':
        return <div style={{ padding: 16 }}><PrivacyPolicyView slug="delivery-policy" /></div>;
      default:
        return <DeliveryDashboardPage />;
    }
  };

  return (
    <div className="delivery-app-container">
      <DeliveryNotifications onNavigate={route => {
        window.history.pushState(null, '', route); setCurrentPath(route.split(/[?#]/)[0]);
      }}>
      {/* Toast Alert popups */}
      {toastMessage && <div className="delivery-toast-banner">{toastMessage}</div>}

      {/* Fixed title bar with the notification bell for every screen except
          Duty, whose own sticky header carries the bell. */}
      {pageTitle && (
        <header className="delivery-page-appbar"><h1>{pageTitle}</h1><DeliveryNotificationBell /></header>
      )}

      {/* Main content scroll container */}
      <div className="delivery-main-viewport" ref={mainScroll}>
        {renderActiveView()}
      </div>
      <PullToRefresh scrollRef={mainScroll} disabled={Boolean(activeOrder)} />
      {/* Compulsory training: shown to approved riders (not while registering) until watched or skipped for the day. */}
      <OnboardingTrainingPrompt audience="delivery" token={localStorage.getItem('deliveryToken')} />

      {/*
        QUICK COMMERCE ONLY — rendered here, above every tab/subpath (not
        inside DeliveryDashboardPage the way OrderPingModal is), so a return
        pickup offer stays on screen no matter which route the rider is on
        (Section 17.5) — including on top of an active forward delivery.
      */}
      {returnPickupPingOffer && (
        <ReturnPickupPingModal
          offer={returnPickupPingOffer}
          onAccept={() => acceptReturnPickup(returnPickupPingOffer.returnId)}
          onDecline={() => declineReturnPickup(returnPickupPingOffer.returnId)}
          onExpire={() => expireReturnPickup(returnPickupPingOffer.returnId)}
        />
      )}

      {/* Parcel offers pop up on every tab too, with the server's acceptance countdown. */}
      <ParcelOfferPopup
        enabled={isOnline && riderProfile?.status === 'approved'}
        onAccepted={(id) => { window.history.pushState(null, '', `/delivery/parcels?parcel=${id}`); setCurrentPath('/delivery/parcels'); }}
      />

      {/* Bottom navbar for mobile viewport (hidden if in active delivery) */}
      {!activeOrder && (
        <DeliveryNavbar activeTab={activeTab} setActiveTab={handleTabChange} />
      )}
      </DeliveryNotifications>
    </div>
  );
};

export const DeliveryRoutes = () => {
  const [session, setSession] = useState(() => ({ token: localStorage.getItem('deliveryToken'), revision: 0 }));
  useEffect(() => {
    const sync = event => {
      if (event.type === 'storage' && event.key && event.key !== 'deliveryToken') return;
      setSession(previous => ({ token: localStorage.getItem('deliveryToken'), revision: previous.revision + 1 }));
    };
    window.addEventListener(DELIVERY_SESSION_CHANGED, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(DELIVERY_SESSION_CHANGED, sync); window.removeEventListener('storage', sync); };
  }, []);
  return (
    <DeliveryProvider key={`${session.token || 'guest'}:${session.revision}`}>
      <DeliveryRoutesContent />
    </DeliveryProvider>
  );
};

export default DeliveryRoutes;
