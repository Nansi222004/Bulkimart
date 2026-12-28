import React, { useCallback, useEffect, useState } from 'react';
import { apiUrl } from '../../../utils/api';

const FUNNEL_STEPS = {
  seller: [
    { key: 'signup_screen_view', label: 'Opened Sign-in / Register' },
    { key: 'register_tab_view', label: 'Opened Register Tab' },
    { key: 'otp_requested', label: 'Requested Register OTP' },
    { key: 'registered', label: 'Account Created' },
    { key: 'onboarding_screen_view', label: 'Opened Onboarding Form' },
    { key: 'submitted', label: 'Submitted Application' },
    { key: 'approved', label: 'Approved' },
    { key: 'rejected', label: 'Rejected' },
  ],
  rider: [
    { key: 'signup_screen_view', label: 'Opened Sign-in / Register' },
    { key: 'register_tab_view', label: 'Opened Register Tab' },
    { key: 'otp_requested', label: 'Requested Register OTP' },
    { key: 'registered', label: 'Account Created' },
    { key: 'onboarding_screen_view', label: 'Opened Onboarding Form' },
    { key: 'submitted', label: 'Submitted Application' },
    { key: 'approved', label: 'Approved' },
    { key: 'rejected', label: 'Rejected' },
  ],
  customer: [
    { key: 'signup_screen_view', label: 'Opened Auth Screen' },
    { key: 'register_tab_view', label: 'Opened Register Tab' },
    { key: 'otp_requested', label: 'Requested Register OTP' },
    { key: 'registered', label: 'Account Registered' },
    { key: 'add_to_cart', label: 'Added to Cart' },
    { key: 'checkout_started', label: 'Opened Checkout' },
    { key: 'order_placed', label: 'Order Placed' },
  ],
  legal: [
    { key: 'service_form_view', label: 'Opened Service Form' },
    { key: 'service_form_started', label: 'Started Filling Details' },
    { key: 'service_review_step', label: 'Clicked Continue (Review)' },
  ],
};

const cardStyle = {
  background: '#fff',
  border: '1px solid #e2e8f0',
  borderRadius: 12,
  padding: 18,
  boxShadow: '0 1px 2px rgba(15, 23, 42, 0.04)',
};

export const FunnelTrackingTab = () => {
  const [days, setDays] = useState(30);
  const [roleFilter, setRoleFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const token = localStorage.getItem('adminToken');
      const res = await fetch(apiUrl(`/api/admin/funnel-tracking?days=${days}`), {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body?.success) throw new Error(body?.message || 'Failed to load funnel tracking');
      setData(body.data);
    } catch (err) {
      setError(err.message || 'Could not load funnel tracking');
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => { load(); }, [load]);

  const renderSection = (title, appKey, pipelineBadges = []) => {
    const appEvents = data?.events?.[appKey] || {};
    const steps = FUNNEL_STEPS[appKey];
    const maxTotal = Math.max(1, ...steps.map((s) => appEvents[s.key]?.total || 0));

    return (
      <div key={appKey} style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#0f172a' }}>{title}</h3>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {pipelineBadges.map(([label, val]) => (
              <span key={label} style={{ fontSize: 12, fontWeight: 600, background: '#f1f5f9', color: '#334155', padding: '4px 10px', borderRadius: 999 }}>
                {label}: {val ?? 0}
              </span>
            ))}
          </div>
        </div>

        <div style={{ display: 'grid', gap: 10 }}>
          {steps.map((step) => {
            const stat = appEvents[step.key] || { total: 0, uniqueSessions: 0, web: 0, mobile: 0 };
            const pct = Math.round((stat.total / maxTotal) * 100);
            return (
              <div key={step.key} style={{ display: 'grid', gridTemplateColumns: 'minmax(170px, 1.3fr) 2fr auto', alignItems: 'center', gap: 12 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: '#1e293b' }}>{step.label}</div>
                <div style={{ height: 10, background: '#f1f5f9', borderRadius: 999, overflow: 'hidden' }}>
                  <div style={{ width: `${pct}%`, height: '100%', background: '#2563eb', borderRadius: 999 }} />
                </div>
                <div style={{ fontSize: 12, color: '#475569', textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <strong>{stat.total}</strong>
                  {stat.uniqueSessions > 0 ? ` (${stat.uniqueSessions} sessions)` : ''}
                  {(stat.web > 0 || stat.mobile > 0) ? ` · Web ${stat.web} / App ${stat.mobile}` : ''}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const sellerPipe = data?.pipeline?.seller || {};
  const riderPipe = data?.pipeline?.rider || {};
  const customerPipe = data?.pipeline?.customer || {};
  const servicesPipe = data?.pipeline?.services || {};
  const leads = (data?.leads || []).filter((l) => roleFilter === 'all' || l.role === roleFilter);

  return (
    <div style={{ padding: 20, display: 'grid', gap: 18 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800, color: '#0f172a' }}>Signup &amp; Onboarding Funnel Tracking</h2>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>
            Tracks screen opens, OTP requests, registrations, onboarding submissions, and customer checkout steps across Web &amp; Mobile Apps.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
          <button type="button" onClick={load} disabled={loading} style={{ padding: '7px 14px', borderRadius: 8, border: 'none', background: '#0f172a', color: '#fff', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && <div style={{ padding: 12, borderRadius: 8, background: '#fef2f2', color: '#b91c1c', fontSize: 13 }}>{error}</div>}

      {data && (
        <>
          {renderSection('Seller Signup & Onboarding', 'seller', [
            ['Incomplete', sellerPipe.incomplete],
            ['Pending Review', sellerPipe.pending],
            ['Approved', sellerPipe.approved],
            ['Rejected', sellerPipe.rejected],
          ])}
          {renderSection('Rider Signup & Onboarding', 'rider', [
            ['Incomplete', riderPipe.incomplete],
            ['Pending Review', riderPipe.pending],
            ['Approved', riderPipe.approved],
            ['Rejected', riderPipe.rejected],
          ])}
          {renderSection('Customer Signup & Shopping Funnel', 'customer', [
            ['Total Registered Customers', customerPipe.totalRegistered],
          ])}

          {renderSection('Legal & Business Services Form Steps', 'legal', [
            ['Submitted / Pending / Completed', Object.values(servicesPipe.legal || {}).reduce((s, n) => s + n, 0)],
          ])}

          <div style={cardStyle}>
            <h3 style={{ margin: '0 0 14px', fontSize: 16, fontWeight: 700, color: '#0f172a' }}>Services Funnel (GST Assistance, Legal Services &amp; FBB)</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
              {[
                ['GST Assistance', servicesPipe.gst || {}],
                ['Legal & Business Services', servicesPipe.legal || {}],
                ['FBB Applications', servicesPipe.fbbApplications || {}],
                ['FBB Subscriptions', servicesPipe.fbbSubscriptions || {}],
              ].map(([title, map]) => {
                const entries = Object.entries(map);
                return (
                  <div key={title} style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, background: '#f8fafc' }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', marginBottom: 8 }}>{title}</div>
                    {entries.length === 0 ? (
                      <div style={{ fontSize: 12, color: '#64748b' }}>No records yet</div>
                    ) : (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {entries.map(([k, v]) => (
                          <span key={k} style={{ fontSize: 11.5, fontWeight: 600, background: '#fff', border: '1px solid #e2e8f0', color: '#334155', padding: '3px 8px', borderRadius: 999 }}>
                            {k.replace(/_/g, ' ')}: {v}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div style={cardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#0f172a' }}>Incomplete / Drop-off Leads ({leads.length})</h3>
                <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748b' }}>
                  Sellers &amp; Riders who haven&apos;t completed onboarding, and Customers registered in the selected period with no order yet.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                {['all', 'seller', 'rider', 'customer', 'gst', 'legal', 'fbb'].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRoleFilter(r)}
                    style={{
                      padding: '5px 12px',
                      borderRadius: 999,
                      border: '1px solid #cbd5e1',
                      background: roleFilter === r ? '#0f172a' : '#fff',
                      color: roleFilter === r ? '#fff' : '#334155',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      textTransform: 'capitalize',
                    }}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>

            {leads.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: '#64748b' }}>No incomplete or drop-off leads found for this filter.</p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid #e2e8f0', textAlign: 'left', color: '#475569' }}>
                      <th style={{ padding: '8px 10px' }}>Role</th>
                      <th style={{ padding: '8px 10px' }}>Name</th>
                      <th style={{ padding: '8px 10px' }}>Phone</th>
                      <th style={{ padding: '8px 10px' }}>Stopped At</th>
                      <th style={{ padding: '8px 10px' }}>Last Activity</th>
                    </tr>
                  </thead>
                  <tbody>
                    {leads.map((lead) => (
                      <tr key={`${lead.role}-${lead.id}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '9px 10px', textTransform: 'capitalize', fontWeight: 600 }}>{lead.role}</td>
                        <td style={{ padding: '9px 10px', color: '#0f172a' }}>{lead.name}</td>
                        <td style={{ padding: '9px 10px', fontWeight: 600, color: '#2563eb' }}>{lead.phone}</td>
                        <td style={{ padding: '9px 10px' }}>{lead.stage}</td>
                        <td style={{ padding: '9px 10px', color: '#64748b' }}>
                          {lead.updatedAt ? new Date(lead.updatedAt).toLocaleString('en-IN') : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default FunnelTrackingTab;
