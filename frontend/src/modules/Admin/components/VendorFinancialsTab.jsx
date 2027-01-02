import React, { useState, useEffect, useCallback, useRef } from 'react';
import useUrlState from '../../../utils/useUrlState';
import { apiUrl } from '../../../utils/api';
import { reportAuditWarning } from '../../../utils/adminApi';
import SellerLedgerAdminTab from './SellerLedgerAdminTab';
import { formatDateTime } from '../../../utils/dateFormat';

const prettyStatus = (s) => (s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const fmtDate = (d) => (d ? formatDateTime(d) : '—');
const money = n => typeof n === 'number' && Number.isFinite(n) ? `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2 })}` : '—';

export const VendorFinancialsTab = ({ defaultSubTab = 'sales' }) => {
  const [subTab, setSubTab] = useUrlState('view', defaultSubTab);
  const lastDefaultSubTab = useRef(defaultSubTab); // 'sales' | 'earnings' | 'payouts'
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState([]);
  const [summary, setSummary] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, limit: 15, totalPages: 1, total: 0 });

  const getAuthHeader = () => ({
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + (localStorage.getItem('adminToken') || ''),
  });

  const fetchData = useCallback(async (page = 1, currentSubTab = subTab, currentStatus = statusFilter, currentSearch = search) => {
    if (currentSubTab === 'payouts') return;
    setLoading(true);
    setError('');
    try {
      let endpoint = currentSubTab === 'sales' ? '/api/admin/vendor-sales' : '/api/admin/vendor-earnings';

      let query = `${endpoint}?page=${page}&limit=15`;
      if (currentStatus && currentStatus !== 'all') query += `&status=${encodeURIComponent(currentStatus)}`;
      if (currentSearch && currentSearch.trim()) query += `&search=${encodeURIComponent(currentSearch.trim())}`;

      const res = await fetch(apiUrl(query), { headers: getAuthHeader() });
      const body = await res.json().catch(() => ({}));
      reportAuditWarning(body, res);

      if (res.ok && body.success) {
        const items = Array.isArray(body.data) ? body.data : (body.data?.rows || body.rows || []);
        const summaryObj = body.summary || body.meta?.summary || body.data?.summary || null;
        setData(items);
        setSummary(summaryObj);
        const meta = body.meta || body.pagination || {};
        setPagination({
          page: meta.page || page,
          limit: meta.limit || 15,
          totalPages: meta.pages || meta.totalPages || 1,
          total: meta.total || items.length,
        });
      } else {
        setError(body.message || 'Failed to fetch financial records');
      }
    } catch (err) {
      console.error('Error fetching vendor financials:', err);
      setError(err.message || 'Network error fetching data');
    } finally {
      setLoading(false);
    }
  }, [subTab, statusFilter, search]);

  useEffect(() => {
    // Only a different sidebar entry changes it; on first load the view in the URL wins.
    if (lastDefaultSubTab.current === defaultSubTab) return;
    lastDefaultSubTab.current = defaultSubTab;
    setSubTab(defaultSubTab);
    setStatusFilter('all');
  }, [defaultSubTab]);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchData(1, subTab, statusFilter, search);
    }, search ? 300 : 0);
    return () => clearTimeout(timer);
  }, [subTab, statusFilter, search, fetchData]);

  const sortedItems = data;
  if (subTab === 'payouts') {
    return (
      <div style={{ padding: '24px' }}>
        <SellerLedgerAdminTab view="payouts" />
      </div>
    );
  }

  return (
    <div style={{ padding: 'clamp(12px, 3vw, 24px)', display: 'flex', flexDirection: 'column', gap: '20px', fontFamily: 'Inter, system-ui, sans-serif' }}>
      
      {/* Header Banner */}
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12,
        background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
        padding: 'clamp(16px, 3vw, 24px)', borderRadius: '16px', color: '#ffffff', boxShadow: '0 4px 14px rgba(0,0,0,0.12)'
      }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '24px', fontWeight: 700, letterSpacing: '-0.5px' }}>
            {subTab === 'sales' ? 'Vendor Sales Ledger' : 'Vendor Earnings & Admin Commission'}
          </h2>
          <p style={{ margin: '6px 0 0 0', opacity: 0.8, fontSize: '14px' }}>
            {subTab === 'sales'
              ? 'Commission and GST come from each order’s checkout snapshot; seller earning is the posted ledger when available, otherwise the expected net.'
              : 'Comprehensive net payable ledger, commission breakdown, and bank account details for sellers.'}
          </p>
        </div>
      </div>

      {/* KPI Summary Cards */}
      {summary && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px' }}>
          {subTab === 'sales' && (
            <>
              <div style={{ background: '#ffffff', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                <span style={{ fontSize: '13px', color: '#64748b', fontWeight: 500 }}>Total Gross Sales</span>
                <div style={{ fontSize: '24px', fontWeight: 700, color: '#0f172a', marginTop: '6px' }}>{money(summary.totalGrossSales)}</div>
              </div>
              <div style={{ background: '#ffffff', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                <span style={{ fontSize: '13px', color: '#64748b', fontWeight: 500 }}>Admin Commission Revenue</span>
                <div style={{ fontSize: '24px', fontWeight: 700, color: '#16a34a', marginTop: '6px' }}>{money(summary.totalCommission)}</div>
              </div>
              <div style={{ background: '#ffffff', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                <span style={{ fontSize: '13px', color: '#64748b', fontWeight: 500 }}>Total Orders</span>
                <div style={{ fontSize: '24px', fontWeight: 700, color: '#2563eb', marginTop: '6px' }}>{summary.totalOrders || 0}</div>
              </div>
              <div style={{ background: '#ffffff', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                <span style={{ fontSize: '13px', color: '#64748b', fontWeight: 500 }}>Delivered Orders</span>
                <div style={{ fontSize: '24px', fontWeight: 700, color: '#059669', marginTop: '6px' }}>{summary.deliveredOrders || 0}</div>
              </div>
            </>
          )}

          {subTab === 'earnings' && (
            <>
              <div style={{ background: '#ffffff', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                <span style={{ fontSize: '13px', color: '#64748b', fontWeight: 500 }}>Gross Sales Volume</span>
                <div style={{ fontSize: '24px', fontWeight: 700, color: '#0f172a', marginTop: '6px' }}>{money(summary.grossSalesVolume)}</div>
              </div>
              <div style={{ background: '#ffffff', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                <span style={{ fontSize: '13px', color: '#64748b', fontWeight: 500 }}>Platform Commission Retained</span>
                <div style={{ fontSize: '24px', fontWeight: 700, color: '#16a34a', marginTop: '6px' }}>{money(summary.platformCommission)}</div>
              </div>
              <div style={{ background: '#ffffff', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                <span style={{ fontSize: '13px', color: '#64748b', fontWeight: 500 }}>Net Payable to Sellers</span>
                <div style={{ fontSize: '24px', fontWeight: 700, color: '#2563eb', marginTop: '6px' }}>{money(summary.totalVendorPayable)}</div>
              </div>
              <div style={{ background: '#ffffff', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                <span style={{ fontSize: '13px', color: '#64748b', fontWeight: 500 }}>Unsettled Balance</span>
                <div style={{ fontSize: '24px', fontWeight: 700, color: '#d97706', marginTop: '6px' }}>{money(summary.totalUnsettledBalance)}</div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Toolbar: Filter & Search */}
      <div style={{
        display: 'flex', flexWrap: 'wrap', gap: '12px', justifyContent: 'space-between', alignItems: 'center',
        background: '#ffffff', padding: '16px 20px', borderRadius: '12px', border: '1px solid #e2e8f0'
      }}>
        <div style={{ display: 'flex', gap: '12px', flex: '1 1 220px', flexWrap: 'wrap', minWidth: 0 }}>
          <input
            type="text"
            placeholder="Search seller, order ID, store name..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{
              flex: 1, padding: '10px 14px', borderRadius: '8px', border: '1px solid #cbd5e1',
              fontSize: '14px', outline: 'none'
            }}
          />

          {subTab === 'sales' && (
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              style={{
                padding: '10px 14px', borderRadius: '8px', border: '1px solid #cbd5e1',
                fontSize: '14px', outline: 'none', background: '#ffffff'
              }}
            >
              <option value="all">All Order Statuses</option>
              <option value="delivered">Delivered</option>
              <option value="placed">Placed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          )}
        </div>

        <div style={{ fontSize: '13px', color: '#64748b', fontWeight: 500 }}>
          Showing {sortedItems.length} of {pagination.total} records
        </div>
      </div>

      {error && (
        <div style={{ padding: '14px', borderRadius: '8px', background: '#fef2f2', color: '#991b1b', border: '1px solid #fecaca', fontSize: '14px' }}>
          {error}
        </div>
      )}

      {/* Main Table / Data View */}
      <div style={{ background: '#ffffff', borderRadius: '12px', border: '1px solid #e2e8f0', overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
        {loading ? (
          <div style={{ padding: '40px', textTransform: 'uppercase', letterSpacing: '1px', textAlign: 'center', color: '#64748b', fontSize: '14px', fontWeight: 600 }}>
            Loading financial records...
          </div>
        ) : sortedItems.length === 0 ? (
          <div style={{ padding: '40px', textAlign: 'center', color: '#64748b', fontSize: '14px' }}>
            No financial records found matching your filters.
          </div>
        ) : (
          <>
            {/* SUB-TAB 1: SALES LEDGER TABLE */}
            {subTab === 'sales' && (
              <div tabIndex={0} role="region" aria-label="Scrollable data table" style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', fontWeight: 600 }}>
                      <th style={{ padding: '14px 16px' }}>Order Details</th>
                      <th style={{ padding: '14px 16px' }}>Store / Seller</th>
                      <th style={{ padding: '14px 16px' }}>Payment Method</th>
                      <th style={{ padding: '14px 16px' }}>Gross Subtotal</th>
                      <th style={{ padding: '14px 16px' }}>Commission (%)</th>
                      <th style={{ padding: '14px 16px' }}>Admin Fee</th>
                      <th style={{ padding: '14px 16px' }}>Net Seller Share</th>
                      <th style={{ padding: '14px 16px' }}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedItems.map((item, idx) => {
                      return (
                        <tr key={item._id || item.id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '14px 16px' }}>
                            <div style={{ fontWeight: 600, color: '#0f172a' }}>{item.orderId || 'Seller aggregate'}</div>
                            <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>{fmtDate(item.createdAt)}</div>
                          </td>
                          <td style={{ padding: '14px 16px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span style={{ fontWeight: 600, color: '#1e293b' }}>{item.storeName || item.sellerName || '—'}</span>
                            </div>
                            <div style={{ fontSize: '11px', color: '#64748b' }}>{item.sellerPhone || ''}</div>
                          </td>
                          <td style={{ padding: '14px 16px' }}>
                            <span style={{ textTransform: 'uppercase', padding: '3px 8px', borderRadius: '4px', background: '#f1f5f9', fontSize: '11px', fontWeight: 600, color: '#334155' }}>
                              {item.paymentMethod || 'Online'}
                            </span>
                          </td>
                          <td style={{ padding: '14px 16px', fontWeight: 600, color: '#0f172a' }}>
                            {money(item.totalAmount ?? item.subTotal)}
                          </td>
                          <td style={{ padding: '14px 16px', color: '#475569' }}>
                            {item.adminCommissionPercent != null ? `${item.adminCommissionPercent}%` : '—'}
                          </td>
                          <td style={{ padding: '14px 16px', fontWeight: 600, color: '#16a34a' }}>
                            {item.commissionStatus === 'not_configured' ? <span style={{ color: '#b45309', fontWeight: 500, fontSize: '12px' }}>Not configured at checkout</span> : money(item.adminCommissionAmount)}
                          </td>
                          <td style={{ padding: '14px 16px', fontWeight: 700, color: '#2563eb' }}>
                            {money(item.vendorEarnings)}
                            {item.earningBasis === 'snapshot' && <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 400 }}>Expected (not yet posted)</div>}
                          </td>
                          <td style={{ padding: '14px 16px' }}>
                            <span style={{
                              padding: '4px 10px', borderRadius: '12px', fontSize: '11px', fontWeight: 600,
                              background: item.status === 'delivered' ? '#dcfce7' : '#f1f5f9',
                              color: item.status === 'delivered' ? '#15803d' : '#475569'
                            }}>
                              {prettyStatus(item.status)}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* SUB-TAB 2: VENDOR EARNINGS LEDGER */}
            {subTab === 'earnings' && (
              <div tabIndex={0} role="region" aria-label="Scrollable data table" style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', fontWeight: 600 }}>
                      <th style={{ padding: '14px 16px' }}>Seller / Store</th>
                      <th style={{ padding: '14px 16px' }}>Bank Account Info</th>
                      <th style={{ padding: '14px 16px' }}>Total Orders</th>
                      <th style={{ padding: '14px 16px' }}>Gross Revenue</th>
                      <th style={{ padding: '14px 16px' }}>Commission Deducted</th>
                      <th style={{ padding: '14px 16px' }}>Total Disbursed</th>
                      <th style={{ padding: '14px 16px' }}>Unsettled Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedItems.map((item, idx) => {
                      return (
                        <tr key={item.sellerId || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '14px 16px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span style={{ fontWeight: 700, color: '#0f172a', fontSize: '14px' }}>{item.storeName || item.businessName || item.ownerName}</span>
                            </div>
                            <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>{item.ownerName} • {item.phone}</div>
                          </td>
                          <td style={{ padding: '14px 16px' }}>
                            {item.bankAccount ? (
                              <div style={{ fontSize: '12px', color: '#334155' }}>
                                <div style={{ fontWeight: 600 }}>{item.bankAccount.bankName || 'Bank'}</div>
                                <div style={{ color: '#64748b' }}>A/C: {item.bankAccount.accountNumber || '—'}</div>
                                <div style={{ color: '#94a3b8', fontSize: '11px' }}>IFSC: {item.bankAccount.ifsc || '—'}</div>
                              </div>
                            ) : (
                              <span style={{ color: '#94a3b8', fontSize: '12px' }}>Not Provided</span>
                            )}
                          </td>
                          <td style={{ padding: '14px 16px', fontWeight: 600, color: '#475569' }}>
                            {item.deliveredOrders || 0}
                          </td>
                          <td style={{ padding: '14px 16px', fontWeight: 600, color: '#0f172a' }}>
                            {money(item.grossSales)}
                          </td>
                          <td style={{ padding: '14px 16px', fontWeight: 600, color: '#16a34a' }}>
                            {money(item.totalCommission)}
                          </td>
                          <td style={{ padding: '14px 16px', fontWeight: 600, color: '#2563eb' }}>
                            {money(item.totalSettled)}
                          </td>
                          <td style={{ padding: '14px 16px' }}>
                            <span style={{
                              fontWeight: 700, fontSize: '14px',
                              color: Number(item.unsettledBalance || 0) > 0 ? '#d97706' : '#64748b'
                            }}>
                              {money(item.unsettledBalance)}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pagination Controls */}
            <div style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              padding: '14px 20px', background: '#f8fafc', borderTop: '1px solid #e2e8f0', fontSize: '13px', color: '#64748b'
            }}>
              <div>Page {pagination.page} of {pagination.totalPages}</div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  disabled={pagination.page <= 1}
                  onClick={() => fetchData(pagination.page - 1)}
                  style={{
                    padding: '6px 14px', borderRadius: '6px', border: '1px solid #cbd5e1',
                    background: pagination.page <= 1 ? '#f1f5f9' : '#ffffff',
                    cursor: pagination.page <= 1 ? 'not-allowed' : 'pointer', fontWeight: 600
                  }}
                >
                  Previous
                </button>
                <button
                  disabled={pagination.page >= pagination.totalPages}
                  onClick={() => fetchData(pagination.page + 1)}
                  style={{
                    padding: '6px 14px', borderRadius: '6px', border: '1px solid #cbd5e1',
                    background: pagination.page >= pagination.totalPages ? '#f1f5f9' : '#ffffff',
                    cursor: pagination.page >= pagination.totalPages ? 'not-allowed' : 'pointer', fontWeight: 600
                  }}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
