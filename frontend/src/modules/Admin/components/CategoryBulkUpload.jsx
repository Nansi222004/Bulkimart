import React, { useRef, useState } from 'react';
import ModalPortal from '../../../components/ModalPortal';
import { authGetBlob, authPost } from '../../../utils/adminApi';
import './CategoryBulkUpload.css';

/**
 * Many categories from one Excel sheet (backend services/categoryBulk.service.js).
 * Choosing a file only checks it; categories are added when the admin confirms the list.
 */
const LEVEL = ['', 'Header', 'Main', 'Sub', 'Product type'];
const SHOWN = 200;
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export default function CategoryBulkUpload({ channel, sectionLabel, onClose, onAdded, triggerToast }) {
  const [sheet, setSheet] = useState(null);
  const [zip, setZip] = useState(null);
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const running = useRef(false);

  const once = (name, work) => async () => {
    if (running.current) return;
    running.current = true; setBusy(name); setError('');
    try { await work(); } catch (err) { setError(err.message); }
    finally { running.current = false; setBusy(''); }
  };
  const send = (save) => {
    const form = new FormData();
    form.append('save', String(save));
    form.append('excelFile', sheet);
    if (zip) form.append('zipFile', zip);
    return authPost(`/api/categories/bulk?type=${channel}`, form);
  };
  const template = once('template', async () => {
    const { blob } = await authGetBlob('/api/categories/bulk/template');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = 'Bulkimart_Category_Template.xlsx';
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const check = once('check', async () => setPlan((await send(false)).data));
  const save = once('save', async () => {
    const res = await send(true);
    triggerToast(res.message);
    onAdded(); onClose();
  });
  // A different file must be checked again before it can be added.
  const pick = (set) => (e) => { set(e.target.files?.[0] || null); setPlan(null); setError(''); };
  const ready = plan && !plan.errors.length && plan.create.length > 0;

  return (
    <ModalPortal className="cbu-layer">
      <div className="cbu">
        <header>
          <h3>Bulk upload categories</h3>
          <button type="button" className="cbu-close" aria-label="Close" disabled={busy === 'save'} onClick={onClose}>✕</button>
        </header>
        <div className="cbu-body">
          <section>
            <h4>1. Download and fill the sheet</h4>
            <p>One row is one path, for example Fashion › Men › Top Wear › Shirt. Levels that do not exist yet are made for you.</p>
            <button type="button" disabled={Boolean(busy)} onClick={template}>{busy === 'template' ? 'Downloading…' : 'Download template'}</button>
          </section>
          <section>
            <h4>2. Choose your files</h4>
            <label>Category sheet (.xlsx or .csv)<input type="file" accept=".xlsx,.csv" disabled={Boolean(busy)} onChange={pick(setSheet)} /></label>
            <label>Pictures (.zip, optional)<input type="file" accept=".zip" disabled={Boolean(busy)} onChange={pick(setZip)} /></label>
            <p>Rows without a Section go to {sectionLabel}.</p>
          </section>
          {error ? <p role="alert" className="cbu-error">{error}</p> : null}
          {plan ? <section aria-live="polite">
            <h4>3. Check the list</h4>
            {plan.errors.length ? <>
              <p className="cbu-error">{count(plan.errors.length, 'row needs', 'rows need')} fixing. Nothing will be added until the sheet is correct.</p>
              <ul className="cbu-list">{plan.errors.slice(0, SHOWN).map((row) => <li key={row.row}><strong>Row {row.row}</strong><span>{row.reason}</span></li>)}</ul>
            </> : <p><strong>{plan.create.length ? `${count(plan.create.length, 'new category', 'new categories')} will be added.` : 'Nothing to add. All these categories already exist.'}</strong>
              {plan.create.length && plan.existing ? ` ${count(plan.existing, 'category already exists', 'categories already exist')} and will not be changed.` : ''}</p>}
            {plan.warnings.map((text) => <p key={text} className="cbu-warning">{text}</p>)}
            {!plan.errors.length && plan.create.length ? <>
              <ul className="cbu-list">{plan.create.slice(0, SHOWN).map((row) => <li key={row.section + row.path}><span>{row.path}</span><small>{row.section} · {LEVEL[row.level]}{row.image ? ` · ${row.image}` : ''}</small></li>)}</ul>
              {plan.create.length > SHOWN ? <p>And {plan.create.length - SHOWN} more.</p> : null}
            </> : null}
          </section> : null}
        </div>
        <footer>
          <button type="button" disabled={busy === 'save'} onClick={onClose}>Cancel</button>
          {ready
            ? <button type="button" className="cbu-main" disabled={Boolean(busy)} onClick={save}>{busy === 'save' ? 'Adding…' : `Add ${count(plan.create.length, 'category', 'categories')}`}</button>
            : <button type="button" className="cbu-main" disabled={!sheet || Boolean(busy)} onClick={check}>{busy === 'check' ? 'Checking…' : 'Check file'}</button>}
        </footer>
      </div>
    </ModalPortal>
  );
}
