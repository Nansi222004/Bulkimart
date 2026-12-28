import React, { useEffect, useState } from 'react';
import GstAssistance from '../../../components/gst/GstAssistance';
import ParcelOperations from '../../../components/parcels/ParcelOperations';
import AdminSessionGate from '../../../components/AdminSessionGate';
import { clearPortalRequests } from '../../../utils/portalRequests';
import { deregisterPushToken } from '../../../utils/firebaseMessaging';
import { disconnectSocket } from '../../../utils/socket';
import AdminProductDetailsPage from '../pages/AdminProductDetailsPage';
import AdminServicesWorkspace from '../../../components/services/LegalAdminWorkspace';
import PageErrorBoundary from '../../../components/PageErrorBoundary';
import { AdminProvider, useAdmin } from '../context/AdminContext';
import LeftSidebar from '../components/LeftSidebar';
import TopHeader from '../components/TopHeader';
import SuperAdminDashboard from '../pages/SuperAdminDashboard';
import SellersTab from '../components/SellersTab';
import VendorOrdersTab from '../components/VendorOrdersTab';
import { VendorFinancialsTab } from '../components/VendorFinancialsTab';
import ProductsTab from '../components/ProductsTab';
import TicketsTab from '../components/TicketsTab';
import LiveChatTab from '../components/LiveChatTab';
import CategoriesTab from '../components/CategoriesTab';
import CouponsTab from '../components/CouponsTab';
import SectionModuleTab from '../components/SectionModuleTab';
import ReportsTab from '../components/ReportsTab';
import CustomerActivityLogTab from '../components/CustomerActivityLogTab';
import ConsumerOrdersTab from '../components/ConsumerOrdersTab';
import ConsumerDashboardTab from '../components/ConsumerDashboardTab';
import FunnelTrackingTab from '../components/FunnelTrackingTab';
import UsersTab from '../components/UsersTab';
import DeliveryTab from '../components/DeliveryTab';
import DeliveryDashboardTab from '../components/DeliveryDashboardTab';
import DeliveryAssignmentTab from '../components/DeliveryAssignmentTab';
import DispatchRulesTab from '../components/DispatchRulesTab';
import DeliveryActiveOpsTab from '../components/DeliveryActiveOpsTab';
import DeliveryHistoryTab from '../components/DeliveryHistoryTab';
import DeliveryPerformanceTab from '../components/DeliveryPerformanceTab';
import DeliveryZonesTab from '../components/DeliveryZonesTab';
import UserReviewsTab from '../components/UserReviewsTab';
import SellerKYCTab from '../components/SellerKYCTab';
import VendorDashboardTab from '../components/VendorDashboardTab';
import DeliveryTrackingTab from '../components/DeliveryTrackingTab';
import RiderPayoutsTab from '../components/RiderPayoutsTab';
import TipSettingsTab from '../components/TipSettingsTab';
import GoToSettingsTab from '../components/GoToSettingsTab';
import AbandonedCartsTab from '../components/AbandonedCartsTab';
import RiderWalletsTab from '../components/RiderWalletsTab';
import VehicleDocumentsTab from '../components/VehicleDocumentsTab';
import ReferralsTab from '../components/ReferralsTab';
import CodChargesTab from '../components/CodChargesTab';
import BannersTab from '../components/BannersTab';
import StorefrontStudio from '../components/StorefrontStudio';
import CampaignsTab from '../components/CampaignsTab';
import AdvertisingWorkspace from '../../../components/advertising/AdvertisingWorkspace';
import ReturnsTab from '../components/ReturnsTab';
import ShipmentExceptionsTab from '../components/ShipmentExceptionsTab';
import CourierTrackingTab from '../components/CourierTrackingTab';
import FbbTab from '../components/FbbTab';
import AccessSecurityTab from '../components/AccessSecurityTab';
import ApprovalsTab from '../components/ApprovalsTab';
import AuditLogTab from '../components/AuditLogTab';
import RecycleBinTab from '../components/RecycleBinTab';
import RecordAssignmentsTab from '../components/RecordAssignmentsTab';
import SellerBrandsTab from '../components/SellerBrandsTab';
import MySessionsTab from '../components/MySessionsTab';
import ReturnPolicySettingsTab from '../components/ReturnPolicySettingsTab';
import RadiusSettingsTab from '../components/RadiusSettingsTab';
import NotificationBroadcasterTab from '../components/NotificationBroadcasterTab';
import PrivacyPolicyTab from '../components/PrivacyPolicyTab';
import WebsiteDetailsTab from '../components/WebsiteDetailsTab';
import UserWalletsTab from '../components/UserWalletsTab';
import AdminLoginPage from '../pages/AdminLoginPage';
import WholesaleManagementTab from '../components/WholesaleManagementTab';
import FinanceCenter from '../components/FinanceCenter';
import HelplineSettingsTab from '../components/HelplineSettingsTab';
import TrainingVideosTab from '../components/TrainingVideosTab';
import { revokeServerSession } from '../../../utils/serverLogout';
import AdminSetPasswordPage from '../pages/AdminSetPasswordPage';
import { useAdminAccess } from '../context/AdminAccessContext';
import { canOpenTab, firstAllowedTab } from '../utils/adminAccess';

import '../SuperAdmin.css';
import CategoryAttributesTab from '../components/CategoryAttributesTab';
import '../Admin.css'; // Toast alert styles

// RBAC Phase 1: shown for a screen the account's role does not include (a typed URL or an old bookmark).
const NoAccess = ({ access }) => (
  <div className="fbb-ws" role="alert" style={{ padding: 24 }}>
    <h2 className="fbb-ws-title">You do not have access to this screen</h2>
    <p className="fbb-ws-subtitle">{access.model === 'rbac'
      ? `Your role${access.role?.name ? ` (${access.role.name})` : ''} does not include it. Ask the Super Admin if you need it for your work.`
      : 'Access & Security is available to the Super Admin only.'}</p>
  </div>
);

const AdminRoutesContent = ({ onLogout }) => {
  const { toastMessage, activeTab, setActiveTab } = useAdmin();
  const access = useAdminAccess();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => window.innerWidth < 1024);
  // A role account without the dashboard lands on the first screen it may open instead.
  const landing = (activeTab === 'overview' || activeTab === 'dashboard') && !canOpenTab(activeTab, access) ? firstAllowedTab(access) : null;
  useEffect(() => { if (landing) setActiveTab(landing); }, [landing]); // eslint-disable-line react-hooks/exhaustive-deps

  const renderActiveTabContent = () => {
    if (!canOpenTab(activeTab, access)) return landing ? null : <NoAccess access={access} />;
    if (activeTab === 'overview' || activeTab === 'dashboard') {
      return <SuperAdminDashboard />;
    }
    // Category Fields: the attribute library and per-category field configuration.
    if (activeTab === 'categories-fields') return <CategoryAttributesTab />;
    if (activeTab.startsWith('categories-') || activeTab === 'categories') {
      return <CategoriesTab subTab={activeTab.startsWith('categories-') ? activeTab : 'categories-all'} />;
    }
    switch (activeTab) {
      case 'parcel-delivery': return <ParcelOperations admin />;
      case 'advertising': return <AdvertisingWorkspace admin />;
      case 'services': return <PageErrorBoundary name="admin-services"><AdminServicesWorkspace /></PageErrorBoundary>;
      case 'users':             
      case 'users-all':         return <UsersTab defaultStatusFilter="All" />;
      case 'users-active':      return <UsersTab defaultStatusFilter="Active" />;
      case 'users-inactive':    return <UsersTab defaultStatusFilter="Inactive" />;
      case 'users-blocked':     return <UsersTab defaultStatusFilter="Blocked" />;
      case 'user-activity':     return <CustomerActivityLogTab />;
      case 'user-reviews':      return <UserReviewsTab />;
      case 'user-dashboard':    return <ConsumerDashboardTab />;
      case 'funnel-tracking':   return <FunnelTrackingTab />;
      case 'user-orders':       return <ConsumerOrdersTab />;
      case 'vendor-ratings-reviews': return <UserReviewsTab />;
      case 'vendor-dashboard': return <VendorDashboardTab />;
      case 'gst-assistance': return <GstAssistance admin />;
      case 'delivery-dashboard':return <DeliveryDashboardTab />;
      case 'delivery-partners':
      case 'delivery-all':       return <DeliveryTab defaultStatusFilter="All" />;
      case 'delivery-pending':   return <DeliveryTab defaultStatusFilter="Pending" />;
      case 'delivery-active':    return <DeliveryTab defaultStatusFilter="Active" />;
      case 'delivery-suspended': return <DeliveryTab defaultStatusFilter="Suspended" />;
      case 'delivery-active-ops':return <DeliveryActiveOpsTab />;
      case 'delivery-assignment':return <DeliveryAssignmentTab />;
      case 'cancellations':      return <DispatchRulesTab view="rider" />;
      case 'seller-cancellations': return <DispatchRulesTab view="seller" />;
      case 'cancellation-rules': return <DispatchRulesTab view="rules" />;
      case 'delivery-tracking': return <DeliveryTrackingTab />;
      case 'delivery-history':  return <DeliveryHistoryTab />;
      case 'delivery-performance': return <DeliveryPerformanceTab />;
      case 'delivery-zones':     return <DeliveryZonesTab />;
      case 'delivery-earnings':
      case 'rider-payouts':      return <FinanceCenter key={activeTab} legacyTab={activeTab} />;
      case 'delivery-rates': return <FinanceCenter key={activeTab} legacyTab={activeTab} />;
      case 'tip-settings':       return <TipSettingsTab />;
      case 'go-to-settings':     return <GoToSettingsTab />;
      case 'abandoned-carts':    return <AbandonedCartsTab />;
      case 'rider-wallets':      return <RiderWalletsTab />;
      case 'vehicle-documents':  return <VehicleDocumentsTab />;
      case 'referrals':          return <ReferralsTab />;
      case 'cod-charges':        return <CodChargesTab />;
      case 'banners':            return <BannersTab />;
      case 'storefront-studio':  return <StorefrontStudio />;
      case 'campaigns':          return <CampaignsTab />;
      case 'returns':            return <ReturnsTab />;
      case 'shipment-exceptions': return <ShipmentExceptionsTab />;
      case 'courier-tracking':   return <PageErrorBoundary name="admin-courier-tracking"><CourierTrackingTab /></PageErrorBoundary>;
      case 'fbb':                return <PageErrorBoundary name="admin-fbb"><FbbTab /></PageErrorBoundary>;
      // RBAC Phase 0 — Super Admin only (the server refuses everyone else).
      case 'access-security':    return <PageErrorBoundary name="admin-access-security"><AccessSecurityTab /></PageErrorBoundary>;
      case 'approvals':          return <PageErrorBoundary name="admin-approvals"><ApprovalsTab /></PageErrorBoundary>;
      case 'audit-log':          return <PageErrorBoundary name="admin-audit-log"><AuditLogTab /></PageErrorBoundary>;
      case 'recycle-bin':        return <PageErrorBoundary name="admin-recycle-bin"><RecycleBinTab /></PageErrorBoundary>;
      case 'record-assignments': return <PageErrorBoundary name="admin-assignments"><RecordAssignmentsTab /></PageErrorBoundary>;
      case 'my-sessions':        return <PageErrorBoundary name="admin-my-sessions"><MySessionsTab onLogout={onLogout} /></PageErrorBoundary>;
      case 'return-policies':    return <ReturnPolicySettingsTab />;
      case 'radius-settings':    return <RadiusSettingsTab />;
      case 'helpline-settings':  return <HelplineSettingsTab />;
      case 'training-videos':    return <TrainingVideosTab />;
      case 'notifications':      return <NotificationBroadcasterTab />;
      case 'website-details':    return <WebsiteDetailsTab />;
      case 'privacy-policy':
      case 'privacy':            return <PrivacyPolicyTab />;
      case 'user-wallets':       return <UserWalletsTab />;
      case 'wholesale':         return <WholesaleManagementTab />;
      case 'sellers':           return <SellersTab defaultStatusFilter="all" />;
      // status values match the backend enum (lowercase)
      case 'coupons':          return <CouponsTab />;
      case 'vendors-all':       return <SellersTab defaultStatusFilter="all" />;
      case 'vendors-pending':   return <SellersTab defaultStatusFilter="pending" />;
      case 'vendors-approved':  return <SellersTab defaultStatusFilter="approved" />;
      case 'vendors-rejected':  return <SellersTab defaultStatusFilter="rejected" />;
      case 'vendors-suspended': return <SellersTab defaultStatusFilter="suspended" />;
      case 'seller-brands':     return <PageErrorBoundary name="admin-seller-brands"><SellerBrandsTab /></PageErrorBoundary>;
      case 'seller-kyc':        return <SellerKYCTab />;
      case 'products':          
      case 'vendor-products':   return window.location.pathname.startsWith('/admin/products/') ? <AdminProductDetailsPage /> : <ProductsTab />;
      case 'vendor-orders':      return <VendorOrdersTab defaultMode="active" />;
      case 'vendor-order-history': return <VendorOrdersTab defaultMode="history" />;
      case 'vendor-sales':       return <VendorFinancialsTab defaultSubTab="sales" />;
      case 'vendor-earnings':    return <FinanceCenter key={activeTab} legacyTab={activeTab} />;
      case 'finance-center':
      case 'app-settings':
      case 'finance-operations': return <FinanceCenter key={activeTab} legacyTab={activeTab} />;
      case 'payouts':           
      case 'vendor-payouts':    return <FinanceCenter key={activeTab} legacyTab={activeTab} />;
      case 'quick-third-party-settings': return <FinanceCenter key={activeTab} legacyTab={activeTab} />;
      case 'tickets':           return <TicketsTab />;
      case 'live-chat':         return <LiveChatTab />;
      case 'reports':           return <ReportsTab />;
      default:                  return <SectionModuleTab moduleId={activeTab} />;
    }
  };

  return (
    <div className="sa-layout-container">
      {/* Toast Alert banner */}
      {toastMessage && (
        <div className="admin-toast-container" style={{ top: '80px', right: '16px', left: 'auto', width: 'auto', maxWidth: 'min(350px, calc(100vw - 32px))' }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path>
            <polyline points="22 4 12 14.01 9 11.01"></polyline>
          </svg>
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Sidebar navigation */}
      {!sidebarCollapsed && <button type="button" className="sa-mobile-backdrop" aria-label="Close navigation" onClick={() => setSidebarCollapsed(true)} />}
      <LeftSidebar collapsed={sidebarCollapsed} setCollapsed={setSidebarCollapsed} />

      {/* Main Workspace content */}
      <div className="sa-workspace">
        <TopHeader onLogout={onLogout} onToggleMenu={() => setSidebarCollapsed(c => !c)} sidebarCollapsed={sidebarCollapsed} />
        
        {/* Render tab contents */}
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {renderActiveTabContent()}
        </div>
      </div>
    </div>
  );
};

export const AdminRoutes = () => {
  const [token, setToken] = useState(localStorage.getItem('adminToken'));

  useEffect(() => {
    const changed = event => { if (!event.key || event.key === 'adminToken') { clearPortalRequests('admin'); setToken(localStorage.getItem('adminToken')); } };
    window.addEventListener('storage', changed); window.addEventListener('bulkimart:admin-session-changed', changed);
    return () => { window.removeEventListener('storage', changed); window.removeEventListener('bulkimart:admin-session-changed', changed); };
  }, []);
  const logout = async () => {
    const pushCleanup = deregisterPushToken('admin').catch(() => {});
    disconnectSocket();
    // Revoke this admin session on the server before the token is cleared locally.
    void revokeServerSession(localStorage.getItem('adminToken'));
    clearPortalRequests('admin'); localStorage.removeItem('adminToken'); localStorage.removeItem('adminUser'); setToken(null);
    await pushCleanup;
  };
  // RBAC Phase 1: the emailed set-password link (new staff, or a reset) works without signing in.
  if (window.location.pathname === '/admin/set-password') return <AdminSetPasswordPage />;
  return (
    <>
      {!token ? (
        <AdminLoginPage onLoginSuccess={setToken} />
      ) : (
        <AdminSessionGate token={token} onInvalid={logout}><AdminProvider key={token}><AdminRoutesContent onLogout={logout} /></AdminProvider></AdminSessionGate>
      )}
    </>
  );
};

export default AdminRoutes;
