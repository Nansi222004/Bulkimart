import React, { useState, useEffect } from 'react';
import { useDelivery } from '../context/DeliveryContext';
import DepositModal from '../components/DepositModal';
import DeliveryFinancePanel from '../components/DeliveryFinancePanel';
import RiderWalletCard from '../components/RiderWalletCard';
import JoiningFeeCard from '../components/JoiningFeeCard';
import { socket } from '../../../utils/socket';
import { formatDateTime } from '../../../utils/dateFormat';

export const EarningsPage = () => {
  const {
    payoutBalance,
    cashoutEarnings,
    payoutHistory,
    payoutRequesting,
    payoutActionsEnabled,
    refreshRiderFinances,
    fetchPayoutHistory,
    debitWallet,
    settleDebitWallet,
    earningsData,
    riderProfile
  } = useDelivery();

  const [period, setPeriod] = useState('daily'); // daily, weekly, lifetime
  const [showDeposit, setShowDeposit] = useState(false);
  const [financeError, setFinanceError] = useState('');
  const [refreshingFinance, setRefreshingFinance] = useState(false);
  const refreshFinance = async () => {
    setRefreshingFinance(true); setFinanceError('');
    try { await refreshRiderFinances?.(); } catch (error) { setFinanceError(error.message); }
    finally { setRefreshingFinance(false); }
  };
  useEffect(() => {
    let active = true;
    const refresh = async () => { try { await refreshRiderFinances?.(); if (active) setFinanceError(''); } catch (error) { if (active) setFinanceError(error.message); } };
    const onNew = payload => { if (payload?.event === 'COD_CASH_SETTLED' || /^PAYOUT_/.test(payload?.event || '')) refresh(); };
    refresh(); window.addEventListener?.('focus', refresh); socket.on('notification_new', onNew);
    return () => { active = false; window.removeEventListener?.('focus', refresh); socket.off('notification_new', onNew); };
  }, [refreshRiderFinances]);

  useEffect(() => { fetchPayoutHistory(); }, [fetchPayoutHistory]);

  const hasPendingRequest = payoutHistory.some((p) => p.status === 'pending');

  // Today's and this week's totals already include parcel jobs from the server; the lifetime
  // figure comes from the partner record, which counts shopping trips only, so parcels are added here.
  const parcels = earningsData.parcels;
  const base = earningsData[period];
  const server = earningsData.lifetimeServer;
  const data = period === 'lifetime' && server ? { ...base, total: server.total, trips: server.trips }
    : period === 'lifetime' && parcels
      ? { ...base, total: Math.round((base.total + parcels.lifetimeTotal) * 100) / 100, trips: base.trips + parcels.lifetimeTrips }
      : base;
  const parcelPeriodTotal = !parcels ? 0 : period === 'lifetime' ? parcels.lifetimeTotal : period === 'weekly' ? parcels.weekTotal
    : (data.breakdown || []).filter((trip) => trip.type === 'Parcel delivery').reduce((n, trip) => n + trip.amount, 0);

  /**
   * A figure we cannot vouch for is shown as a dash, never as ₹0. `lifetime`
   * comes from the partner record; today's and this week's totals come from
   * the rider's completed deliveries on the server.
   */
  const money = (n) => (data.available ? `₹${n}` : '—');
  const count = (n) => (data.available ? n : '—');

  return (
    <div className="delivery-earnings-wrapper">
      <RiderWalletCard />
      <JoiningFeeCard mode="earnings" />
      <div id="rider-cod-records"><DeliveryFinancePanel onChanged={refreshFinance} /></div>
      {/* Payout balance top card */}
      <div className="delivery-card delivery-payout-balance-card">
        <span className="delivery-card-title" style={{ color: 'rgba(255,255,255,0.85)' }}>Available Payout Balance</span>
        <div className="delivery-payout-row">
          <span className="delivery-payout-amount">{riderProfile?.finance ? `₹${payoutBalance}` : '—'}</span>
          <button
            className="delivery-cashout-btn"
            onClick={cashoutEarnings}
            disabled={!!financeError || !riderProfile?.finance || !payoutActionsEnabled || payoutBalance <= 0 || payoutRequesting || hasPendingRequest}
          >
            {payoutRequesting ? 'Requesting…' : hasPendingRequest ? 'Request pending' : 'Cashout to Bank'}
          </button>
        </div>
        <p className="delivery-payout-footer-label">
          {riderProfile?.bankDetails?.accountNo
            ? `Linked bank: ${riderProfile.bankDetails.bankName || 'Bank account'} (•••• ${riderProfile.bankDetails.accountNo.slice(-4)})`
            : riderProfile?.bankDetails?.upiId ? 'UPI account linked' : 'No bank/UPI on file — add one before requesting a payout'}
        </p>
        <button type="button" className="delivery-secondary-action-btn" disabled={refreshingFinance || payoutRequesting} onClick={refreshFinance}>{refreshingFinance ? 'Refreshing…' : 'Refresh payout status'}</button>
        {financeError && <p role="alert">{financeError}</p>}
        {riderProfile?.finance?.payoutBlockers?.length > 0 && <ul aria-label="Why cashout is unavailable">{riderProfile.finance.payoutBlockers.map(blocker => <li key={blocker.code}>{blocker.message}</li>)}</ul>}
        {riderProfile?.finance?.balances && <p className="delivery-payout-footer-label">On hold: ₹{riderProfile.finance.balances.onHold.toFixed(2)} · Payout requested: ₹{riderProfile.finance.balances.requested.toFixed(2)} · Paid: ₹{riderProfile.finance.balances.paid.toFixed(2)}</p>}
        {riderProfile?.finance?.legacyUnverified > 0 && <p className="delivery-payout-footer-label">₹{riderProfile.finance.legacyUnverified.toFixed(2)} in older earnings needs finance review before it can be withdrawn.</p>}
        {riderProfile?.finance?.payoutBlockers?.some(blocker => ['cod_outstanding', 'cod_disputed'].includes(blocker.code)) && <a className="delivery-payout-footer-label" href="#rider-cod-records">Open COD records and handover status</a>}
        {!payoutActionsEnabled && !hasPendingRequest && riderProfile?.finance && !riderProfile.finance.payoutBlockers && (
          <p className="delivery-payout-footer-label">
            {riderProfile.finance.payoutSchedule === 'weekly' ? 'Payouts are sent automatically once a week — no request needed.'
              : riderProfile.finance.reportedCodOutstanding > 0 ? `Hand over the ₹${riderProfile.finance.reportedCodOutstanding} COD cash you are holding before cashing out.`
              : riderProfile.finance.minimumPayout > 0 && payoutBalance < riderProfile.finance.minimumPayout ? `Minimum cashout is ₹${riderProfile.finance.minimumPayout}.` : 'Cashout is not available right now.'}
          </p>
        )}
        {hasPendingRequest && (
          <p className="delivery-payout-footer-label">
            A payout request is already awaiting processing — it will settle to your bank/UPI, tracked below.
          </p>
        )}
      </div>

      {/* Payout request history */}
      {payoutHistory.length > 0 && (
        <div className="delivery-card delivery-transaction-log-card">
          <h4 className="delivery-breakdown-title">PAYOUT REQUESTS</h4>
          <div className="delivery-transaction-list">
            {payoutHistory.map((p) => (
              <div key={p._id} className="delivery-txn-row">
                <div className="txn-left">
                  <span className="txn-icon">🏦</span>
                  <div className="txn-meta">
                    <span className="txn-title">
                      {p.status === 'completed' ? 'Paid out' : p.status === 'rejected' ? 'Rejected' : 'Pending'}
                    </span>
                    <span className="txn-time">{formatDateTime(p.createdAt)}</span>
                    {p.transactionRef && <span className="txn-time">Transfer: {p.transactionRef}</span>}
                    {p.rejectionReason && <span className="txn-time">{p.rejectionReason}</span>}
                  </div>
                </div>
                <div className="txn-right">
                  <span className="txn-amount">₹{p.amount}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Period Toggle Filter */}
      <div className="delivery-earnings-filter-pill-row">
        {['daily', 'weekly', 'lifetime'].map(p => (
          <button 
            key={p} 
            className={`delivery-filter-pill-btn ${period === p ? 'active' : ''}`} 
            onClick={() => setPeriod(p)}
          >
            {p.charAt(0).toUpperCase() + p.slice(1)}
          </button>
        ))}
      </div>

      {/* KPI stats section based on selected filter */}
      <div className="delivery-card delivery-earnings-breakdown-card">
        <h4 className="delivery-breakdown-title">
          {period === 'daily' && 'TODAY\'S EARNINGS SUMMARY'}
          {period === 'weekly' && 'WEEKLY CYCLE SUMMARY'}
          {period === 'lifetime' && 'ALL-TIME EARNINGS SUMMARY'}
        </h4>

        <div className="delivery-earnings-stats-grid">
          <div className="earnings-stat-item">
            <span className="earnings-stat-label">Total Pay</span>
            <span className="earnings-stat-val primary-color">{money(data.total)}</span>
          </div>
          <div className="earnings-stat-item">
            <span className="earnings-stat-label">Total Trips</span>
            <span className="earnings-stat-val">{count(data.trips)}</span>
          </div>
        </div>

        {/*
          Tips, called out on their own rather than left inside Total Pay.
          It is the one part of the figure that came from the customer's own
          judgement of the delivery, and the whole amount is the rider's.
        */}
        {data.available && (
          <div className="delivery-tips-summary-row">
            <div className="delivery-tips-summary-left">
              <span className="delivery-tips-icon">🎉</span>
              <div className="delivery-tips-meta">
                <span className="delivery-tips-title">Customer Tips</span>
                <span className="delivery-tips-sub">
                  {data.tips > 0
                    ? 'Paid to you in full — already included in Total Pay'
                    : 'No tips yet for this period'}
                </span>
              </div>
            </div>
            <span className="delivery-tips-amount">₹{data.tips || 0}</span>
          </div>
        )}

        {data.available && parcelPeriodTotal > 0 && (
          <div className="delivery-tips-summary-row">
            <div className="delivery-tips-summary-left">
              <span className="delivery-tips-icon">📦</span>
              <div className="delivery-tips-meta">
                <span className="delivery-tips-title">Parcel deliveries</span>
                <span className="delivery-tips-sub">Included in Total Pay · paid out after the delivery is reviewed</span>
              </div>
            </div>
            <span className="delivery-tips-amount">₹{Math.round(parcelPeriodTotal * 100) / 100}</span>
          </div>
        )}

        {!data.available && (
          <p className="delivery-payout-footer-label">
            {period === 'daily'
              ? 'Today’s trips could not be loaded yet. Reopen the app to try again — your all-time total is always kept.'
              : 'This week’s trips could not be loaded yet. Your all-time total is on the Lifetime tab.'}
          </p>
        )}
      </div>

      {/* Period Visualizations (Simple Bar Chart Lists for Weekly/Yearly) */}
      {period === 'weekly' && data.available && (
        <div className="delivery-card delivery-graph-card">
          <h4 className="delivery-breakdown-title">DAY-BY-DAY EARNINGS</h4>
          <div className="delivery-bar-graph-list">
            {data.days.map(d => (
              <div key={d.day} className="delivery-bar-graph-row">
                <span className="bar-label">{d.day}</span>
                <div className="bar-wrapper">
                  <div 
                    className="bar-fill" 
                    style={{ width: `${Math.min((d.amount / 1200) * 100, 100)}%` }}
                  />
                </div>
                <span className="bar-value">₹{d.amount}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Transaction List / Delivery Logs */}
      {period === 'daily' && data.breakdown.length > 0 && (
        <div className="delivery-card delivery-transaction-log-card">
          <h4 className="delivery-breakdown-title">TODAY'S TRIP LOG</h4>
          <div className="delivery-transaction-list">
            {data.breakdown.map(txn => (
              <div key={txn.id} className="delivery-txn-row">
                <div className="txn-left">
                  <span className="txn-icon">{txn.type === 'Parcel delivery' ? '📦' : '🏍️'}</span>
                  <div className="txn-meta">
                    <span className="txn-title">{txn.type}</span>
                    <span className="txn-time">{txn.time} • {txn.type === 'Parcel delivery' ? 'Parcel' : 'Order'} {txn.orderId}</span>
                  </div>
                </div>
                <div className="txn-right">
                  <span className="txn-amount">₹{txn.amount}</span>
                  {txn.tip > 0 && (
                    <span className="txn-tip-badge">Includes ₹{txn.tip} tip</span>
                  )}
                  {txn.isCod && (
                    <span className="txn-cod-badge">COD Collected: ₹{txn.codAmount}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* COD Settlement Section (Floating Cash check) */}
      <div className="delivery-card delivery-cod-settlement-bottom-card">
        <div className="cod-bottom-left">
          <span>COD cash reported outstanding</span>
          <strong>₹{debitWallet}</strong>
        </div>
        <button 
          className="delivery-secondary-action-btn"
          onClick={() => setShowDeposit(true)}
        >
          Deposit to Bulkimart
        </button>
      </div>

      {/* Deposit cash modal */}
      <DepositModal 
        isOpen={showDeposit} 
        onClose={() => setShowDeposit(false)} 
      />
    </div>
  );
};

export default EarningsPage;
