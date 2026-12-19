import RiderWalletCard from '../components/RiderWalletCard';
import React, { useState, useEffect } from 'react';
import { RIDER_COD_CASH_LIMIT } from '../../../../../backend/shared/deliveryCash.mjs';
import { useDelivery } from '../context/DeliveryContext';
import OrderPingModal from '../components/OrderPingModal';
import DepositModal from '../components/DepositModal';
import BrandLogo from '../../../components/BrandLogo';
import ParcelRiderInbox from '../../../components/parcels/ParcelRiderInbox';
import SellerPushControl from '../../Seller/components/SellerPushControl';
import { DeliveryNotificationBell } from '../components/DeliveryNotifications';
import { riderRatingSummary } from '../utils/riderRating';

export const DeliveryDashboardPage = () => {
  const { 
    isOnline, 
    setIsOnline, 
    debitWallet, 
    settleDebitWallet, 
    payoutBalance, 
    acceptOrder,
    declineOrder,
    expireOrder,
    triggerToast,
    earningsData,
    riderName,
    riderProfile,
    riderPingOrder,
    presenceError,
    presenceUpdatedAt,
    presenceUpdating,
    refreshPresence,
    isLicenseExpired
  } = useDelivery();

  const [showDeposit, setShowDeposit] = useState(false);
  const customerRating = riderRatingSummary(riderProfile);

  const handleAccept = () => {
    if (riderPingOrder) {
      acceptOrder(riderPingOrder);
    }
  };

  // The rider explicitly tapped Decline — this calls the backend and is
  // recorded as DECLINED_BY_RIDER. Not the same path as the offer timing
  // out (see handleExpire below and OrderPingModal's onExpire prop) — that
  // distinction is the whole point of this step.
  const handleDecline = () => {
    if (riderPingOrder) {
      declineOrder(riderPingOrder);
    }
  };

  /**
   * The offer ran out the clock, nobody tapped anything.
   *
   * Calls the backend expiry endpoint, not decline — a timeout is not the
   * rider refusing the job, and recording it as DECLINED_BY_RIDER would be
   * false. `expireOrder` itself decides whether/when to clear the on-screen
   * offer, based on the backend's authoritative response.
   */
  const handleExpire = () => {
    if (riderPingOrder) {
      expireOrder(riderPingOrder);
    }
  };

  const codLimit = RIDER_COD_CASH_LIMIT;
  const isWalletWarning = debitWallet >= 1500;
  const isWalletBlocked = debitWallet >= codLimit;

  return (
    <div className="delivery-dashboard-wrapper">
      {/* Top Header Card */}
      <div className="delivery-dashboard-header">
        <BrandLogo audience="delivery" variant="mark" portal="Delivery" />
        <div className="delivery-header-profile">
          <div className="delivery-avatar">
            {(riderName || 'R').charAt(0).toUpperCase()}
          </div>
          <div className="delivery-driver-info">
            <span className="delivery-driver-name">Hi, {riderName || 'Rider'}</span>
            <span className="delivery-driver-vehicle">
              {riderProfile?.vehicleType 
                ? `${riderProfile.vehicleTypeInfo?.label || riderProfile.vehicleType.charAt(0).toUpperCase() + riderProfile.vehicleType.slice(1)} Partner` 
                : 'Delivery Partner'}
            </span>
          </div>
        </div>

        <div className="delivery-header-actions">
        {/* Online/Offline Toggle */}
        <button
          className={`delivery-status-toggle-btn ${isOnline ? 'online' : 'offline'}`}
          onClick={() => {
            if (isLicenseExpired && !isOnline) {
              triggerToast('Driving license has expired! Please update it in Profile to go Online.');
              return;
            }
            if (isWalletBlocked && !isOnline) {
              triggerToast('Debit wallet balance limit exceeded! Settle COD cash to go Online.');
              return;
            }
            // setIsOnline asks the server and shows the server's own message, including a refusal.
            // A second toast here used to announce "Online" even when the server said no.
            setIsOnline(!isOnline);
          }}
        >
          <span className="status-toggle-indicator" />
          {isOnline ? 'Go Offline' : 'Go Online'}
        </button>
        <DeliveryNotificationBell />
        </div>
      </div>

      {/* License Expired Warning Notification Banner */}
      {isLicenseExpired && (
        <div className="delivery-license-expired-alert" style={{
          margin: '12px 16px 0 16px',
          background: '#fee2e2',
          border: '1px solid #f87171',
          borderRadius: '12px',
          padding: '12px 16px',
          display: 'flex',
          alignItems: 'center',
          gap: '12px',
          color: '#991b1b',
          fontSize: '13px',
          lineHeight: '1.4'
        }}>
          <span style={{ fontSize: '22px' }}>⚠️</span>
          <div style={{ flex: 1 }}>
            <strong style={{ display: 'block', fontSize: '14px', marginBottom: '2px' }}>Driving License Expired</strong>
            Your driving license has expired. Please renew and update your license in your profile to accept delivery orders.
          </div>
        </div>
      )}

      <div style={{ margin: '12px 16px 0' }}><RiderWalletCard compact /></div>

      <section className="delivery-rating-card" aria-label="Customer rating">
        <span>Customer rating</span><strong>{customerRating.value}</strong><small>{customerRating.count}</small>
      </section>

      {/* Order-request alerts while the app is closed need the rider's one-time
          permission; the browser only asks after a tap. */}
      <div className="delivery-push-control"><SellerPushControl /></div>

      {/* COD Debit Wallet Status Card */}
      {isOnline && (
        <section className={`delivery-presence-card ${presenceError ? 'parcel-presence-warning' : 'parcel-presence-status'}`} aria-label="Live location">
          <p role={presenceError ? 'alert' : 'status'}>
            {presenceError || <>
              <strong>{presenceUpdatedAt ? 'Location ready' : 'Updating your location'}</strong>
              {presenceUpdatedAt && <small>Updated {new Date(presenceUpdatedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</small>}
            </>}
          </p>
          {/* Never disabled: a tap while a fix is pending restarts it. */}
          <button type="button" className="delivery-presence-btn" onClick={refreshPresence} aria-busy={presenceUpdating}>
            {presenceUpdating ? 'Updating…' : 'Update location'}
          </button>
        </section>
      )}
      <ParcelRiderInbox enabled={riderProfile?.status==='approved'}/>
      <div className="delivery-card delivery-debit-wallet-card">
        <div className="delivery-card-header">
          <span className="delivery-card-title">Cash to deposit</span>
          <span className="delivery-wallet-status">{debitWallet >= codLimit ? 'BLOCKED' : 'ACTIVE'}</span>
        </div>
        <div className="delivery-wallet-balance-row">
          <div className="delivery-balance-col">
            <span className="delivery-balance-val">₹{debitWallet}</span>
            <span className="delivery-balance-label">Cash collected for Bulkimart</span>
          </div>
          <button 
            className="delivery-settle-btn"
            onClick={() => setShowDeposit(true)}
          >
            Deposit to Bulkimart
          </button>
        </div>

        {/* Progress bar tracking maximum cash capacity */}
        <div className="delivery-progress-container">
          <div 
            className={`delivery-progress-bar ${isWalletWarning ? 'warning' : ''} ${isWalletBlocked ? 'blocked' : ''}`}
            style={{ width: `${Math.min((debitWallet / codLimit) * 100, 100)}%` }}
          />
          <div className="delivery-progress-labels">
            <span>₹0</span>
            <span>Limit: ₹{codLimit}</span>
          </div>
        </div>

        {/* COD warnings messages */}
        {isWalletBlocked && (
          <div className="delivery-alert-box blocked">
            ⚠️ <strong>Blocked:</strong> Your cash limit has been reached. Deposit to Bulkimart (UPI unblocks at once) to receive more orders.
          </div>
        )}
        {!isWalletBlocked && isWalletWarning && (
          <div className="delivery-alert-box warning">
            ⚠️ <strong>Nearing Limit:</strong> Deposit the collected cash soon to keep receiving orders.
          </div>
        )}
      </div>

      {/* Today's KPI Dashboard */}
      <div className="delivery-dashboard-kpi-grid">
        {/*
          Today's total is read from the rider's completed deliveries on the
          server (India time), so it survives a reload. Until that read
          succeeds it shows a dash rather than ₹0.
        */}
        <div className="delivery-kpi-card">
          <span className="delivery-kpi-label">Today's Earnings</span>
          <span className="delivery-kpi-val">
            {earningsData.daily.available ? `₹${earningsData.daily.total}` : '—'}
          </span>
          <span className="delivery-kpi-sub">
            {earningsData.daily.available
              ? `${earningsData.daily.trips} trip${earningsData.daily.trips === 1 ? '' : 's'} today`
              : 'Loading today’s trips'}
          </span>
        </div>
        <div className="delivery-kpi-card">
          <span className="delivery-kpi-label">Total Earnings</span>
          <span className="delivery-kpi-val">
            {earningsData.lifetimeServer ? `₹${earningsData.lifetimeServer.total}` : earningsData.lifetime.available ? `₹${Math.round((earningsData.lifetime.total + (earningsData.parcels?.lifetimeTotal || 0)) * 100) / 100}` : '—'}
          </span>
          <span className="delivery-kpi-sub">
            {earningsData.lifetimeServer ? earningsData.lifetimeServer.trips : earningsData.lifetime.trips + (earningsData.parcels?.lifetimeTrips || 0)} delivered all time
          </span>
        </div>
      </div>

      {/* Main Action Duty Area */}
      <div className="delivery-card delivery-duty-listening-card">
        {isOnline ? (
          <div className="delivery-listening-body">
            <div className="delivery-radar-pulse">
              <div className="radar-ring" />
              <div className="radar-ring-2" />
              <div className="radar-center">📡</div>
            </div>
            <h4>Ready for shopping orders</h4>
            <p>New shopping delivery requests will appear here.</p>
            
            {isWalletBlocked ? (
              <p className="delivery-error-text" style={{ color: 'var(--error)', fontWeight: 'bold' }}>
                Deposit collected cash to receive more shopping orders.
              </p>
            ) : (
              <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>
                You will be notified when a new order is available in your area.
              </p>
            )}
          </div>
        ) : (
          <div className="delivery-offline-body" style={{ textAlign: 'center', padding: '20px 0' }}>
            <span className="delivery-offline-icon" style={{ fontSize: 40, display: 'block', marginBottom: 12 }}>💤</span>
            <h4>You are Offline</h4>
            <p>Switch your duty status to Online to start earning.</p>
          </div>
        )}
      </div>

      {/* Order Ping Alert overlay */}
      {riderPingOrder && (
        <OrderPingModal
          order={riderPingOrder}
          onAccept={handleAccept}
          onDecline={handleDecline}
          onExpire={handleExpire}
        />
      )}

      {/* Deposit cash modal */}
      <DepositModal 
        isOpen={showDeposit} 
        onClose={() => setShowDeposit(false)} 
      />
    </div>
  );
};

export default DeliveryDashboardPage;
