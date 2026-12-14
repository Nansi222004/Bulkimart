import { dashboardMoney, dashboardStatusLabels, dashboardChannelLabels } from '../utils/dashboardRead';
import React, { useEffect } from 'react';
import { useAdmin } from '../context/AdminContext';
import { useAdminAccess } from '../context/AdminAccessContext';
import { canDo } from '../utils/adminAccess';
import { FinancialOverviewChart, OrderAnalyticsCharts } from '../components/DashboardCharts';
import './RecentOrders.css';

export const SuperAdminDashboard = () => {
  const { setActiveTab, setProductFilters, dashboardOverviewLoading, dashboardOverviewError, dashboardFinance, dashboardFinanceError, dashboardOverview, fetchDashboardOverview } = useAdmin();
  const access = useAdminAccess();
  const canFinance = canDo(access, 'finance.view');
  const canOrders = canDo(access, 'orders.view');
  const canCustomers = canDo(access, 'customers.view');
  const canSellers = canDo(access, 'sellers.view');
  const canProducts = canDo(access, 'products.view') || canDo(access, 'inventory_fbb.view');
  const canCatalog = canDo(access, 'catalog.view');

  useEffect(() => {
    fetchDashboardOverview();
  }, [fetchDashboardOverview]);

  // One definition: approved sellers from the same operational overview.
  const totalSellersCount = dashboardOverview?.totalSellers;
  const ov = dashboardOverview;

  const recentOrders = (ov?.recentOrders || []).map((o) => ({
    id: o.id || o._id || '—',
    orderNo: o.orderNo || o.id || o._id || 'Order number unavailable',
    customer: o.buyerName || 'Customer',
    type: dashboardChannelLabels[o.type] || o.type || 'Order',
    amount: o.amount,
    statusKey: (o.status || 'pending').toLowerCase(),
    status: dashboardStatusLabels[(o.status || '').toLowerCase()] || (o.status || 'Pending').replaceAll('_', ' '),
    createdAt: o.createdAt && Number.isFinite(Date.parse(o.createdAt)) ? o.createdAt : null,
  }));
  const lowStockAlerts = (ov?.lowStockAlerts || []).map((p) => ({
    name: p.name || 'Product',
    category: p.sellerName || '—',
    hub: '',
    stock: p.stock ?? 0,
  }));
  const sellerRegistrations = (ov?.recentSellers || []).map((s, idx) => ({
    id: s.id || s._id || `seller-${idx}`,
    name: s.businessName || s.name || 'Unnamed Seller',
    type: 'Seller',
    status: s.status || 'Pending',
    date: s.createdAt ? new Date(s.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—',
  }));
  const ecomCategories = ov?.ecommerceCategories || [];
  const qcomCategories = ov?.quickCommerceCategories || [];

  if (dashboardOverviewLoading || (!ov && !dashboardOverviewError)) return <section role="status">Loading verified Dashboard data…</section>;
  if (dashboardOverviewError || !ov) return <section role="alert"><p>{dashboardOverviewError || 'Dashboard unavailable.'}</p><button onClick={fetchDashboardOverview}>Retry Dashboard</button></section>;
  const metricCards = [['Total Order Value','orderValue'],['Money Collected','collections'],['Bulkimart Revenue','platformRevenue']];
  return (
    <div className="sa-canvas">

      <div className="sa-overview-toolbar">
        <div>
          <h2 className="sa-section-title">Platform at a glance</h2>
          <p className="sa-overview-meta">All-time overview · INR
            {dashboardFinance && <> · Updated {new Date(dashboardFinance.asOf).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST</>}
          </p>
        </div>
        <button className="sa-refresh-button" onClick={fetchDashboardOverview}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 7v5h-5"/><path d="M4 17v-5h5"/><path d="M6.1 7a7 7 0 0 1 11.6-2L20 8M4 16l2.3 3A7 7 0 0 0 17.9 17"/></svg>
          Refresh Dashboard
        </button>
      </div>
      {canFinance && dashboardFinanceError && <div className="sa-finance-notice" role="alert">{dashboardFinanceError} <button className="sa-refresh-button" onClick={fetchDashboardOverview}>Retry financial metrics</button></div>}
      {canFinance && (
      <section className="sa-overview-section" aria-labelledby="sa-financial-heading">
      <div className="sa-section-heading"><h3 id="sa-financial-heading">Financial overview</h3><p>Collections are not bank settlement.</p></div>
      <div className="sa-kpi-grid sa-financial-grid">

        {metricCards.map(([title,key]) => {
          const metric=dashboardFinance?.[key];
          const hasVerifiedAmount = metric && ['complete','incomplete'].includes(metric.status);
          return <div className="sa-kpi-card sa-financial-card" key={key}>
            <span className="sa-kpi-title">{title}</span>
            <span className={`sa-kpi-value${hasVerifiedAmount ? '' : ' sa-value-unavailable'}`}>{hasVerifiedAmount ? dashboardMoney((metric.status==='complete' ? metric.amountPaise : metric.verifiedSubtotalPaise)/100) : 'Unavailable'}</span>
            {metric?.status==='incomplete' && <span className="sa-kpi-description" role="status">Verified subtotal · reconciliation pending</span>}
            <span className="sa-kpi-description">{key==='orderValue' ? 'Completed order value' : key==='collections' ? 'Verified external order collections' : 'Posted commissions and earned fees'}</span>
            <details className="sa-metric-details">
              <summary>{metric?.incompleteRecords>0 ? `${metric.incompleteRecords} records need reconciliation` : metric?.status==='complete' ? 'About this figure' : 'Why unavailable?'}</summary>
              <div className="sa-metric-explanation">
                <p>{metric?.basis || (key==='orderValue' ? 'Gross completed orders, before subsequent refunds' : key==='collections' ? 'Net verified external order collections; wallets excluded' : 'Posted merchandise commission and earned fees')}</p>
                {metric && metric.status!=='complete' && <p>Verified records subtotal: {dashboardMoney(metric.verifiedSubtotalPaise/100)}. The final total requires reconciliation.</p>}
                {metric?.breakdown && <p>Order commission: {dashboardMoney(metric.breakdown.orderCommissionPaise/100)}; parcel income: {dashboardMoney(metric.breakdown.parcelRevenuePaise/100)}; advertising income: {dashboardMoney(metric.breakdown.advertisingRevenuePaise/100)}.</p>}
                {metric?.issues?.length>0 && <ul>{metric.issues.map(issue => <li key={issue.code}>{issue.count} × {issue.message} {issue.resolution}</li>)}</ul>}
                {metric?.incompleteRecords>0 && <button type="button" className="sa-refresh-button" onClick={() => setActiveTab('finance-center')}>Open Finance Center</button>}
                {metric?.excludedRecords>0 && <p>{metric.excludedRecords} unverified or out-of-scope records excluded.</p>}
                {metric?.blocker && <p>{metric.blocker}</p>}
              </div>
            </details>
          </div>;
        })}
      </div>
      </section>
      )}
      {(canOrders || canCustomers || canSellers) && (
      <section className="sa-overview-section" aria-labelledby="sa-activity-heading">
      <div className="sa-section-heading"><h3 id="sa-activity-heading">Platform activity</h3><p>Orders, customers and sellers</p></div>
      <div className="sa-kpi-grid sa-activity-grid">
        {canOrders && (
        <button type="button" className="sa-kpi-card sa-kpi-link" onClick={() => setActiveTab(canCustomers ? 'user-orders' : 'ecom-orders')}>
          <span className="sa-kpi-title">Total Orders</span>
          <span className="sa-kpi-value">{ov?.totalOrders || 0}</span>
          <span className="sa-kpi-trend" style={{ color: 'var(--sa-text-muted)' }}>View all orders →</span>
        </button>
        )}

        {canOrders && (
        <button type="button" className="sa-kpi-card sa-kpi-link" onClick={() => setActiveTab('ecom-orders')}>
          <span className="sa-kpi-title">E-Commerce</span>
          <span className="sa-kpi-value" style={{ color: 'var(--sa-ecom)' }}>{ov?.ecommerceOrders || 0}</span>
          <span className="sa-kpi-trend" style={{ color: 'var(--sa-text-muted)' }}>Orders →</span>
        </button>
        )}

        {canOrders && (
        <button type="button" className="sa-kpi-card sa-kpi-link" onClick={() => setActiveTab('qcom-orders')}>
          <span className="sa-kpi-title">Quick Commerce</span>
          <span className="sa-kpi-value" style={{ color: 'var(--sa-success)' }}>{ov?.groceryOrders || 0}</span>
          <span className="sa-kpi-trend" style={{ color: 'var(--sa-text-muted)' }}>Orders →</span>
        </button>
        )}

        {canCustomers && (
        <button type="button" className="sa-kpi-card sa-kpi-link" onClick={() => setActiveTab('users')}>
          <span className="sa-kpi-title">Total Users</span>
          <span className="sa-kpi-value">{ov?.totalUsers || 0}</span>
          <span className="sa-kpi-trend" style={{ color: 'var(--sa-text-muted)' }}>View customers →</span>
        </button>
        )}

        {canSellers && (
        <button type="button" className="sa-kpi-card sa-kpi-link" onClick={() => setActiveTab('sellers')}>
          <span className="sa-kpi-title">Total Sellers</span>
          <span className="sa-kpi-value">{totalSellersCount}</span>
          <span className="sa-kpi-trend" style={{ color: 'var(--sa-text-muted)' }}>Approved · {ov.pendingSellers} pending →</span>
        </button>
        )}

      </div>
      </section>
      )}

      {/* All-time comparisons/distributions; no invented temporal series. */}
      {(canFinance || canOrders) && (
      <div className="sa-charts-row">
        {canFinance && <FinancialOverviewChart finance={dashboardFinance} error={dashboardFinanceError} loading={dashboardOverviewLoading} onRetry={fetchDashboardOverview} />}
        {canOrders && <OrderAnalyticsCharts />}
      </div>
      )}

      {/* Double columns activity grids */}
      {(canOrders || canProducts || canSellers) && (
      <div className="sa-double-row sa-activity-widgets">

        {/* Column 1: Recent Orders List */}
        {canOrders && (
        <section className="sa-widget-card sa-recent-orders-card" aria-labelledby="sa-recent-orders-heading">
          <div className="sa-card-header">
            <h3 id="sa-recent-orders-heading" className="sa-card-title">Recent Orders</h3>
            <button type="button" className="sa-collapse-btn" onClick={() => setActiveTab(canCustomers ? 'user-orders' : 'ecom-orders')}>View All Orders</button>
          </div>
          {recentOrders.length === 0 ? <p className="sa-recent-orders-empty">No recent orders.</p> : (
            <ul className="sa-recent-orders-list" tabIndex={0} aria-label="Recent orders">
              {recentOrders.map((order, idx) => (
              <li key={order.id || idx} className="sa-recent-order">
                <div className="sa-recent-order-main">
                  <span className="sa-recent-order-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m12 3 9 5v8l-9 5-9-5V8l9-5Z"/><path d="m3 8 9 5 9-5M12 13v8M7.5 5.5l9 5"/></svg></span>
                  <div className="sa-recent-order-info">
                    <span className="sa-recent-order-number">{order.orderNo}</span>
                    <div className="sa-recent-order-meta"><span>{order.type}</span>{order.createdAt && <time dateTime={order.createdAt}>{new Date(order.createdAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })} IST</time>}</div>
                    {order.customer !== 'Customer' && <span className="sa-recent-order-customer">{order.customer}</span>}
                  </div>
                </div>
                <span className="sa-recent-order-amount" aria-label={`Order amount: ${dashboardMoney(order.amount)}`}>{dashboardMoney(order.amount)}</span>
                <span className={`sa-status-pill sa-recent-order-status ${order.statusKey.replace(/[\s_]+/g, '-')}`}>{order.status}</span>
              </li>
              ))}
            </ul>
          )}
        </section>
        )}

        {/* Column 2: Low Stock Warning alerts */}
        {canProducts && (
        <div className="sa-widget-card">
          <div className="sa-card-header">
            <h3 className="sa-card-title">Low Stock Alert</h3>
            <span style={{ fontSize: 13, color: 'var(--sa-warning)' }}>⚠</span>
          </div>
          <div className="sa-widget-list">
            {lowStockAlerts.length === 0 ? (
              <div style={{ padding: '20px 0', textAlign: 'center', color: 'var(--sa-text-muted)', fontSize: 12 }}>No low-stock alerts.</div>
            ) : lowStockAlerts.map(item => (
              <button type="button" key={`${item.name}-${item.category}`} className="sa-widget-row" style={{ cursor: 'pointer', width: '100%', textAlign: 'left', border: 0, background: 'transparent' }} onClick={() => {
                if (canDo(access, 'products.view')) {
                  setProductFilters({ status: 'all', type: '', search: item.name });
                  setActiveTab('products');
                } else {
                  setActiveTab('fbb');
                }
              }} aria-label={`Open products filtered by ${item.name}`}>
                <div className="sa-widget-left">
                  <div className="sa-widget-avatar" style={{ backgroundColor: 'rgba(249, 115, 22, 0.1)', color: 'var(--sa-warning)' }}>STOCK</div>
                  <div className="sa-widget-info">
                    <span className="sa-widget-name">{item.name}</span>
                    <span className="sa-widget-sub">{item.category}</span>
                  </div>
                </div>
                <div className="sa-widget-right">
                  <span className="sa-widget-value" style={{ color: 'var(--sa-error)' }}>{item.stock} left</span>
                </div>
              </button>
            ))}
          </div>
        </div>
        )}

        {/* Column 3: Recent Seller Registrations list */}
        {canSellers && (
        <div className="sa-widget-card">
          <div className="sa-card-header">
            <h3 className="sa-card-title">Sellers Registered</h3>
            {/* Bug #190: changed button label from "Approve" to "View All Sellers" */}
          <button className="sa-collapse-btn" onClick={() => setActiveTab('sellers')}>View All Sellers</button>
          </div>
          <div className="sa-widget-list">
            {sellerRegistrations.length === 0 ? (
              <div style={{ padding: '20px 0', textAlign: 'center', color: 'var(--sa-text-muted)', fontSize: 12 }}>No recent registrations.</div>
            ) : sellerRegistrations.map((sel, idx) => (
              <div key={sel.id || sel.name || idx} className="sa-widget-row">
                <div className="sa-widget-left">
                  <div className="sa-widget-avatar" style={{ backgroundColor: 'rgba(14, 165, 233, 0.1)', color: 'var(--sa-primary)' }}>SEL</div>
                  <div className="sa-widget-info">
                    <span className="sa-widget-name" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>{sel.name}</span>
                    </span>
                    <span className="sa-widget-sub">{sel.type} • {sel.date}</span>
                  </div>
                </div>
                <div className="sa-widget-right">
                  <span className={`sa-status-pill ${(sel.status || 'pending').toString().toLowerCase().replace(/\s+/g, '-')}`}>{sel.status}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
        )}

      </div>
      )}

      {/* Top Categories comparison & Subscription Plans metrics — no
          category-wise sales or subscription-plan endpoint exists yet. */}
      {(canCatalog || canOrders) && (
      <div className="sa-categories-row">

        <div className="sa-widget-card" style={{ maxHeight: 'none' }}>
          <div className="sa-card-header">
            <h3 className="sa-card-title">E-Commerce Categories</h3>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {ecomCategories.length === 0 ? (
              <div style={{ padding: '12px 0', textAlign: 'center', color: 'var(--sa-text-muted)', fontSize: 12 }}>No category sales data.</div>
            ) : ecomCategories.map(cat => (
              <div key={cat.name} className="sa-category-item">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div className="sa-category-icon-box" style={{ color: 'var(--sa-ecom)' }}>📦</div>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
                    <span style={{ fontSize: 11.5, fontWeight: 800 }}>{cat.name}</span>
                  </div>
                </div>
                <span style={{ fontSize: 11.5, fontWeight: 800 }}>{cat.qty} units</span>
              </div>
            ))}
          </div>
        </div>

        <div className="sa-widget-card" style={{ maxHeight: 'none' }}>
          <div className="sa-card-header">
            <h3 className="sa-card-title">Q-Commerce Categories</h3>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {qcomCategories.length === 0 ? (
              <div style={{ padding: '12px 0', textAlign: 'center', color: 'var(--sa-text-muted)', fontSize: 12 }}>No category sales data.</div>
            ) : qcomCategories.map(cat => (
              <div key={cat.name} className="sa-category-item">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div className="sa-category-icon-box" style={{ color: 'var(--sa-success)' }}>⚡</div>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
                    <span style={{ fontSize: 11.5, fontWeight: 800 }}>{cat.name}</span>
                  </div>
                </div>
                <span style={{ fontSize: 11.5, fontWeight: 800 }}>{cat.qty} units</span>
              </div>
            ))}
          </div>
        </div>
      </div>
      )}

      {/* Bottom Horizontal Quick Actions deck */}
      {(() => {
        const quickActions = [
          { id: 'act1', label: 'Add Banner', icon: '➕', tab: 'banners', perm: 'marketing.create' },
          { id: 'act2', label: 'Add Category', icon: '📁', tab: 'categories-all', perm: 'catalog.create' },
          { id: 'act3', label: 'Add Product', icon: '📦', tab: 'products', perm: 'products.create' },
          { id: 'act4', label: 'Approve Sellers', icon: '✓', tab: 'sellers', perm: 'sellers.approve' },
          { id: 'act6', label: 'Create Promo', icon: '🔥', tab: 'campaigns', perm: 'marketing.create' },
          { id: 'act7', label: 'Send Notice', icon: '✉', tab: 'notifications', perm: 'marketing.create' },
          { id: 'act8', label: 'View Reports', icon: '📊', tab: 'reports', perm: 'reports.view' },
        ].filter((act) => canDo(access, act.perm));
        if (!quickActions.length) return null;
        return (
      <div className="sa-quick-actions-bar">
        <h4 className="sa-card-title" style={{ fontSize: 10.5, marginBottom: 4 }}>Platform Quick Actions</h4>
        <div className="sa-quick-actions-grid">
          {quickActions.map(act => (
            <button key={act.id} className="sa-action-btn" onClick={() => setActiveTab(act.tab)}>
              <span style={{ fontSize: 14 }}>{act.icon}</span>
              <span>{act.label}</span>
            </button>
          ))}
        </div>
      </div>
        );
      })()}

    </div>
  );
};

export default SuperAdminDashboard;
