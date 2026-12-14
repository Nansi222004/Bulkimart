// Display formatting only. Nothing here calculates, rounds or derives an amount.
// Each helper matches the web component that shows the same figure.

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

// One rupee style everywhere (same as the customer app): whole amounts without decimals (₹1,100),
// anything with paise to two places (₹1,079.60). Display only; the value itself is never changed.
export const rupees = (value) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const whole = Math.abs(value - Math.round(value)) < 0.005;
  const size = Math.abs(whole ? Math.round(value) : value);
  const text = size.toLocaleString('en-IN', whole ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${value < 0 && size > 0 ? '−' : ''}₹${text}`;
};

// Rupee amounts (web: sellerFinanceRead.sellerMoney). Missing values show as '—', never ₹0.
export const money = (value) => (finite(value) ? rupees(value) : '—');

// Dashboard KPI (web: DashboardTab). null = the server hasn't calculated it yet.
// A missing (undefined) or non-numeric value shows '—'. The web shows ₹0 here; the app deliberately doesn't.
export const kpiMoney = (value) =>
  value === null
    ? 'Pending calculation'
    : finite(value) ? rupees(value) : '—';

// Order list amounts (web: OrdersTab money()). Missing → '—', never ₹0.
export const orderMoney = (value) => (finite(value) ? rupees(value) : '—');

// Counts from the server (orders, products). Missing → '—'.
export const countText = (value) => (Number.isSafeInteger(value) ? String(value) : '—');

// Order detail rows (web: orderDetailSections money()).
export const detailMoney = (value) =>
  (value == null || !Number.isFinite(Number(value)) ? 'Not recorded' : rupees(Number(value)));

// Amounts the server returns in paise (financial breakdown, tax statement). Pure unit display.
export const paiseMoney = (paise) => (finite(paise) ? rupees(paise / 100) : '—');
export const paiseMoneyLocale = paiseMoney;

export const dateTime = (value) =>
  value
    ? new Date(value).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
    : '—';

// "9 Dec 2026, 10:51 pm" in India time, as admin shows it (was "9/12/2026, 10:51:52 pm").
export const fullDate = (value) => (value
  ? new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  : 'Not recorded');

export const statusText = (value) =>
  String(value || 'Not recorded').replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase());

export const titleCase = (value) =>
  String(value || '').replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export const addressText = (address) =>
  address
    ? [...new Set([address.name, address.house, address.building, address.line1, address.address, address.line2,
      address.locality, address.city, address.state, address.pincode || address.pin_code].filter(Boolean))].join(', ')
    : 'Not recorded';

export const monthName = (month) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

// The last `count` months in India time, newest first, as YYYY-MM (report month picker).
export function recentMonths(now = Date.now(), count = 6) {
  const ist = new Date(now + 330 * 60 * 1000);
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
}
