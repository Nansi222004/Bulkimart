// Shared date/time formatting and validation helper for mobile apps.
// Mirrors frontend/src/utils/dateFormat.js: display is always DD-MM-YYYY (and 12h hh:mm AM/PM in IST),
// while API payloads stay strictly ISO (YYYY-MM-DD or ISO timestamp with +05:30).

const IST_OFFSET_MS = 330 * 60 * 1000;
const ISO_DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/;
const DMY_ONLY = /^(\d{2})-(\d{2})-(\d{4})$/;
const TIME_24H = /^([01]\d|2[0-3]):([0-5]\d)$/;

const pad2 = (n) => String(n).padStart(2, '0');

export const isValidIsoDate = (iso) => {
  const m = ISO_DATE_ONLY.exec(String(iso ?? '').trim());
  if (!m) return false;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === String(iso).trim();
};

export const formatIsoToDmy = (iso) => {
  const m = ISO_DATE_PREFIX.exec(String(iso ?? '').trim());
  if (!m) return '';
  const dateOnly = `${m[1]}-${m[2]}-${m[3]}`;
  return isValidIsoDate(dateOnly) ? `${m[3]}-${m[2]}-${m[1]}` : '';
};

export const parseDisplayDate = (dmy) => {
  const m = DMY_ONLY.exec(String(dmy ?? '').trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  return isValidIsoDate(iso) ? iso : null;
};

export const parseDmyToIso = parseDisplayDate;

const toDateParts = (value, { timeZone = 'Asia/Kolkata' } = {}) => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const dateOnly = ISO_DATE_ONLY.exec(trimmed);
    if (dateOnly) {
      return isValidIsoDate(trimmed) ? { y: dateOnly[1], m: dateOnly[2], d: dateOnly[3], hh: null, mm: null } : null;
    }
    const dmyOnly = DMY_ONLY.exec(trimmed);
    if (dmyOnly) {
      return parseDisplayDate(trimmed) ? { y: dmyOnly[3], m: dmyOnly[2], d: dmyOnly[1], hh: null, mm: null } : null;
    }
  }
  const dateObj = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dateObj.getTime())) return null;

  if (timeZone === 'Asia/Kolkata') {
    const ist = new Date(dateObj.getTime() + IST_OFFSET_MS);
    return {
      y: String(ist.getUTCFullYear()),
      m: pad2(ist.getUTCMonth() + 1),
      d: pad2(ist.getUTCDate()),
      hh: ist.getUTCHours(),
      mm: ist.getUTCMinutes(),
    };
  }
  return {
    y: String(dateObj.getFullYear()),
    m: pad2(dateObj.getMonth() + 1),
    d: pad2(dateObj.getDate()),
    hh: dateObj.getHours(),
    mm: dateObj.getMinutes(),
  };
};

export const formatDate = (value, { fallback = '—', timeZone = 'Asia/Kolkata' } = {}) => {
  const parts = toDateParts(value, { timeZone });
  if (!parts) return fallback;
  return `${parts.d}-${parts.m}-${parts.y}`;
};

export const toTime12hParts = (hhmm) => {
  const m = TIME_24H.exec(String(hhmm ?? '').trim());
  if (!m) return { hour: '', minute: '00', period: 'AM' };
  const h24 = Number(m[1]);
  return { hour: pad2(h24 % 12 || 12), minute: m[2], period: h24 >= 12 ? 'PM' : 'AM' };
};

export const parseTime12h = ({ hour, minute = '00', period = 'AM' } = {}) => {
  const h = Number(hour);
  const min = Number(minute);
  if (!Number.isInteger(h) || h < 1 || h > 12 || !Number.isInteger(min) || min < 0 || min > 59) return '';
  const upper = String(period || 'AM').toUpperCase();
  if (upper !== 'AM' && upper !== 'PM') return '';
  const h24 = upper === 'PM' ? (h === 12 ? 12 : h + 12) : (h === 12 ? 0 : h);
  return `${pad2(h24)}:${pad2(min)}`;
};

export const formatTime12h = (value, { fallback = '—', timeZone = 'Asia/Kolkata' } = {}) => {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'string' && TIME_24H.test(value.trim())) {
    const p = toTime12hParts(value.trim());
    return `${p.hour}:${p.minute} ${p.period}`;
  }
  const parts = toDateParts(value, { timeZone });
  if (!parts || parts.hh === null) return fallback;
  return `${pad2(parts.hh % 12 || 12)}:${pad2(parts.mm)} ${parts.hh >= 12 ? 'PM' : 'AM'}`;
};

export const formatDateTime = (value, { fallback = '—', timeZone = 'Asia/Kolkata', separator = ' ' } = {}) => {
  const parts = toDateParts(value, { timeZone });
  if (!parts) return fallback;
  const dateStr = `${parts.d}-${parts.m}-${parts.y}`;
  if (parts.hh === null) return dateStr;
  return `${dateStr}${separator}${pad2(parts.hh % 12 || 12)}:${pad2(parts.mm)} ${parts.hh >= 12 ? 'PM' : 'AM'}`;
};

export const istToIso = (date, time) => {
  const raw = String(date || '').trim();
  const isoDate = DMY_ONLY.test(raw) ? parseDisplayDate(raw) : (isValidIsoDate(raw) ? raw : null);
  if (!isoDate || !TIME_24H.test(String(time || '').trim())) return null;
  const iso = `${isoDate}T${String(time).trim()}:00+05:30`;
  return Number.isFinite(new Date(iso).getTime()) ? iso : null;
};

export const isoToIstParts = (iso) => {
  if (!iso) return { date: '', time: '' };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { date: '', time: '' };
  const shifted = new Date(d.getTime() + IST_OFFSET_MS);
  return { date: shifted.toISOString().slice(0, 10), time: shifted.toISOString().slice(11, 16) };
};

export const todayIso = (now = Date.now()) => new Date(now + IST_OFFSET_MS).toISOString().slice(0, 10);
export const tomorrowIso = (now = Date.now()) => todayIso(now + 86400000);
