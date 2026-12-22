// Screen chrome shared by the customer pages:
// - BottomNav (BottomNav.jsx) — hidden while the keyboard is open (web useTypingFocus) and on checkout;
// - FloatingCartBar (LandingPage.jsx) on Home and Categories;
// - RealtimeNotice (components/RealtimeNotice.jsx);
// - CustomerPage: status bar + safe areas + bottom nav, and the sign-in gate for account-only pages
//   (web LandingPage `protectedNavItems` → AuthPage; CustomerSessionGate "Verifying your session…").
import React, { useEffect, useState } from 'react';
import { AppState, DeviceEventEmitter, Keyboard, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useUser } from '../context/UserContext';
import { useSession } from '../context/SessionContext';
import { useAppTheme } from '../theme/ThemeContext';
import { alpha } from '../theme';
import { socket } from '../lib/socket';
import { Text, Button, money } from './ui';
import { ChevronRight, GridIcon, HomeIcon, OrdersIcon, TruckIcon, UserIcon } from './icons';
import AuthPage from '../screens/AuthPage';
import ErrorBoundary from './ErrorBoundary';
import useParcelServiceName from './parcels/useParcelServiceName';

export const BOTTOM_NAV_HEIGHT = 64;
// The bottom nav floats over the page as a rounded bar: this gap sits between it and the screen's bottom edge
// (above the phone's gesture/button area), and the page shows through around it.
const NAV_FLOAT_GAP = 10;
// Sent by the bottom bar's Parcel tab; the Services page (services/ServicesHub.jsx) selects that toggle.
export const SERVICES_TAB_EVENT = 'bulkimart:services-tab';

export function useKeyboardVisible() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setVisible(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return visible;
}

/** Light status-bar icons on a dark background, dark icons on a light one. */
export function isDark(hex) {
  const value = String(hex || '').replace('#', '');
  const full = value.length === 3 ? value.split('').map(c => c + c).join('') : value.slice(0, 6);
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return false;
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return (0.299 * r + 0.587 * g + 0.114 * b) < 150;
}

const NAV = [
  { id: 'home', label: 'Home', Icon: HomeIcon },
  { id: 'categories', label: 'Categories', Icon: GridIcon },
  // The Services page with its Parcel toggle selected (app/services.jsx).
  // The Home "Services" tile opens the same page on Legal Services (services?tab=legal).
  { id: 'services', label: 'Parcel', Icon: TruckIcon },
  { id: 'orders', label: 'Orders', Icon: OrdersIcon },
  { id: 'account', label: 'Profile', Icon: UserIcon },
];

export function BottomNav() {
  const theme = useAppTheme();
  // The admin may rename the parcel service (e.g. "Transport"); its short name labels this tab.
  const parcelNames = useParcelServiceName();
  const insets = useSafeAreaInsets();
  const typing = useKeyboardVisible();
  const { activeNav, setActiveNav } = useUser();
  if (typing) return null;
  return <View pointerEvents="box-none" style={[styles.bottomNavWrap, { bottom: NAV_FLOAT_GAP + insets.bottom }]}>
  <View style={[styles.bottomNav, { backgroundColor: alpha(theme.navSurface || '#ffffff', 0.94), borderColor: alpha(theme.border || '#e2e8f0', 0.9) }]} accessibilityRole="tablist" accessibilityLabel="Customer navigation">
    {NAV.map(({ id, label, Icon }) => {
      // Stays highlighted inside the Services page and the parcel / legal screens it opens.
      const active = activeNav === id || (id === 'services' && ['legal-services', 'parcel-delivery'].includes(activeNav));
      // An open Services page (perhaps on Legal Services) switches its toggle back to Parcel.
      const open = () => { if (id === 'services') DeviceEventEmitter.emit(SERVICES_TAB_EVENT, 'parcel'); setActiveNav(id); };
      const color = active ? theme.navActive : theme.navText;
      // The selected tab sits in a soft rounded highlight (icon and label together).
      return <Pressable key={id} onPress={open} style={[styles.navItem, active && { backgroundColor: alpha(theme.navActive, 0.12) }]} accessibilityRole="tab" accessibilityState={{ selected: active }} accessibilityLabel={label}>
        <Icon size={23} color={color} filled={active} />
        <Text style={[styles.navLabel, { color, fontWeight: active ? '800' : '600' }]} numberOfLines={1}>{id === 'services' ? parcelNames.shortName : label}</Text>
      </Pressable>;
    })}
  </View>
  </View>;
}

export function FloatingCartBar() {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const { getCurrentCartCount, getCartSubtotal, activeNav, setActiveNav } = useUser();
  const typing = useKeyboardVisible();
  // The cart for the current mode (Quick or ShopAll): its count and total always match "View Cart".
  const count = getCurrentCartCount();
  if (count <= 0 || !['home', 'categories'].includes(activeNav) || typing) return null;
  return <Pressable onPress={() => setActiveNav('cart')} accessibilityRole="button" accessibilityLabel={`View cart, ${count} items`}
    style={[styles.cartBar, { bottom: NAV_FLOAT_GAP + BOTTOM_NAV_HEIGHT + insets.bottom + 10, backgroundColor: theme.primaryColor, shadowColor: theme.primary }]}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Text style={{ fontSize: 18 }}>🛒</Text>
      <View>
        <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>{count} {count === 1 ? 'item' : 'items'} in cart</Text>
        <Text style={{ color: '#fff', fontSize: 11, opacity: 0.9 }}>From local collectives & shops</Text>
      </View>
    </View>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>View Cart • {money(getCartSubtotal())}</Text>
      <ChevronRight size={14} color="#fff" width={3} />
    </View>
  </Pressable>;
}

const SIGN_IN_ERRORS = ['Authentication required', 'Invalid or expired token'];
export function RealtimeNotice({ graceMs = 8000 }) {
  const [state, setState] = useState(null);
  useEffect(() => {
    let timer = null;
    // The grace period counts only time the app is on screen. Android drops the connection while the app
    // is in the background and pauses timers there, so a countdown started then would run out the moment
    // the app returns, before the immediate reconnect (lib/socket.js resume) has had a chance.
    const startGrace = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { timer = null; if (!socket.connected) setState('offline'); }, graceMs);
    };
    const offline = reason => {
      if (SIGN_IN_ERRORS.includes(reason?.message)) { clearTimeout(timer); timer = null; setState('signin'); return; }
      if (reason === 'io client disconnect' || timer || socket.connected || AppState.currentState !== 'active') return;
      startGrace();
    };
    const online = () => { clearTimeout(timer); timer = null; setState(null); };
    const appState = AppState.addEventListener('change', next => {
      if (next !== 'active') { clearTimeout(timer); timer = null; return; }
      // Back on screen and still disconnected: a fresh grace period while it reconnects.
      if (!socket.connected) { setState(s => (s === 'signin' ? s : null)); startGrace(); }
    });
    socket.on('connect_error', offline); socket.on('disconnect', offline); socket.on('connect', online);
    return () => { clearTimeout(timer); appState.remove(); socket.off('connect_error', offline); socket.off('disconnect', offline); socket.off('connect', online); };
  }, [graceMs]);
  if (!state) return null;
  return <View accessibilityLiveRegion="polite" style={{ paddingVertical: 10, paddingHorizontal: 16, backgroundColor: '#fff7ed' }}>
    <Text style={{ color: '#7c2d12', fontSize: 14 }}>{state === 'signin' ? 'Your session has expired. Please log out and sign in again to get live order updates.' : 'Live updates are unavailable. You can still place orders. Refresh your orders to check the latest status.'}</Text>
  </View>;
}

/** Session verification failed (offline at launch): banner with Retry, as the web gate shows. */
function SessionNotice() {
  const session = useSession();
  if (!session.error) return null;
  return <View accessibilityRole="alert" style={{ padding: 10, backgroundColor: '#fff1f2', flexDirection: 'row', alignItems: 'center', gap: 10 }}>
    <Text style={{ flex: 1, color: '#991b1b', fontSize: 13 }}>{session.error}</Text>
    <Button title="Retry" variant="secondary" onPress={session.retry} style={{ minHeight: 36 }} />
  </View>;
}

/**
 * One customer page. `headerColor` paints the area behind the status bar (the header colour on header pages).
 * `protectedPage` shows the sign-in page to guests, and "Verifying your session…" while a stored session is checked.
 */
export function CustomerPage({ children, protectedPage = false, nav = true, cartBar = false, headerColor, background, edges = true }) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const { currentUser } = useUser();
  const session = useSession();
  const top = headerColor || background || theme.pageBackground;
  if (protectedPage && !currentUser) {
    if (session.loading) return <View style={[styles.fill, { paddingTop: insets.top, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.pageBackground }]}><StatusBar style="dark" /><Text accessibilityLiveRegion="polite">Verifying your session…</Text></View>;
    return <View style={styles.fill}><StatusBar style="dark" /><SessionNotice /><AuthPage /></View>;
  }
  return <View style={[styles.fill, { backgroundColor: background || theme.pageBackground }]}>
    <StatusBar style={isDark(top) ? 'light' : 'dark'} />
    {edges && <View style={{ height: insets.top, backgroundColor: top }} />}
    <SessionNotice />
    {currentUser && <RealtimeNotice />}
    <View style={styles.fill}><ErrorBoundary>{children}</ErrorBoundary></View>
    {cartBar && <FloatingCartBar />}
    {nav && <BottomNav />}
  </View>;
}

/** Bottom padding so content clears the bottom nav (web: padding-bottom 90px + safe area). */
export function useNavPadding(extra = 26) {
  // The bottom nav floats over the page (the content scrolls behind it), so the end of each page needs room
  // for the nav, its gap and the phone's bottom inset, so the last item can be scrolled clear of it. The
  // floating cart bar sits above the nav, so its height is added while it is showing.
  const insets = useSafeAreaInsets();
  const { getCurrentCartCount, activeNav } = useUser();
  const cartBarShown = getCurrentCartCount() > 0 && ['home', 'categories'].includes(activeNav);
  return extra + BOTTOM_NAV_HEIGHT + NAV_FLOAT_GAP + insets.bottom + (cartBarShown ? CART_BAR_SPACE : 0);
}
const CART_BAR_SPACE = 64;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bottomNavWrap: { position: 'absolute', left: 12, right: 12, zIndex: 100 },
  bottomNav: { flexDirection: 'row', alignItems: 'center', minHeight: BOTTOM_NAV_HEIGHT, paddingHorizontal: 6, paddingVertical: 6, borderRadius: 32, borderWidth: StyleSheet.hairlineWidth, elevation: 8, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 14, shadowOffset: { width: 0, height: 4 } },
  navItem: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3, paddingVertical: 6, paddingHorizontal: 2, borderRadius: 24 },
  navLabel: { fontSize: 10.5 },
  cartBar: { position: 'absolute', left: 16, right: 16, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', elevation: 10, shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 8 }, zIndex: 90 },
});
