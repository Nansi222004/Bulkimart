import React, { useState } from 'react';
import { CategoryFieldInput } from './CategoryDetailsFields';
import { addVariantCombos, comboFields } from '../utils/variantCombos';

/** Tick several sizes (and colours) and add them all as variants in one go. Shown when the category has such lists. */
export default function VariantComboPicker({ fields, variants, onChange, disabled, stockLocked }) {
  const lists = comboFields(fields);
  const [picks, setPicks] = useState({});
  const [base, setBase] = useState({ price: '', mrp: '', stock: '' });
  const [message, setMessage] = useState({ text: '', bad: false });
  if (!lists.length) return null;
  const names = lists.map((f) => f.label.toLowerCase()).join(' and ');
  const count = lists.reduce((n, f) => n * (picks[f.code]?.length || 1), lists.some((f) => picks[f.code]?.length) ? 1 : 0);
  const setPick = (code, list) => { setMessage({ text: '', bad: false }); setPicks((p) => ({ ...p, [code]: list })); };
  const add = () => {
    const result = addVariantCombos(variants, fields, picks, base);
    if (result.error) { setMessage({ text: result.error, bad: true }); return; }
    onChange(result.variants);
    setPicks({});
    setMessage({ text: `${result.added} variant${result.added === 1 ? '' : 's'} added${result.skipped ? `, ${result.skipped} already there` : ''}.`, bad: false });
  };
  return (
    <section className="pm-combo" aria-label="Add many variants at once">
      <strong>Add many at once</strong>
      <p>Tick every {names} you sell. One variant is made for each combination; you can change its price and stock below.</p>
      {lists.map((f) => {
        const all = f.options.length === (picks[f.code]?.length || 0);
        return (
          <div key={f.code}>
            <CategoryFieldInput idPrefix="combo" field={{ ...f, fieldType: 'multiselect', helpText: '' }} value={picks[f.code] || []} disabled={disabled} onChange={(list) => setPick(f.code, list)} />
            <button type="button" className="pm-combo-link" disabled={disabled} onClick={() => setPick(f.code, all ? [] : f.options.map((o) => o.value))}>{all ? 'Clear' : 'Select all'}</button>
          </div>
        );
      })}
      <div className="pm-combo-row">
        {[['price', 'Price (₹)'], ['mrp', 'MRP (₹)'], ...(stockLocked ? [] : [['stock', 'Stock']])].map(([key, label]) => (
          <label key={key} className="onboarding-label">{label}
            <input className="onboarding-input" type="number" min="0" disabled={disabled} value={base[key]} onChange={(e) => { const { value } = e.target; setBase((b) => ({ ...b, [key]: value })); }} />
          </label>
        ))}
      </div>
      <p>Used for each new variant. Left empty, they are copied from the first variant.</p>
      {message.text ? <p role={message.bad ? 'alert' : 'status'} className={message.bad ? 'is-bad' : 'is-ok'}>{message.text}</p> : null}
      <button type="button" className="pm-combo-add" disabled={disabled || !count} onClick={add}>{count ? `Add ${count} variant${count === 1 ? '' : 's'}` : 'Add variants'}</button>
    </section>
  );
}
