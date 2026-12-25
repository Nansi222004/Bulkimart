// "Add many sizes at once": turns the picked sizes / colours into one variant per combination.
// The same file is used by the seller website (frontend/src/modules/Seller/utils) and the seller app
// (mobile-seller/src/utils); keep the two copies identical.

export const MAX_VARIANTS = 100; // the server's limit per product

const blank = (v) => v === undefined || v === null || String(v).trim() === '';

/** The category's variant fields that are chosen from a list (Size, Colour, Storage …). */
export const comboFields = (fields) => (fields || []).filter((f) => f.isVariant && f.fieldType === 'select' && f.options?.length);

/**
 * picks: { code: [option value, …] }. base: { price, mrp, stock } for the new variants; anything left empty is
 * copied from the first variant. Combinations already on the product are skipped, and an unsaved starter row
 * (nothing chosen or nothing typed) is replaced. Returns { variants, added, skipped, error }.
 */
export function addVariantCombos(variants, fields, picks, base = {}) {
  const current = variants || [];
  const fail = (error) => ({ variants: current, added: 0, skipped: 0, error });
  const lists = comboFields(fields);
  const missing = lists.filter((f) => f.required && !picks[f.code]?.length);
  if (missing.length) return fail(`Choose at least one ${missing.map((f) => f.label.toLowerCase()).join(' and one ')}.`);
  const used = lists.filter((f) => picks[f.code]?.length);
  if (!used.length) return fail(`Choose at least one ${lists.map((f) => f.label.toLowerCase()).join(' or ')}.`);

  const starter = (v) => !v._id && (lists.every((f) => blank(v.options?.[f.code]))
    || (blank(v.price) && (blank(v.stock) || Number(v.stock) === 0) && (blank(v.name) || v.name === 'Default')));
  const kept = current.filter((v) => !starter(v));
  const variantFields = fields.filter((f) => f.isVariant);
  const keyOf = (options) => variantFields.map((f) => String(options?.[f.code] ?? '')).join('|');
  const seen = new Set(kept.map((v) => keyOf(v.options)));

  let combos = [[]];
  for (const f of used) {
    const chosen = f.options.filter((o) => picks[f.code].includes(o.value)); // in the list's own order: S, M, L
    combos = combos.flatMap((c) => chosen.map((o) => [...c, { code: f.code, value: o.value, label: o.label }]));
  }
  const first = current[0] || {};
  const from = (key) => (blank(base[key]) ? first[key] ?? '' : base[key]);
  const fresh = [];
  for (const combo of combos) {
    const options = Object.fromEntries(combo.map((o) => [o.code, o.value]));
    if (seen.has(keyOf(options))) continue;
    seen.add(keyOf(options));
    fresh.push({ name: combo.map((o) => o.label).join(' / '), price: from('price'), mrp: from('mrp'), stock: from('stock'), unit: first.unit || 'piece', weight: first.weight ?? '', options });
  }
  const skipped = combos.length - fresh.length;
  if (!fresh.length) return { ...fail('These are already in your variants.'), skipped };
  if (kept.length + fresh.length > MAX_VARIANTS) return fail(`A product can have at most ${MAX_VARIANTS} variants. This would make ${kept.length + fresh.length}.`);
  return { variants: [...kept, ...fresh], added: fresh.length, skipped, error: '' };
}

const SKU_RX = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,39}$/;

/** Problem with variant `index`'s SKU ID, or ''. The server also checks the seller's other products. */
export function skuProblem(variants, index) {
  const sku = String(variants[index]?.sku ?? '').trim();
  if (!sku) return '';
  if (!SKU_RX.test(sku)) return 'SKU ID can use letters, numbers, space, dot, / - and _ only (up to 40 characters)';
  if (variants.some((v, i) => i !== index && String(v.sku ?? '').trim().toLowerCase() === sku.toLowerCase())) return 'SKU ID is the same as another variant\'s';
  return '';
}
