const IST_OFFSET_MS = 330 * 60 * 1000;
const ISO_DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/;
const DMY_ONLY = /^(\d{2})-(\d{2})-(\d{4})$/;
const TIME_24H = /^([01]\d|2[0-3]):([0-5]\d)$/;

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Convert an ISO YYYY-MM-DD string (or ISO timestamp prefix) into DD-MM-YYYY.
 */
/** Calendar day in India (YYYY-MM-DD). `toISOString()` alone still says "yesterday" until 5:30 am. */
export const istDay = (value = Date.now()) => new Date(new Date(value).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

export const formatIsoToDmy = (iso) => {
  const m = ISO_DATE_PREFIX.exec(String(iso ?? '').trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
};

/**
 * Validate and parse a DD-MM-YYYY display date into an ISO YYYY-MM-DD string.
 * Returns null if the input is malformed or not a real calendar date.
 */
export const parseDisplayDate = (dmy) => {
  const m = DMY_ONLY.exec(String(dmy ?? '').trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
};

export const parseDmyToIso = parseDisplayDate;

const toIstDate = (value) => {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getTime() + IST_OFFSET_MS);
};

const toDateParts = (value, { timeZone = 'Asia/Kolkata' } = {}) => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const dateOnly = ISO_DATE_ONLY.exec(trimmed);
    if (dateOnly) {
      const check = new Date(`${trimmed}T00:00:00Z`);
      if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== trimmed) return null;
      return { y: dateOnly[1], m: dateOnly[2], d: dateOnly[3], hh: null, mm: null };
    }
    const dmyOnly = DMY_ONLY.exec(trimmed);
    if (dmyOnly) {
      if (!parseDisplayDate(trimmed)) return null;
      return { y: dmyOnly[3], m: dmyOnly[2], d: dmyOnly[1], hh: null, mm: null };
    }
  }
  const dateObj = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dateObj.getTime())) return null;

  if (timeZone === 'Asia/Kolkata') {
    const ist = toIstDate(dateObj);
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

/**
 * Format any Date, ISO string, YYYY-MM-DD, or DD-MM-YYYY as DD-MM-YYYY.
 */
export const formatDate = (value, { fallback = '—', timeZone = 'Asia/Kolkata' } = {}) => {
  const parts = toDateParts(value, { timeZone });
  if (!parts) return fallback;
  return `${parts.d}-${parts.m}-${parts.y}`;
};

/**
 * Convert 24-hour "HH:mm" into { hour: '01'..'12', minute: '00'..'59', period: 'AM'|'PM' }.
 */
export const toTime12hParts = (hhmm) => {
  const m = TIME_24H.exec(String(hhmm ?? '').trim());
  if (!m) return { hour: '', minute: '00', period: 'AM' };
  const h24 = Number(m[1]);
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return { hour: pad2(h12), minute: m[2], period };
};

/**
 * Convert 12-hour parts ({ hour, minute, period }) into 24-hour "HH:mm".
 */
export const parseTime12h = ({ hour, minute = '00', period = 'AM' } = {}) => {
  const h = Number(hour);
  const min = Number(minute);
  if (!Number.isInteger(h) || h < 1 || h > 12 || !Number.isInteger(min) || min < 0 || min > 59) return '';
  const upper = String(period || 'AM').toUpperCase();
  if (upper !== 'AM' && upper !== 'PM') return '';
  const h24 = upper === 'PM' ? (h === 12 ? 12 : h + 12) : (h === 12 ? 0 : h);
  return `${pad2(h24)}:${pad2(min)}`;
};

/**
 * Format a "HH:mm" string, Date, or ISO timestamp as 12-hour time with AM/PM (e.g. "02:30 PM").
 */
export const formatTime12h = (value, { fallback = '—', timeZone = 'Asia/Kolkata' } = {}) => {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'string') {
    const m = TIME_24H.exec(value.trim());
    if (m) {
      const p = toTime12hParts(value.trim());
      return `${p.hour}:${p.minute} ${p.period}`;
    }
  }
  const parts = toDateParts(value, { timeZone });
  if (!parts || parts.hh === null) return fallback;
  const period = parts.hh >= 12 ? 'PM' : 'AM';
  const h12 = parts.hh % 12 || 12;
  return `${pad2(h12)}:${pad2(parts.mm)} ${period}`;
};

/**
 * Format any Date or ISO timestamp as "DD-MM-YYYY hh:mm AM/PM".
 */
export const formatDateTime = (value, { fallback = '—', timeZone = 'Asia/Kolkata', separator = ' ' } = {}) => {
  const parts = toDateParts(value, { timeZone });
  if (!parts) return fallback;
  const dateStr = `${parts.d}-${parts.m}-${parts.y}`;
  if (parts.hh === null) return dateStr;
  const period = parts.hh >= 12 ? 'PM' : 'AM';
  const h12 = parts.hh % 12 || 12;
  return `${dateStr}${separator}${pad2(h12)}:${pad2(parts.mm)} ${period}`;
};

/**
 * Split a datetime-local string ("YYYY-MM-DDTHH:mm") or ISO string into { date: 'YYYY-MM-DD', time: 'HH:mm' }.
 */
export const isoToLocalDateTimeParts = (value, { ist = false } = {}) => {
  if (!value) return { date: '', time: '' };
  const str = String(value).trim();
  const localMatch = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(str);
  if (localMatch && !/(?:Z|[+-]\d{2}:\d{2})$/i.test(str)) {
    return { date: localMatch[1], time: localMatch[2] };
  }
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) return { date: '', time: '' };
  if (ist) {
    const shifted = new Date(d.getTime() + IST_OFFSET_MS);
    return { date: shifted.toISOString().slice(0, 10), time: shifted.toISOString().slice(11, 16) };
  }
  return {
    date: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
    time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}`,
  };
};

/**
 * Combine { date: 'YYYY-MM-DD', time: 'HH:mm' } back into a datetime-local string or ISO string.
 */
export const localDateTimePartsToValue = (date, time, { asIso = false, ist = false, defaultTime = '00:00' } = {}) => {
  if (!date || !ISO_DATE_ONLY.test(String(date).trim())) return '';
  const hhmm = TIME_24H.test(String(time || '').trim()) ? String(time).trim() : defaultTime;
  const raw = `${String(date).trim()}T${hhmm}`;
  if (!asIso) return raw;
  const d = ist ? new Date(`${raw}:00+05:30`) : new Date(raw);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
};
