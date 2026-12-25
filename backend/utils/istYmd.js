// Today's date in India (IST, UTC+5:30) as YYYYMMDD, for reference numbers such as ORD-20261223-XXXXXX.
// The server runs in UTC, so a plain Date gave yesterday's date to everything created between midnight and 5:30 AM IST.
const IST_OFFSET_MS = 330 * 60 * 1000;

/** The same day as YYYY-MM-DD, for comparing with date inputs and for couriers. */
export const istDay = (now = new Date()) => new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
export const istYmd = (now = new Date()) => istDay(now).replace(/-/g, '');

export default istYmd;
