/**
 * Shared calendar date parser/formatter.
 * Accepts DD-MM-YYYY (user-facing standard) or ISO YYYY-MM-DD (HTML date inputs / DB keys)
 * and returns canonical ISO YYYY-MM-DD after validating a real UTC calendar round-trip.
 */
export const normalizeDateInput = (raw) => {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  let iso = null;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (isoMatch) {
    iso = text;
  } else {
    const dmyMatch = /^(\d{2})-(\d{2})-(\d{4})$/.exec(text);
    if (dmyMatch) iso = `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
  }
  if (!iso) return null;

  const parsed = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) return null;
  return iso;
};

export const formatIsoToDmy = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? '').trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
};

