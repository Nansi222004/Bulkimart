// Size / Colour … choices on the product page, built from the options stored on each variant.
// The same file is used by the website (frontend/src/modules/User/utils) and the customer app
// (mobile-user/src/utils); keep the two copies identical.

/** "free_size" → "Free Size", "xl" → "XL": only used when the server sent no display text. */
const readable = (value) => String(value).split('_').map((w) => (/^\d*x*[sml]$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
const optionOf = (variant, code) => (variant?.options || []).find((o) => o.code === code);
const valueOf = (variant, code) => { const o = optionOf(variant, code); return o === undefined ? undefined : String(o.value); };
export const variantId = (variant) => String(variant?.id || variant?._id || '');

/**
 * [{ code, label, values: [{ value, text }] }], or [] when the options cannot tell every variant apart (older
 * products, packs without options). The page then keeps its plain variant list.
 */
export function variantOptionGroups(variants) {
  const list = variants || [];
  const codes = (list[0]?.options || []).map((o) => o.code);
  if (!codes.length || list.some((v) => (v.options || []).length !== codes.length || codes.some((c) => valueOf(v, c) === undefined))) return [];
  if (new Set(list.map((v) => codes.map((c) => valueOf(v, c)).join('|'))).size !== list.length) return [];
  return codes.map((code) => {
    const values = new Map();
    for (const v of list) {
      const o = optionOf(v, code);
      if (!values.has(String(o.value))) values.set(String(o.value), { value: String(o.value), text: o.display || readable(o.value), sort: o.sort ?? 999 });
    }
    return { code, label: optionOf(list[0], code).label || readable(code), values: [...values.values()].sort((a, b) => a.sort - b.sort).map(({ value, text }) => ({ value, text })) };
  });
}

/** The variant to show after tapping a value: the one closest to the current choice, in stock when there is a tie. */
export function variantForOption(variants, current, code, value) {
  const others = (current?.options || []).filter((o) => o.code !== code);
  let best = null, bestScore = -1;
  for (const v of variants || []) {
    if (valueOf(v, code) !== String(value)) continue;
    const score = others.filter((o) => valueOf(v, o.code) === String(o.value)).length * 2 + (Number(v.stock) > 0 ? 1 : 0);
    if (score > bestScore) { best = v; bestScore = score; }
  }
  return best;
}

/** 'selected', 'available', 'out' (this combination is sold out) or 'other' (not made in the other current choices). */
export function optionState(variants, current, code, value) {
  if (valueOf(current, code) === String(value)) return 'selected';
  const others = (current?.options || []).filter((o) => o.code !== code);
  const exact = (variants || []).find((v) => valueOf(v, code) === String(value) && others.every((o) => valueOf(v, o.code) === String(o.value)));
  return !exact ? 'other' : Number(exact.stock) > 0 ? 'available' : 'out';
}

const imageUrl = (img) => (typeof img === 'string' ? img : img?.url || img?.secure_url || '');

/** The variant owning `url`, preferring the current choice's other options and in-stock variants. */
export function variantForImage(variants, current, url) {
  const target = imageUrl(url);
  if (!target) return null;
  const hasImage = (v) => (v?.images || []).some((img) => imageUrl(img) === target);
  if (current && hasImage(current)) return current;
  const currentOptions = current?.options || [];
  let best = null, bestScore = -1;
  for (const v of variants || []) {
    if (!hasImage(v)) continue;
    const score = currentOptions.filter((o) => valueOf(v, o.code) === String(o.value)).length * 2 + (Number(v.stock) > 0 ? 1 : 0);
    if (score > bestScore) { best = v; bestScore = score; }
  }
  return best;
}
