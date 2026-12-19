/**
 * Maps a notification `route` (backend notifyRider routes, e.g. '/delivery/earnings') to an app screen.
 * Mirrors the web DeliveryNotifications allow-list: only /delivery/* routes open anything.
 * Unknown or foreign routes open the notifications list instead of guessing.
 */
const TAB_ROUTES = {
  dashboard: { name: 'Main', params: { screen: 'Duty' } },
  earnings: { name: 'Main', params: { screen: 'Earnings' } },
  history: { name: 'Main', params: { screen: 'History' } },
  returns: { name: 'Main', params: { screen: 'Returns' } },
  profile: { name: 'Main', params: { screen: 'Profile' } },
  refer: { name: 'Main', params: { screen: 'Refer' } },
  support: { name: 'Support' },
  parcels: { name: 'Parcels' },
  'vehicle-documents': { name: 'VehicleDocuments' },
};

export function routeForNotification(route) {
  const raw = String(route || '');
  const ticketMatch = raw.match(/^\/support\/tickets\/([a-f\d]{24})(?:[/?#]|$)/i);
  if (ticketMatch) return { name: 'TicketDetail', params: { id: ticketMatch[1] } };
  if (/^\/support(?:[/?#]|$)/i.test(raw)) {
    return /[?&]chat=1/.test(raw) ? { name: 'SupportChat' } : TAB_ROUTES.support;
  }
  const path = raw === '/delivery' ? '/delivery/dashboard' : raw;
  const match = path.match(/^\/delivery\/(dashboard|earnings|history|returns|profile|refer|support|parcels|vehicle-documents)(?:[/?#]|$)/);
  if (!match) return { name: 'Notifications' };
  // Live chat replies (backend supportChat.service.js: /delivery/support?chat=1) open the chat.
  if (match[1] === 'support' && /[?&]chat=1/.test(path)) return { name: 'SupportChat' };
  if (match[1] === 'parcels') {
    const id = path.match(/[?&]parcel=([a-f\d]{24})/i)?.[1];
    return id ? { name: 'ParcelDetail', params: { id } } : TAB_ROUTES.parcels;
  }
  if (match[1] === 'returns') {
    const id = path.match(/^\/delivery\/returns\/([a-f\d]{24})/i)?.[1];
    if (id) return { name: 'ReturnDetail', params: { id } };
  }
  return TAB_ROUTES[match[1]];
}

export const isDeliveryNotification = (n) => /^\/(?:delivery|support\/tickets)(?:\/|$)/i.test(n?.route || '');
