import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAdmin } from '../context/AdminContext';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { adminGet, adminPost, adminPut, qs } from '../../../utils/adminApi';
import { apiUrl } from '../../../utils/api';
import DateInput from '../../../components/DateInput';
import './FbbTab.css';

/**
 * Fulfilled by Bulkimart — admin workspace (/api/admin/fbb).
 * Warehouse work (warehouses, products, receiving, stock, adjustments, orders, returns) needs `manage_warehouse`;
 * FBB charges and billing need `manage_finance`. The server enforces both; a section a person may not use
 * shows the server's refusal instead of data.
 * Notifications open a section through `/admin/fbb?section=<id>` (see utils/serviceNotifications.js).
 */
const SECTIONS = [
  ['overview', 'Overview'], ['products', 'Products'], ['pickups', 'Pickups'], ['receiving', 'Receiving'], ['stock', 'Stock'], ['adjustments', 'Adjustments'],
  ['orders', 'Orders'], ['returns', 'Returns'], ['warehouses', 'Warehouses'], ['pilot', 'Pilot sellers'], ['packages', 'FBB Service Plans'], ['charges', 'Charges & billing'],
];
const SECTION_IDS = SECTIONS.map(([id]) => id);
const sectionFromUrl = () => {
  const s = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('section') : null;
  return SECTION_IDS.includes(s) ? s : null;
};
const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const key = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `rcpt-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const sellerName = (s) => s?.businessName || s?.storeName || '—';

/* ------------------------------------------------------------------ shared UI ------------------------------------ */
const GOOD = ['posted', 'approved', 'active', 'delivered', 'handed_over', 'completed', 'refunded', 'settled', 'yes', 'in_stock'];
const BAD = ['cancelled', 'rejected', 'failed', 'reversed', 'no'];
const WARN = ['draft', 'pending', 'awaiting_acceptance', 'return_requested', 'under_review', 'awaiting_return', 'placed', 'waiting', 'pickup_requested', 'pending_payment', 'payment_failed', 'scheduled'];
function Badge({ value, label }) {
  const v = String(value ?? '').toLowerCase();
  const tone = GOOD.includes(v) ? 'is-good' : BAD.includes(v) ? 'is-bad' : WARN.includes(v) ? 'is-warn' : 'is-info';
  return <span className={`fbb-badge ${tone}`}>{label ?? String(value ?? '—').replace(/_/g, ' ')}</span>;
}

const Btn = ({ primary, ghost, className = '', ...props }) => (
  <button type="button" className={`fbb-btn${primary ? ' is-primary' : ''}${ghost ? ' is-ghost' : ''} ${className}`.trim()} {...props} />
);

/** A stacked form field: label on top, control below, optional hint. */
const Field = ({ label, hint, span, children }) => (
  <label className={`fbb-field${span ? ` span-${span}` : ''}`}>
    <span className="fbb-field-label">{label}</span>
    {children}
    {hint && <span className="fbb-field-hint">{hint}</span>}
  </label>
);

/** Card header: title + short description on the left, an optional action on the right. */
const CardHead = ({ title, children, action }) => (
  <div className="fbb-card-head">
    <div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
    {action && <div className="fbb-card-action">{action}</div>}
  </div>
);

/**
 * Side panel that slides in over the page for forms and details, so opening one never pushes the list around or
 * leaves the admin wondering where it appeared. Esc, the ✕ or a click on the dimmed page closes it.
 */
export function Drawer({ title, subtitle, onClose, children, wide = false }) {
  const ref = React.useRef(null);
  useEffect(() => {
    // Esc closes only the top-most drawer, and never while a confirm dialog is open over it.
    const onKey = (e) => {
      if (e.key !== 'Escape' || document.querySelector('.feedback-backdrop')) return;
      const open = document.querySelectorAll('.fbb-drawer-backdrop');
      if (open[open.length - 1] === ref.current) onClose?.();
    };
    document.addEventListener('keydown', onKey);
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; };
  }, [onClose]);
  // Two-letter badge from the title, like the seller "View Detail" popup.
  const badge = (typeof title === 'string' ? title : 'FBB').replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || 'FB';
  return createPortal(
    <div ref={ref} className="fbb-ws fbb-drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className={`fbb-drawer${wide ? ' is-wide' : ''}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : 'Details'}>
        <header className="fbb-drawer-head">
          <span className="fbb-drawer-badge" aria-hidden="true">{badge}</span>
          <div className="fbb-drawer-titles"><h3>{title}</h3>{subtitle && <p>{subtitle}</p>}</div>
          <button type="button" className="fbb-drawer-close" aria-label="Close" onClick={onClose}>✕</button>
        </header>
        <div className="fbb-drawer-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * `expand(row)` returns the details or form for a row. With `onCloseExpand` it opens in a <Drawer> (titled by
 * `expandTitle(row)`); without it, as a full-width row under the table row.
 */
function Table({ columns, rows, empty = 'Nothing here.', expand, onCloseExpand, expandTitle }) {
  if (!rows?.length) return <p className="fbb-empty">{empty}</p>;
  let drawer = null;
  return (
    <div className="fbb-table-wrap">
      <table className="fbb-table">
        <thead><tr>{columns.map(([label], i) => <th key={typeof label === 'string' && label ? label : `c${i}`}>{label}</th>)}</tr></thead>
        <tbody>{rows.map((row, i) => {
          const extra = expand?.(row);
          if (extra && onCloseExpand) { drawer = <Drawer wide title={expandTitle?.(row) || 'Details'} onClose={onCloseExpand}>{extra}</Drawer>; }
          return (
            <React.Fragment key={row._id || row.id || i}>
              <tr className={extra && onCloseExpand ? 'is-open' : undefined}>{columns.map(([label, render], c) => <td key={typeof label === 'string' && label ? label : `c${c}`} className={label ? undefined : 'fbb-actions-cell'}>{render(row)}</td>)}</tr>
              {extra && !onCloseExpand && <tr className="fbb-expand-row"><td colSpan={columns.length}>{extra}</td></tr>}
            </React.Fragment>
          );
        })}</tbody>
      </table>
      {drawer}
    </div>
  );
}

const Segmented = ({ options, value, onChange }) => (
  <div className="fbb-seg" role="tablist">
    {options.map(([v, l]) => <button key={v} type="button" role="tab" aria-selected={value === v} className={value === v ? 'is-active' : ''} onClick={() => onChange(v)}>{l}</button>)}
  </div>
);

/** Load once per section; `error` holds the server's refusal (e.g. missing permission). */
function useLoad(path, deps = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    setError('');
    try { setData((await adminGet(path)).data); } catch (e) { setError(e.message || 'Could not load'); }
  }, [path]);
  useEffect(() => { reload(); }, [reload, ...deps]);
  return { data, error, reload };
}

function useAct() {
  const { triggerToast } = useAdmin();
  const [busy, setBusy] = useState(false);
  const act = useCallback(async (fn, after) => {
    setBusy(true);
    try { const res = await fn(); triggerToast?.(res?.message || 'Done'); await after?.(res); return res; }
    catch (e) { triggerToast?.(e.message || 'That did not work', { type: 'error' }); return null; }
    finally { setBusy(false); }
  }, [triggerToast]);
  // In-app dialogs (never the browser's confirm/prompt). confirmAct: Yes/No, then act. reasonAct: ask for text, then act with it.
  const ui = useFeedback();
  const confirmAct = useCallback(async (options, fn, after) => (await ui.ask({ confirmLabel: 'Yes, continue', ...options }) ? act(fn, after) : null), [ui, act]);
  const reasonAct = useCallback(async (options, fn, after) => {
    const { message, ...rest } = options;
    const value = await ui.collect(message, { inputLabel: 'Reason', required: true, ...rest });
    return typeof value === 'string' ? act(() => fn(value), after) : null;
  }, [ui, act]);
  return { busy, act, confirmAct, reasonAct };
}

const Refused = ({ error }) => error ? <p role="alert" className="fbb-error">{error}</p> : null;
const Loading = () => <p className="fbb-loading">Loading…</p>;
// Receipts post FBB charges, so posting is blocked until charges are on and a rate version exists.
function RatesMissing() {
  const { data } = useLoad('/fbb/overview');
  if (!data || data.receiptPostingReady !== false) return null;
  return <p role="status" className="fbb-warn">Receipts can&apos;t be posted yet: turn FBB charges on and set the rates under Charges &amp; billing first. Pickups can still be scheduled and collected.</p>;
}

/* ------------------------------------------------------------------ overview ------------------------------------- */
const FLOW = [
  ['Seller', 'Applies for FBB, gets approved, purchases an FBB Service Subscription, then adds FBB products and requests included stock pickups.', 'products'],
  ['Warehouse team', 'Schedules a Bulkimart rider or a driver under Pickups, and marks the stock collected.', 'pickups'],
  ['Warehouse team', 'Counts the delivery under Receiving, then verifies and posts it. Accepted units go on sale.', 'receiving'],
  ['Customer', 'Orders the product. The order appears under Orders → To fulfil (you also get a notification).', 'orders'],
  ['Warehouse team', 'Accepts, picks and packs the order, then sends it with a Bulkimart rider or Shiprocket.', 'orders'],
  ['Finance', 'Storage, packaging and fulfilment charges are booked and deducted from the seller’s earnings.', 'charges'],
];
const ROLES = [
  ['Seller', 'Seller app → Fulfilled by Bulkimart', 'After FBB approval and an active service subscription, adds FBB products, requests included stock pickups, sees stock, receipts and charges, and can pay charges in advance. Cannot change warehouse stock or mark stock shipped.'],
  ['Warehouse team', 'Admin with “manage_warehouse” (or Super Admin)', 'Products, Pickups, Receiving, Stock, Adjustments, Orders, Returns, Warehouses and Pilot sellers.'],
  ['Finance team', 'Admin with “manage_finance” (or Super Admin)', 'FBB Service Subscription plans and purchases (separate fees), and Charges & billing: rate versions, outstanding by seller, deductions, reversals.'],
  ['Rider / Shiprocket', 'Delivery app or courier', 'Picks the packed parcel up from the warehouse (not the seller’s shop) and delivers it.'],
];

function Overview({ go }) {
  const { data, error } = useLoad('/fbb/overview');
  if (error) return <Refused error={error} />;
  if (!data) return <Loading />;
  // Server switches are internal and not shown here; the admin sees only what is left to set up.
  const { ready, blockers = [] } = data.readiness || {};
  const stats = [
    ['Active warehouses', data.counts.warehouses, false, 'warehouses'], ['Pilot sellers', data.counts.pilotSellers ?? 0, false, 'pilot'],
    ['FBB products', data.counts.fbbProducts, false, 'products'], ['Orders to fulfil', data.counts.openOrders, true, 'orders'],
    ['Pickups to schedule', data.counts.pickupsToSchedule ?? 0, true, 'pickups'], ['Pickups scheduled', data.counts.pickupsScheduled ?? 0, false, 'pickups'],
    ['Stock on the way', data.counts.shipmentsOnTheWay ?? 0, true, 'receiving'], ['Receipts to post', data.counts.draftReceipts, true, 'receiving'], ['Adjustments to approve', data.counts.pendingAdjustments, true, 'adjustments'],
  ];
  return (
    <>
      <section>
        <div className={`fbb-setup${ready ? ' is-ready' : ''}`}>
          <span className="fbb-setup-icon" aria-hidden="true">{ready ? '✅' : '🛠️'}</span>
          <div style={{ flex: 1 }}>
            <h3>{ready ? 'FBB is ready' : 'Finish setting up FBB'}</h3>
            {ready
              ? <p style={{ marginBottom: 0 }}>Sellers added under Pilot sellers can choose Fulfilled by Bulkimart, send stock and sell from the warehouse.</p>
              : <ul className="fbb-setup-list">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>}
          </div>
        </div>
      </section>
      <section>
        <CardHead title="Today">Click a card to open that section.</CardHead>
        <div className="fbb-stats">
          {stats.map(([label, value, attention, target]) => (
            <button type="button" key={label} className={`fbb-stat${attention && value > 0 ? ' is-attention' : ''}`} onClick={() => go(target)}>
              <span className="fbb-stat-label">{label}</span>
              <span className="fbb-stat-value">{value ?? 0}</span>
            </button>
          ))}
        </div>
      </section>
      <section>
        <CardHead title="How FBB works">From the seller’s product to the customer’s door.</CardHead>
        <ol className="fbb-flow">
          {FLOW.map(([who, what, target], i) => (
            <li key={i}>
              <span className="fbb-flow-num">{i + 1}</span>
              <div><strong>{who}</strong><p>{what}</p></div>
              <Btn ghost onClick={() => go(target)}>Open</Btn>
            </li>
          ))}
        </ol>
      </section>
      <section>
        <CardHead title="Who does what">Each admin sees only the sections their permissions allow.</CardHead>
        <div className="fbb-roles">
          {ROLES.map(([role, where, does]) => (
            <div key={role} className="fbb-role">
              <strong>{role}</strong>
              <span className="fbb-role-where">{where}</span>
              <p>{does}</p>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

/* ------------------------------------------------------------------ products ------------------------------------- */
function Products() {
  const { data, error, reload } = useLoad('/fbb/products');
  const onTheWay = useLoad('/fbb/shipments?status=in_transit');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [seller, setSeller] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  const [draft, setDraft] = useState(null);
  const sellerOf = (p) => String(p.sellerId?._id || p.sellerId);
  const sellerLabel = (p) => p.sellerId?.businessName || p.sellerName || '—';
  const inStock = (p) => (p.warehouse?.sellable || 0) + (p.warehouse?.reserved || 0) > 0;
  // Per seller: how many FBB products, and how many still wait for their first stock.
  const sellers = useMemo(() => {
    const map = new Map();
    for (const p of data || []) {
      const id = sellerOf(p);
      const row = map.get(id) || { id, name: sellerLabel(p), total: 0, waiting: 0 };
      row.total += 1; if (!inStock(p)) row.waiting += 1;
      map.set(id, row);
    }
    return [...map.values()].sort((a, b) => b.waiting - a.waiting || a.name.localeCompare(b.name));
  }, [data]);
  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (data || []).filter((p) => {
      if (seller && sellerOf(p) !== seller) return false;
      if (filter === 'waiting' && inStock(p)) return false;
      if (filter === 'stocked' && !inStock(p)) return false;
      return !term || p.name?.toLowerCase().includes(term) || sellerLabel(p).toLowerCase().includes(term);
    });
  }, [data, q, filter, seller]);
  const waiting = (data || []).filter((p) => !inStock(p)).length;
  const pickedRows = (data || []).filter((p) => picked.has(String(p._id)));
  const pickedSeller = pickedRows[0] ? sellerOf(pickedRows[0]) : null;
  const toggle = (p) => setPicked((set) => {
    const next = new Set(set);
    const id = String(p._id);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  // Start counting: when a pickup carrying these products is on the way, count that pickup (so it is closed when
  // the receipt is posted); otherwise start an empty receipt for the chosen products.
  const count = (list) => {
    const ids = list.map((p) => String(p._id));
    const shipment = (onTheWay.data || []).find((s) => !s.receiptId && String(s.sellerId?._id || s.sellerId) === sellerOf(list[0])
      && s.lines.some((l) => ids.includes(String(l.productId))));
    setDraft(shipment ? draftFromShipment(shipment) : draftForProducts({ sellerId: sellerOf(list[0]), productIds: ids }));
  };
  const allVisiblePicked = rows.length > 0 && rows.every((p) => picked.has(String(p._id)));
  const canPickAll = seller !== '';
  return (
    <section>
      <CardHead title="FBB products">
        Every product a seller listed for Fulfilled by Bulkimart. Customers see it as out of stock until you count its delivery: only units the warehouse accepts can be ordered.
        Pick a seller to see what they have waiting, tick the products that arrived together and count them in one go.
      </CardHead>
      <Refused error={error} />
      {!data && !error ? <Loading /> : (
        <>
          {sellers.length > 1 && (
            <div className="fbb-seller-chips" role="group" aria-label="Filter by seller">
              <button type="button" className={`fbb-seller-chip${seller ? '' : ' is-active'}`} onClick={() => setSeller('')}>All sellers ({data.length})</button>
              {sellers.map((s) => (
                <button key={s.id} type="button" className={`fbb-seller-chip${seller === s.id ? ' is-active' : ''}`} onClick={() => { setSeller(s.id); setPicked(new Set()); }}>
                  {s.name} · {s.total}{s.waiting ? <> · <b>{s.waiting} waiting</b></> : ''}
                </button>
              ))}
            </div>
          )}
          <div className="fbb-toolbar">
            <input className="fbb-search" placeholder="Search product or seller" value={q} onChange={(e) => setQ(e.target.value)} />
            <Segmented value={filter} onChange={setFilter} options={[['all', 'All'], ['waiting', `Waiting for stock (${waiting})`], ['stocked', 'In warehouse']]} />
          </div>
          <Table rows={rows} empty={data?.length ? 'No product matches.' : 'No seller has listed an FBB product yet.'} columns={[
            [canPickAll ? <input type="checkbox" aria-label="Select all shown" checked={allVisiblePicked} onChange={() => setPicked(allVisiblePicked ? new Set() : new Set(rows.map((p) => String(p._id))))} /> : '',
              (p) => {
                const other = pickedSeller && pickedSeller !== sellerOf(p);
                return <span className="fbb-check-cell"><input type="checkbox" aria-label={`Select ${p.name}`} checked={picked.has(String(p._id))} disabled={other}
                  title={other ? 'One delivery comes from one seller. Clear the selection to pick another seller.' : undefined} onChange={() => toggle(p)} /></span>;
              }],
            ['Product', (p) => (
              <div className="fbb-product">
                {p.images?.[0] ? <img src={p.images[0]} alt="" /> : <span className="fbb-product-ph" aria-hidden="true">📦</span>}
                <div><strong>{p.name}</strong><span>{(p.variants || []).map((v) => v.name).filter(Boolean).join(', ') || 'Single variant'}</span></div>
              </div>
            )],
            ['Seller', (p) => sellerLabel(p)],
            ['Listing', (p) => (p.isDraft ? <Badge value="draft" label="Draft" />
              : p.status === 'approved' && p.isActive ? <><Badge value={inStock(p) ? 'approved' : 'waiting'} label={inStock(p) ? 'On sale' : 'Listed · out of stock'} />{!inStock(p) && <div className="fbb-sub">Can’t be ordered until counted</div>}</>
                : <Badge value={p.status} label={p.status === 'approved' ? 'Approved · hidden' : undefined} />)],
            ['Added to FBB', (p) => <>{when(p.fbb?.convertedAt || p.createdAt)}<div className="fbb-sub">{p.fbb?.fromMethod && p.fbb.fromMethod !== 'new_listing' ? `Moved from ${String(p.fbb.fromMethod).replace(/_/g, ' ')}` : 'New listing'}</div></>],
            ['In warehouse', (p) => (p.warehouse && (p.warehouse.sellable + p.warehouse.reserved + p.warehouse.quarantine + p.warehouse.damaged) > 0
              ? <div className="fbb-sub-stack"><span><strong>{p.warehouse.sellable}</strong> for sale</span>{p.warehouse.reserved > 0 && <span>{p.warehouse.reserved} reserved</span>}{p.warehouse.quarantine > 0 && <span>{p.warehouse.quarantine} to inspect</span>}{p.warehouse.damaged > 0 && <span>{p.warehouse.damaged} damaged</span>}</div>
              : p.onTheWay > 0 ? <Badge value="info" label={`On the way · ${p.onTheWay}`} /> : <Badge value="waiting" label="Waiting for stock" />)],
            ['', (p) => <Btn primary onClick={() => count([p])}>Count delivery</Btn>],
          ]} />
          {picked.size > 0 && (
            <div className="fbb-bulkbar" role="region" aria-label="Selected products">
              <span>{picked.size} product{picked.size === 1 ? '' : 's'} of {sellerLabel(pickedRows[0])} selected</span>
              <div className="fbb-row-actions">
                <Btn onClick={() => setPicked(new Set())}>Clear</Btn>
                <Btn primary onClick={() => count(pickedRows)}>Count delivery for {picked.size}</Btn>
              </div>
            </div>
          )}
        </>
      )}
      {draft && <ReceiptDrawer initial={draft} onClose={() => setDraft(null)} onSaved={async () => { setPicked(new Set()); await Promise.all([reload(), onTheWay.reload()]); }} />}
    </section>
  );
}

/* ------------------------------------------------------------------ warehouses ----------------------------------- */
const EMPTY_WAREHOUSE = { code: '', name: '', phone: '', shiprocketPickupLocation: '', isActive: true, address: { line1: '', line2: '', city: '', state: '', pincode: '', lat: '', lng: '' } };
function Warehouses() {
  const { data, error, reload } = useLoad('/fbb/warehouses');
  const { busy, act, confirmAct, reasonAct } = useAct();
  const [form, setForm] = useState(null);
  const set = (path, value) => setForm((f) => (path.startsWith('address.') ? { ...f, address: { ...f.address, [path.slice(8)]: value } } : { ...f, [path]: value }));
  const save = () => act(() => {
    const payload = { ...form, address: { ...form.address, lat: Number(form.address.lat), lng: Number(form.address.lng) } };
    return form._id ? adminPut(`/fbb/warehouses/${form._id}`, payload) : adminPost('/fbb/warehouses', payload);
  }, async () => { setForm(null); await reload(); });
  const field = (label, path, { type = 'text', span, hint, placeholder } = {}) => {
    const value = path.startsWith('address.') ? form.address[path.slice(8)] : form[path];
    return <Field label={label} span={span} hint={hint}><input type={type} value={value ?? ''} placeholder={placeholder} onChange={(e) => set(path, e.target.value)} disabled={busy} /></Field>;
  };
  return (
    <section>
      <CardHead title="Warehouses" action={!form && <Btn primary onClick={() => setForm(EMPTY_WAREHOUSE)}>+ Add warehouse</Btn>}>
        Where FBB stock is kept and orders ship from. FBB stays closed until at least one warehouse is active.
      </CardHead>
      <Refused error={error} />
      <Table rows={data || []} columns={[
        ['Code', (w) => <strong>{w.code}</strong>], ['Name', (w) => w.name], ['Address', (w) => [w.address?.line1, w.address?.city, w.address?.pincode].filter(Boolean).join(', ')],
        ['Shiprocket pickup', (w) => w.shiprocketPickupLocation || '—'], ['Status', (w) => <Badge value={w.isActive ? 'active' : 'cancelled'} label={w.isActive ? 'Active' : 'Inactive'} />],
        ['', (w) => <Btn onClick={() => setForm({ ...EMPTY_WAREHOUSE, ...w, address: { ...EMPTY_WAREHOUSE.address, ...w.address } })}>Edit</Btn>],
      ]} empty="No warehouse yet. FBB stays closed until one is active." />
      {form && (
        <Drawer title={form._id ? `Edit ${form.name || "warehouse"}` : "New warehouse"} onClose={() => setForm(null)}><div className="fbb-form-panel">
          
          <div className="fbb-form">
            {field('Code', 'code', { placeholder: 'IDR-01' })}{field('Name', 'name', { span: 2 })}
            {field('Phone', 'phone', { type: 'tel' })}{field('Shiprocket pickup location', 'shiprocketPickupLocation', { span: 2, hint: 'Exact pickup name in your Shiprocket account' })}
            {field('Address line 1', 'address.line1', { span: 2 })}{field('Address line 2', 'address.line2')}
            {field('City', 'address.city')}{field('State', 'address.state')}{field('Pincode', 'address.pincode')}
            {field('Latitude', 'address.lat', { type: 'number' })}{field('Longitude', 'address.lng', { type: 'number' })}
            <label className="fbb-check"><input type="checkbox" checked={form.isActive !== false} onChange={(e) => set('isActive', e.target.checked)} /> Active</label>
          </div>
          <div className="fbb-actions"><Btn primary disabled={busy} onClick={save}>Save warehouse</Btn><Btn onClick={() => setForm(null)}>Cancel</Btn></div>
        </div></Drawer>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ pilot sellers -------------------------------- */
function PilotSellers() {
  const { data, error, reload } = useLoad('/fbb/pilot-sellers');
  const { busy, act, confirmAct, reasonAct } = useAct();
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  const search = () => act(async () => { const res = await adminGet(`/fbb/pilot-sellers${qs({ q })}`); setFound(res.data.rows); return { message: `${res.data.rows.length} found` }; });
  // Each action asks for its own reason in a dialog (kept on the seller's record), so the buttons are never
  // silently disabled by an empty field somewhere else on the page.
  const change = (seller, enabled, kind) => {
    const name = seller.storeName || seller.businessName || 'this seller';
    const copy = {
      approve: { title: `Approve FBB for ${name}?`, message: 'The seller can then buy an FBB subscription and start sending stock.', confirmLabel: 'Approve application', placeholder: 'e.g. Documents checked, agreed on call' },
      reject: { title: `Reject the FBB application of ${name}?`, message: 'The seller sees that the application was not approved.', confirmLabel: 'Reject application', destructive: true, placeholder: 'e.g. Category not suitable for the warehouse' },
      revoke: { title: `Revoke FBB approval for ${name}?`, message: 'New FBB sales and stock stop. Orders already placed are still fulfilled and charged.', confirmLabel: 'Revoke approval', destructive: true, placeholder: 'e.g. Seller asked to leave FBB' },
    }[kind];
    return reasonAct({ ...copy, inputLabel: 'Reason (kept on the seller’s record)', minLength: 5, maxLength: 300 },
      (note) => adminPut(`/fbb/pilot-sellers/${seller._id}`, { enabled, note }), async () => { setFound(null); await reload(); });
  };
  const toggle = (s) => <Btn primary={!s.fbbPilot?.enabled} disabled={busy}
    onClick={() => change(s, !s.fbbPilot?.enabled, s.fbbPilot?.enabled ? 'revoke' : 'approve')}>{s.fbbPilot?.enabled ? 'Revoke approval' : 'Approve application'}</Btn>;
  const columns = [['Seller', (s) => <strong>{s.storeName || s.businessName}</strong>], ['Account', (s) => <Badge value={s.status} />], ['Application', (s) => <Badge value={s.applicationStatus || 'not_applied'} />],
    ['Subscription', (s) => <>{s.subscription?.planName || '—'}<div className="fbb-sub">{s.subscription?.state || 'none'}{s.subscription?.expiresAt ? ` · expires ${dayLabel(s.subscription.expiresAt)}` : ''}</div></>],
    ['Approval', (s) => <Badge value={s.fbbPilot?.enabled ? 'approved' : 'not approved'} label={s.fbbPilot?.enabled ? 'Approved' : 'Not approved'} />],
    ['Last change', (s) => (s.fbbPilot?.changedAt ? <>{when(s.fbbPilot.changedAt)}<div className="fbb-sub">{s.fbbPilot.note || ''}</div></> : '—')], ['', toggle]];
  return (
    <section>
      <CardHead title="FBB applications and subscriptions">
        {data?.allSellers ? 'FBB is open to every approved seller. Review subscription status here; existing stock, orders, charges and returns continue after expiry.'
          : 'Approve or reject FBB applications here. Approval makes the seller eligible; an active paid FBB subscription is still required for new products and stock pickups. Existing stock, orders, charges and returns continue after expiry.'}
      </CardHead>
      <Refused error={error} />
      <div className="fbb-form cols-2">
        <Field label="Add a seller" hint="Find a seller who has not applied yet and approve them directly.">
          <div className="fbb-input-group">
            <input placeholder="Search seller by name" value={q} onChange={(e) => setQ(e.target.value)} disabled={busy} onKeyDown={(e) => e.key === 'Enter' && q.trim().length >= 2 && search()} />
            <Btn disabled={busy || q.trim().length < 2} onClick={search}>Search</Btn>
          </div>
        </Field>
      </div>
      {found && <><h4 className="fbb-subhead">Search results</h4><Table rows={found} columns={columns} empty="No seller matches." /></>}
      {/* Sellers who chose FBB as their default delivery method at registration. Selecting FBB never grants it:
          approve them here once their seller account is approved (the same pilot switch). */}
      {!data?.allSellers && (data?.requested?.length > 0) && (
        <>
          <h4 className="fbb-subhead">FBB applications — review needed</h4>
          <Table rows={data.requested} columns={[columns[0], columns[1],
            ['Requested', (s) => (s.fbbRegistration?.requestedAt ? <>{when(s.fbbRegistration.requestedAt)}<div className="fbb-sub">{s.fbbRegistration.chargeVersionAccepted ? `Accepted charges v${s.fbbRegistration.chargeVersionAccepted}` : 'Accepted the FBB charges'}</div></> : '—')],
            ['Subscription', (s) => <>{s.subscription?.planName || '—'}<div className="fbb-sub">{s.subscription?.state || 'none'}</div></>],
            ['', (s) => (s.status === 'approved' ? <div className="fbb-row-actions">{toggle(s)}<Btn disabled={busy} onClick={() => change(s, false, 'reject')}>Reject application</Btn></div> : <span className="fbb-sub">Approve the seller account first</span>)]]} empty="" />
        </>
      )}
      <h4 className="fbb-subhead">Approved sellers</h4>
      <Table rows={data?.rows || []} columns={columns} empty="No seller is in the FBB pilot." />
    </section>
  );
}

/* ------------------------------------------------------------------ receiving ------------------------------------ */
const blankLine = (productId = '') => ({ productId, variantId: '', expectedQty: '', receivedQty: '', acceptedQty: '', damagedQty: '', rejectedQty: '', note: '' });
const QTY = [['expectedQty', 'Expected', 'As per invoice'], ['receivedQty', 'Received', 'Physically arrived'], ['acceptedQty', 'Accepted', 'Goes on sale'], ['damagedQty', 'Damaged', ''], ['rejectedQty', 'Rejected', '']];
const n = (v) => (v === '' || v == null ? null : Number(v));

/** Live check of one line: received = accepted + damaged + rejected; missing = expected − received. */
function LineCheck({ line }) {
  const [exp, rec, acc, dam, rej] = QTY.map(([k]) => n(line[k]));
  if (rec == null) return null;
  const split = (acc || 0) + (dam || 0) + (rej || 0);
  const missing = exp != null ? exp - rec : null;
  const ok = split === rec;
  return (
    <div className={`fbb-line-check${ok ? ' is-ok' : ' is-off'}`}>
      {ok ? '✓ Received matches accepted + damaged + rejected' : `Received is ${rec}, but accepted + damaged + rejected is ${split}`}
      {missing != null && missing > 0 && <span> · {missing} missing</span>}
      {missing != null && missing < 0 && <span> · {-missing} more than expected</span>}
    </div>
  );
}

/* Draft builders shared by Receiving, FBB products and Pickups. */
const draftFromShipment = (s) => ({
  key: key(), shipmentId: s._id, shipmentNo: s.shipmentNo, warehouseId: String(s.warehouseId?._id || s.warehouseId || ''), sellerId: String(s.sellerId?._id || s.sellerId),
  reference: [s.invoiceNo, s.trackingNo && `${s.courier ? `${s.courier} ` : ''}${s.trackingNo}`, s.pickupMode === 'bulkimart_pickup' && s.shipmentNo].filter(Boolean).join(' · ').slice(0, 100) || s.shipmentNo, notes: '',
  lines: s.lines.map((l) => ({ ...blankLine(String(l.productId)), variantId: String(l.variantId), expectedQty: String(l.qty) })),
});
const draftForProducts = ({ sellerId = '', productIds = [] } = {}) => ({
  key: key(), warehouseId: '', sellerId, reference: '', notes: '', lines: (productIds.length ? productIds : ['']).map((id) => blankLine(String(id))),
});

/**
 * "Count a delivery" form in a side panel. Opened from Receiving (a pickup on the way, or a new receipt), from FBB
 * products (one or several selected products) and from a pickup's details. Saving creates a draft receipt; the
 * server links it to the matching pickup on the way, and posting it marks that pickup received.
 */
function ReceiptDrawer({ initial, onClose, onSaved }) {
  const warehouses = useLoad('/fbb/warehouses');
  const products = useLoad('/fbb/products');
  const { busy, act } = useAct();
  const [draft, setDraft] = useState(initial);
  const activeWarehouses = (warehouses.data || []).filter((w) => w.isActive);
  useEffect(() => { // default to the first active warehouse
    if (!draft.warehouseId && warehouses.data) setDraft((d) => ({ ...d, warehouseId: (warehouses.data || []).find((w) => w.isActive)?._id || '' }));
  }, [warehouses.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { // a product with a single variant needs no variant choice
    if (!products.data) return;
    setDraft((d) => ({ ...d, lines: d.lines.map((l) => {
      if (!l.productId || l.variantId) return l;
      const p = products.data.find((x) => String(x._id) === l.productId);
      return p?.variants?.length === 1 ? { ...l, variantId: String(p.variants[0]._id) } : l;
    }) }));
  }, [products.data]);
  const sellers = useMemo(() => {
    const map = new Map();
    for (const p of products.data || []) map.set(String(p.sellerId?._id || p.sellerId), p.sellerId?.businessName || p.sellerName || String(p.sellerId?._id || p.sellerId));
    return [...map];
  }, [products.data]);
  const sellerProducts = (products.data || []).filter((p) => String(p.sellerId?._id || p.sellerId) === draft?.sellerId);
  const setLine = (i, k, v) => setDraft((d) => ({ ...d, lines: d.lines.map((l, j) => (j === i ? { ...l, [k]: v, ...(k === 'productId' ? { variantId: '' } : {}) } : l)) }));
  const num = (v) => (v === '' ? undefined : Number(v));
  const save = () => act(() => adminPost('/fbb/receipts', {
    idempotencyKey: draft.key, warehouseId: draft.warehouseId, sellerId: draft.sellerId, reference: draft.reference, notes: draft.notes,
    ...(draft.shipmentId ? { shipmentId: draft.shipmentId } : {}),
    lines: draft.lines.map((l) => ({ productId: l.productId, variantId: l.variantId, expectedQty: num(l.expectedQty), receivedQty: num(l.receivedQty), acceptedQty: num(l.acceptedQty), damagedQty: num(l.damagedQty), rejectedQty: num(l.rejectedQty), note: l.note })),
  }), async () => { await onSaved?.(); onClose(); });
  const linesReady = draft?.lines.every((l) => l.productId && l.variantId && l.receivedQty !== '');
  return (
    <Drawer wide onClose={onClose} title={draft.shipmentNo ? `Count pickup ${draft.shipmentNo}` : 'Count a delivery'}
      subtitle="Record what arrived and save it as a draft. Then open Receiving → Receipts and click “Verify & post” to put the accepted units on sale.">
      <Refused error={warehouses.error || products.error} />
        <div className="fbb-form-panel">
          {draft.shipmentNo && <p className="fbb-ok" style={{ marginBottom: 14 }}>Counting seller shipment <strong>{draft.shipmentNo}</strong>. Expected quantities are what the seller said they sent; enter what actually arrived.</p>}
          <h4>1. Delivery details</h4>
          <div className="fbb-form">
            <Field label="Warehouse">
              <select value={draft.warehouseId} onChange={(e) => setDraft({ ...draft, warehouseId: e.target.value })}>
                <option value="">Choose…</option>{activeWarehouses.map((w) => <option key={w._id} value={w._id}>{w.name}</option>)}
              </select>
            </Field>
            <Field label="Seller" hint={!sellers.length ? 'No seller has an FBB product yet' : undefined}>
              <select value={draft.sellerId} onChange={(e) => setDraft({ ...draft, sellerId: e.target.value, lines: [blankLine()] })}>
                <option value="">Choose…</option>{sellers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </Field>
            <Field label="Reference" hint="Invoice or challan number">
              <input value={draft.reference} onChange={(e) => setDraft({ ...draft, reference: e.target.value })} placeholder="INV-1042" />
            </Field>
          </div>
  
          <h4>2. Items received</h4>
          {!draft.sellerId && <p className="fbb-muted">Choose the seller first to see their FBB products.</p>}
          <div className="fbb-lines">
            {draft.lines.map((l, i) => {
              const product = sellerProducts.find((p) => String(p._id) === l.productId);
              return (
                <div key={i} className="fbb-line">
                  <div className="fbb-line-head">
                    <span className="fbb-line-num">Item {i + 1}</span>
                    {draft.lines.length > 1 && <Btn ghost onClick={() => setDraft({ ...draft, lines: draft.lines.filter((_, j) => j !== i) })}>Remove</Btn>}
                  </div>
                  <div className="fbb-form cols-2">
                    <Field label="Product">
                      <select value={l.productId} disabled={!draft.sellerId} onChange={(e) => setLine(i, 'productId', e.target.value)}>
                        <option value="">Choose…</option>{sellerProducts.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                      </select>
                    </Field>
                    <Field label="Variant">
                      <select value={l.variantId} disabled={!product} onChange={(e) => setLine(i, 'variantId', e.target.value)}>
                        <option value="">Choose…</option>{(product?.variants || []).map((v) => <option key={v._id} value={v._id}>{v.name}</option>)}
                      </select>
                    </Field>
                  </div>
                  <div className="fbb-qty-grid">
                    {QTY.map(([k, label, hint]) => (
                      <Field key={k} label={label} hint={hint}><input type="number" min="0" step="1" inputMode="numeric" value={l[k]} onChange={(e) => setLine(i, k, e.target.value)} /></Field>
                    ))}
                  </div>
                  <LineCheck line={l} />
                  <Field label="Note for this item (optional)"><input value={l.note} onChange={(e) => setLine(i, 'note', e.target.value)} placeholder="e.g. 2 boxes crushed" /></Field>
                </div>
              );
            })}
          </div>
          <Btn ghost className="fbb-add-line" disabled={!draft.sellerId} onClick={() => setDraft({ ...draft, lines: [...draft.lines, blankLine()] })}>+ Add another item</Btn>
  
          <h4>3. Notes</h4>
          <Field label="Notes for the whole delivery (optional)"><textarea value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} /></Field>
          <div className="fbb-actions">
            <Btn primary disabled={busy || !draft.warehouseId || !draft.sellerId || !linesReady} onClick={save}>Save draft</Btn>
            <Btn onClick={onClose}>Discard</Btn>
            {!linesReady && draft.sellerId && <span className="fbb-muted">Fill product, variant and received for every item.</span>}
          </div>
        </div>
    </Drawer>
  );
}

function Receiving() {
  const receipts = useLoad('/fbb/receipts?limit=50');
  const shipments = useLoad('/fbb/shipments?status=in_transit');
  const { busy, confirmAct } = useAct();
  const [draft, setDraft] = useState(null); // initial values of the receipt drawer, or null when closed
  const post = (r) => confirmAct({ title: `Post receipt ${r.receiptNo}?`, message: `Accepted units go on sale${r.storageCharged ? '' : ' and storage is charged'}. A posted receipt cannot be edited.`, confirmLabel: 'Verify & post' },
    () => adminPost(`/fbb/receipts/${r._id}/post`), async () => { await Promise.all([receipts.reload(), shipments.reload()]); });
  const cancel = (r) => confirmAct({ title: `Cancel draft ${r.receiptNo}?`, message: 'The counted quantities are discarded. A linked seller shipment goes back to “on the way”.', confirmLabel: 'Cancel draft', cancelLabel: 'Keep draft', destructive: true }, () => adminPost(`/fbb/receipts/${r._id}/cancel`), async () => { await Promise.all([receipts.reload(), shipments.reload()]); });
  const units = (s) => s.lines.reduce((n, l) => n + l.qty, 0);
  const reloadAll = async () => { await Promise.all([receipts.reload(), shipments.reload()]); };

  return (
    <>
      <RatesMissing />
      <section>
        <CardHead title="Stock on the way">Collected Bulkimart pickups (and older seller shipments). When the boxes arrive, click “Count this delivery”: the seller, warehouse and expected quantities are filled in. The pickup is received only when that receipt is posted.</CardHead>
        <Refused error={shipments.error} />
        <Table rows={shipments.data || []} empty="Nothing on the way. A pickup shows here once it is marked collected under Pickups." columns={[
          ['Shipment', (s) => <><strong>{s.shipmentNo}</strong><div className="fbb-sub">sent {when(s.createdAt)}</div></>],
          ['Seller', (s) => sellerName(s.sellerId)], ['To', (s) => s.warehouseId?.name || '—'],
          ['Items', (s) => <>{s.lines.map((l, i) => <div key={i}>{l.qty} × {l.productName}{l.variantName && l.variantName !== 'Default' ? ` (${l.variantName})` : ''}</div>)}<div className="fbb-sub">{units(s)} units</div></>],
          ['Brought by', (s) => (s.pickupMode === 'bulkimart_pickup'
            ? <>{s.pickupDispatch?.method === 'courier' ? s.pickupDispatch.courierName : s.pickupDispatch?.driverName || 'Bulkimart pickup'}{s.pickupDispatch?.awbNumber && <div className="fbb-sub">AWB {s.pickupDispatch.awbNumber}</div>}<div className="fbb-sub">collected {when(s.pickedUpAt)}</div></>
            : <>{s.courier || '—'}{s.trackingNo && <div className="fbb-sub">{s.trackingNo}</div>}<div className="fbb-sub">seller’s own courier (older shipment)</div></>)],
          ['Invoice / note', (s) => <>{s.invoiceNo || '—'}{s.expectedBy && <div className="fbb-sub">expected {new Date(s.expectedBy).toLocaleDateString('en-IN')}</div>}{s.note && <div className="fbb-sub">{s.note}</div>}</>],
          ['', (s) => (s.receiptId
            ? <Badge value="draft" label={`Counting · ${s.receiptId.receiptNo || 'draft'}`} />
            : <Btn primary onClick={() => setDraft(draftFromShipment(s))}>Count this delivery</Btn>)],
        ]} />
      </section>
      <section>
        <CardHead title="Count a delivery" action={<Btn primary onClick={() => setDraft(draftForProducts())}>+ New receipt</Btn>}>
          When a seller’s stock arrives, record what came in. Save it as a draft, check it, then post it. Only accepted units go on sale and are charged storage.
        </CardHead>
        {draft && <ReceiptDrawer initial={draft} onClose={() => setDraft(null)} onSaved={reloadAll} />}
      </section>
      <section>
        <CardHead title="Receipts">Drafts need “Verify & post” before the stock goes on sale.</CardHead>
        <Refused error={receipts.error} />
        <Table rows={receipts.data?.rows || []} columns={[
          ['Receipt', (r) => <><strong>{r.receiptNo}</strong><div className="fbb-sub">{r.reference || ''}</div></>],
          ['Seller', (r) => sellerName(r.sellerId)], ['Status', (r) => <Badge value={r.status} />],
          ['Items', (r) => r.lines.map((l) => (
            <div key={l._id} className="fbb-receipt-line">
              <span>{l.productName}{l.variantName ? ` (${l.variantName})` : ''}</span>
              <span className="fbb-sub">exp {l.expectedQty ?? '—'} · rec {l.receivedQty} · <b>acc {l.acceptedQty}</b> · dmg {l.damagedQty} · rej {l.rejectedQty}{l.missingQty ? ` · missing ${l.missingQty}` : ''}</span>
            </div>
          ))],
          ['Posted', (r) => when(r.postedAt)],
          ['', (r) => r.status === 'draft' && <div className="fbb-row-actions"><Btn primary disabled={busy} onClick={() => post(r)}>Verify & post</Btn><Btn disabled={busy} onClick={() => cancel(r)}>Cancel</Btn></div>],
        ]} empty="No receipts yet." />
      </section>
    </>
  );
}

/* ------------------------------------------------------------------ stock ---------------------------------------- */
function Stock() {
  const stock = useLoad('/fbb/stock?limit=100');
  const movements = useLoad('/fbb/movements?limit=50');
  const recon = useLoad('/fbb/reconciliation');
  const { busy, act, confirmAct, reasonAct } = useAct();
  const mismatches = (Array.isArray(recon.data) ? recon.data : recon.data?.rows || []).filter((r) => !r.matches);
  return (
    <>
      <section>
        <CardHead title="Warehouse stock">
          Parcels the courier brings back (RTO) wait under “To inspect” until inspected in Orders → Returned — to inspect.
        </CardHead>
        <Refused error={stock.error} />
        <Table rows={stock.data?.rows || []} columns={[
          ['Product', (r) => <><strong>{r.productId?.name}</strong><div className="fbb-sub">{r.variantName || ''}</div></>], ['Seller', (r) => sellerName(r.sellerId)], ['Warehouse', (r) => r.warehouseId?.name || '—'],
          ['For sale', (r) => <strong>{r.sellable}</strong>], ['Reserved', (r) => r.reserved], ['To inspect', (r) => r.quarantine || 0], ['Damaged', (r) => r.damaged],
        ]} empty="No stock yet. Post a receipt under Receiving to add stock." />
      </section>
      <section>
        <CardHead title="Listing vs warehouse check">
          The listing’s stock must equal the warehouse’s for-sale units. A mismatch can be re-derived from the warehouse (the warehouse is the source of truth).
        </CardHead>
        <Refused error={recon.error} />
        <Table rows={mismatches} columns={[
          ['Product', (r) => r.productName], ['Variant', (r) => r.variantName], ['Listing shows', (r) => r.mirrorStock], ['Warehouse for sale', (r) => r.warehouseSellable],
          ['', (r) => <Btn disabled={busy} onClick={() => act(() => adminPost(`/fbb/reconciliation/${r.productId}/resync`), recon.reload)}>Re-derive</Btn>],
        ]} empty="✓ Everything matches." />
      </section>
      <section>
        <CardHead title="Recent movements" />
        <Refused error={movements.error} />
        <Table rows={movements.data?.rows || []} columns={[
          ['When', (m) => when(m.createdAt)], ['Product', (m) => m.productId?.name || String(m.productId)], ['Reason', (m) => String(m.reason || '').replace(/_/g, ' ')], ['Bucket', (m) => m.bucket || '—'],
          ['Change', (m) => { const d = m.quantityDelta ?? m.delta ?? m.qty; return <span className={Number(d) < 0 ? 'fbb-neg' : 'fbb-pos'}>{Number(d) > 0 ? `+${d}` : d}</span>; }],
          ['Reference', (m) => [m.referenceType, m.referenceId].filter(Boolean).join(' ') || '—'],
        ]} empty="No movements yet." />
      </section>
    </>
  );
}

/* ------------------------------------------------------------------ adjustments ---------------------------------- */
function Adjustments() {
  const list = useLoad('/fbb/adjustments');
  const stock = useLoad('/fbb/stock?limit=100');
  const { busy, act, confirmAct, reasonAct } = useAct();
  const [form, setForm] = useState({ row: '', bucket: 'sellable', delta: '', reason: '' });
  const rows = stock.data?.rows || [];
  const chosen = rows.find((r) => r._id === form.row);
  const request = () => act(() => adminPost('/fbb/adjustments', {
    warehouseId: chosen.warehouseId?._id || chosen.warehouseId, productId: chosen.productId?._id || chosen.productId, variantId: chosen.variantId,
    bucket: form.bucket, delta: Number(form.delta), reason: form.reason,
  }), async () => { setForm({ row: '', bucket: 'sellable', delta: '', reason: '' }); await list.reload(); });
  const decide = (a, approve) => {
    reasonAct({ title: approve ? 'Approve adjustment?' : 'Reject adjustment?', message: approve ? 'Stock changes as soon as you approve.' : 'Why is it rejected?', inputLabel: approve ? 'Approval note' : 'Reason',
      required: !approve, confirmLabel: approve ? 'Approve' : 'Reject', destructive: !approve }, (note) => adminPost(`/fbb/adjustments/${a._id}/decision`, { approve, note }), list.reload);
  };
  return (
    <>
      <section>
        <CardHead title="Request an adjustment">
          For counted differences only. Every adjustment needs a reason and approval by a different admin; nothing changes until it is approved.
        </CardHead>
        <Refused error={stock.error} />
        <div className="fbb-form">
          <Field label="Stock line" span={3}>
            <select value={form.row} onChange={(e) => setForm({ ...form, row: e.target.value })}>
              <option value="">Choose…</option>{rows.map((r) => <option key={r._id} value={r._id}>{r.productId?.name} {r.variantName ? `(${r.variantName})` : ''} — {r.warehouseId?.name}: {r.sellable} for sale, {r.damaged} damaged</option>)}
            </select>
          </Field>
          <Field label="Bucket"><select value={form.bucket} onChange={(e) => setForm({ ...form, bucket: e.target.value })}><option value="sellable">For sale</option><option value="damaged">Damaged</option></select></Field>
          <Field label="Change" hint="Use − to remove, e.g. -2"><input type="number" step="1" value={form.delta} onChange={(e) => setForm({ ...form, delta: e.target.value })} /></Field>
          <Field label="Reason" hint="At least 5 characters"><input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. Cycle count 28 Nov" /></Field>
        </div>
        <div className="fbb-actions"><Btn primary disabled={busy || !chosen || !Number(form.delta) || form.reason.trim().length < 5} onClick={request}>Request adjustment</Btn></div>
      </section>
      <section>
        <CardHead title="Adjustments" />
        <Refused error={list.error} />
        <Table rows={list.data || []} columns={[
          ['When', (a) => when(a.createdAt)], ['Product', (a) => a.productId?.name], ['Seller', (a) => sellerName(a.sellerId)], ['Bucket', (a) => a.bucket],
          ['Change', (a) => <span className={a.delta < 0 ? 'fbb-neg' : 'fbb-pos'}>{a.delta > 0 ? `+${a.delta}` : a.delta}</span>],
          ['Reason', (a) => a.reason], ['Status', (a) => <Badge value={a.status} />],
          ['', (a) => a.status === 'pending' && <div className="fbb-row-actions"><Btn primary disabled={busy} onClick={() => decide(a, true)}>Approve</Btn><Btn disabled={busy} onClick={() => decide(a, false)}>Reject</Btn></div>],
        ]} empty="No adjustments." />
      </section>
    </>
  );
}

/* ------------------------------------------------------------------ orders --------------------------------------- */
const FBB_STAGE = { awaiting_acceptance: 'Waiting for acceptance', accepted: 'Accepted', picking: 'Picking', packed: 'Packed', handed_over: 'Handed over' };
function DeliveryChoice({ order, onDone }) {
  const { data, error, reload } = useLoad(`/fbb/orders/${order._id}/fulfillment-options`);
  const { busy, act, confirmAct, reasonAct } = useAct();
  const [rider, setRider] = useState('');
  const [pkg, setPkg] = useState({ length: '', breadth: '', height: '' });
  useEffect(() => { const s = data?.shiprocket?.suggestedPackage; if (s) setPkg({ length: String(s.length), breadth: String(s.breadth), height: String(s.height) }); }, [data]);
  if (error) return <Refused error={error} />;
  if (!data) return <p className="fbb-muted">Checking delivery options…</p>;
  const riders = (data.manual?.riders || []).filter((r) => r.online);
  return (
    <div className="fbb-panel">
      <div className="fbb-panel-row">Pickup from: <strong>{[data.pickup?.name, data.pickup?.address, data.pickup?.city, data.pickup?.pincode].filter(Boolean).join(', ')}</strong></div>
      <div className="fbb-choice-grid">
        <div className="fbb-choice">
          <strong>🛵 Bulkimart rider</strong>
          {!data.manual?.available && <p className="fbb-muted">{data.manual?.reason}</p>}
          {riders.length > 0 && <select value={rider} onChange={(e) => setRider(e.target.value)}><option value="">Any eligible rider (broadcast)</option>{riders.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}
          <Btn primary disabled={busy || !data.manual?.available}
            onClick={() => confirmAct({ title: 'Send with a Bulkimart rider?', message: rider ? `${riders.find((x) => x.id === rider)?.name || 'The chosen rider'} picks the parcel up from the warehouse.` : 'Every eligible rider is offered this pickup from the warehouse.', confirmLabel: 'Send rider' }, () => adminPost(`/fbb/orders/${order._id}/fulfillment/manual`, rider ? { riderId: rider } : {}), onDone)}>Use rider</Btn>
        </div>
        <div className="fbb-choice">
          <strong>🚚 Shiprocket</strong>
          <p className="fbb-muted">{data.shiprocket?.quote ? `Estimated freight ${money(data.shiprocket.quote.courierCharge)}` : data.shiprocket?.reason || ''}</p>
          <div className="fbb-qty-grid cols-3">
            {['length', 'breadth', 'height'].map((k) => <Field key={k} label={`${k[0].toUpperCase()}${k.slice(1)} (cm)`}><input type="number" min="1" value={pkg[k]} onChange={(e) => setPkg({ ...pkg, [k]: e.target.value })} /></Field>)}
          </div>
          <div className="fbb-row-actions">
            <Btn primary disabled={busy || !data.shiprocket?.available || !data.shiprocket?.quote || !pkg.length || !pkg.breadth || !pkg.height}
              onClick={() => confirmAct({ title: 'Book Shiprocket?', message: `Shiprocket collects the parcel from the warehouse. Estimated freight ${money(data.shiprocket.quote.courierCharge)}.`, confirmLabel: 'Book Shiprocket' },
                () => adminPost(`/fbb/orders/${order._id}/fulfillment/shiprocket`, { confirm: true, package: { length: Number(pkg.length), breadth: Number(pkg.breadth), height: Number(pkg.height) }, quotedCourierCharge: data.shiprocket.quote.courierCharge }), onDone)}>Book Shiprocket</Btn>
            <Btn onClick={reload}>Refresh</Btn>
          </div>
        </div>
      </div>
    </div>
  );
}

/** An RTO parcel back at the warehouse: split each line into back-on-sale and damaged units (once). */
function Inspect({ order, onDone }) {
  const lines = order.fbb?.returnInspection?.lines || [];
  const [sellable, setSellable] = useState(() => lines.map(() => ''));
  const [note, setNote] = useState('');
  const { busy, act, confirmAct, reasonAct } = useAct();
  const name = (l) => {
    const item = order.items.find((i) => String(i.productId) === String(l.productId) && String(i.variantId) === String(l.variantId));
    return item ? `${item.name}${item.variantName ? ` (${item.variantName})` : ''}` : 'Item';
  };
  const parsed = lines.map((l, i) => (sellable[i] === '' ? null : Number(sellable[i])));
  const valid = parsed.every((v, i) => Number.isInteger(v) && v >= 0 && v <= lines[i].qty);
  const submit = () => confirmAct({ title: 'Record this inspection?', message: 'Units marked resellable go back on sale; the rest go to the damaged bucket. This cannot be repeated.', confirmLabel: 'Record inspection' },
    () => adminPost(`/fbb/orders/${order._id}/inspect`, { note, lines: lines.map((l, i) => ({ productId: l.productId, variantId: l.variantId, sellableQty: parsed[i], damagedQty: l.qty - parsed[i] })) }), onDone);
  return (
    <div className="fbb-panel">
      <h4>Inspect returned parcel</h4>
      <div className="fbb-form">
        {lines.map((l, i) => (
          <Field key={i} label={`${name(l)} — ${l.qty} back`} hint={Number.isInteger(parsed[i]) && parsed[i] <= l.qty ? `${l.qty - parsed[i]} go to damaged` : 'How many can be sold again?'}>
            <input type="number" min="0" max={l.qty} value={sellable[i]} placeholder="Resellable" onChange={(e) => setSellable(sellable.map((v, j) => (j === i ? e.target.value : v)))} />
          </Field>
        ))}
        <Field label="Note (optional)"><input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      <div className="fbb-actions"><Btn primary disabled={busy || !valid} onClick={submit}>Record inspection</Btn></div>
    </div>
  );
}

// Which bulk action fits an FBB order now (the server checks again for each order).
const LABEL_DONE = ['cancelled', 'delivered', 'returned'];
const BULK_CAN = {
  accept: (o) => o.fbb?.status === 'awaiting_acceptance',
  pick: (o) => o.status === 'confirmed' && o.fbb?.status === 'accepted',
  pack: (o) => o.status === 'preparing' && o.fbb?.status === 'picking',
  handoff: (o) => o.status === 'preparing' && o.fbb?.status === 'packed' && Boolean(o.shiprocket?.awb),
  labels: (o) => Boolean(o.shiprocket?.awb) && !LABEL_DONE.includes(o.status),
};
const bulkSelectableFbb = (o) => Object.values(BULK_CAN).some((can) => can(o));
const BULK_STEP_TEXT = {
  pick: { verb: 'Start picking', done: 'moved to picking', message: 'Each order is checked on its own; orders that are not accepted yet are skipped and listed afterwards.' },
  pack: { verb: 'Mark packed', done: 'marked packed', message: 'The packaging charge is booked for each order now. Orders not being picked are skipped and listed afterwards.' },
  handoff: { verb: 'Courier collected', done: 'handed to the courier', message: 'Only when the courier has actually taken these parcels. Stock leaves the warehouse and the fulfilment charge is booked for each.' },
};

function Orders() {
  const ui = useFeedback();
  const { triggerToast } = useAdmin();
  const [stage, setStage] = useState('open');
  const [sellerId, setSellerId] = useState('');
  const { data, error, reload } = useLoad(`/fbb/orders${qs({ stage, sellerId: sellerId || undefined, limit: 50 })}`, [stage, sellerId]);
  const { busy, act, confirmAct, reasonAct } = useAct();
  const [bulkBusy, setBulkBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkResult, setBulkResult] = useState(null);
  const [choosing, setChoosing] = useState(null);

  const rows = data?.rows || [];
  const sellers = data?.sellers || [];
  const selectedSeller = sellers.find((s) => String(s._id) === String(sellerId));
  const isOpenStage = stage === 'open';
  const awaitingRows = useMemo(() => (isOpenStage ? rows.filter(BULK_CAN.accept) : []), [isOpenStage, rows]);
  const awaitingTotal = Number(data?.awaitingAcceptanceCount ?? awaitingRows.length);
  // Any order that at least one bulk action applies to can be ticked; each button counts only the ticked orders it fits.
  const selectableRows = useMemo(() => rows.filter(bulkSelectableFbb), [rows]);
  const selectedRows = rows.filter((o) => selectedIds.includes(o._id));
  const eligible = (kind) => selectedRows.filter(BULK_CAN[kind]);
  const allShownSelected = selectableRows.length > 0 && selectableRows.every((o) => selectedIds.includes(o._id));

  useEffect(() => {
    setSelectedIds((ids) => ids.filter((id) => selectableRows.some((o) => o._id === id)));
  }, [selectableRows]);
  useEffect(() => { setSelectedIds([]); setBulkResult(null); }, [stage, sellerId]);

  const toggleOne = (id) => setSelectedIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const toggleAllShown = () => setSelectedIds(
    allShownSelected
      ? selectedIds.filter((id) => !selectableRows.some((o) => o._id === id))
      : [...new Set([...selectedIds, ...selectableRows.map((o) => o._id)])],
  );

  // Start picking / mark packed / courier collected for every ticked order that is at that stage.
  const runBulkStep = async (kind) => {
    const list = eligible(kind);
    if (!list.length) return;
    const meta = BULK_STEP_TEXT[kind];
    const okToGo = await ui.ask({ title: `${meta.verb} ${list.length} FBB order${list.length === 1 ? '' : 's'}?`, message: meta.message, confirmLabel: meta.verb, cancelLabel: 'Cancel' });
    if (!okToGo) return;
    setBulkBusy(true); setBulkResult(null);
    try {
      const res = await adminPost('/fbb/orders/bulk-step', { action: kind, orderIds: list.map((o) => o._id) });
      setBulkResult({ ...res.data, title: meta.done });
      triggerToast?.(res.message || 'Done');
      setSelectedIds([]);
      await reload();
    } catch (e) {
      triggerToast?.(e.message || 'Could not update the orders', { type: 'error' });
    } finally { setBulkBusy(false); }
  };

  // One Shiprocket PDF with the labels of every ticked order that has a booked shipment. Changes nothing.
  const runLabels = async () => {
    const list = eligible('labels');
    if (!list.length) return;
    setBulkBusy(true); setBulkResult(null);
    try {
      const res = await adminPost('/fbb/orders/labels', { orderIds: list.map((o) => o._id) });
      const d = res.data || {};
      setBulkResult({ requested: list.length, succeeded: d.included || [], failed: d.skipped || [], files: d.files || [], title: 'in the label file' });
      if (d.files?.[0]?.url) window.open(d.files[0].url, '_blank', 'noopener');
      triggerToast?.(res.message || 'Labels ready');
    } catch (e) {
      triggerToast?.(e.message || 'Could not create the labels', { type: 'error' });
    } finally { setBulkBusy(false); }
  };

  const runBulkAccept = async ({ allAwaiting = false } = {}) => {
    const acceptIds = eligible('accept').map((o) => o._id);
    const count = allAwaiting ? awaitingTotal : acceptIds.length;
    if (!count) return;
    const scopeText = selectedSeller ? ` for ${selectedSeller.name}` : '';
    const okToGo = await ui.ask({
      title: allAwaiting ? `Accept all ${count} awaiting FBB order${count === 1 ? '' : 's'}${scopeText}?` : `Accept ${count} selected FBB order${count === 1 ? '' : 's'}?`,
      message: 'Each order is checked individually (for example, online payment must be verified). Ineligible orders are skipped and listed afterwards. Nothing is picked, packed or shipped yet.',
      confirmLabel: allAwaiting ? 'Accept all' : 'Accept selected',
      cancelLabel: 'Cancel',
    });
    if (!okToGo) return;

    setBulkBusy(true);
    setBulkResult(null);
    try {
      const combined = { requested: 0, succeeded: [], failed: [] };
      let afterId = null;
      let rounds = 0;
      do {
        const payload = allAwaiting
          ? { allAwaiting: true, ...(sellerId ? { sellerId } : {}), ...(afterId ? { afterId } : {}) }
          : { orderIds: acceptIds };
        const res = await adminPost('/fbb/orders/bulk-accept', payload);
        const d = res?.data || {};
        combined.requested += Number(d.requested) || 0;
        if (Array.isArray(d.succeeded)) combined.succeeded.push(...d.succeeded);
        if (Array.isArray(d.failed)) combined.failed.push(...d.failed);
        afterId = d.hasMore ? d.lastId : null;
        rounds += 1;
      } while (allAwaiting && afterId && rounds < 20);

      setBulkResult(combined);
      const msg = combined.requested === 0
        ? 'No awaiting FBB orders to accept.'
        : `${combined.succeeded.length} of ${combined.requested} FBB order${combined.requested === 1 ? '' : 's'} accepted${combined.failed.length ? `; ${combined.failed.length} not changed` : ''}.`;
      triggerToast?.(msg);
      setSelectedIds([]);
      await reload();
    } catch (e) {
      triggerToast?.(e.message || 'Could not bulk-accept orders', { type: 'error' });
    } finally {
      setBulkBusy(false);
    }
  };

  const anyBusy = busy || bulkBusy;
  const step = (o, path, confirm) => (confirm ? confirmAct(confirm, () => adminPost(`/fbb/orders/${o._id}/${path}`), reload) : act(() => adminPost(`/fbb/orders/${o._id}/${path}`), reload));
  const cancel = (o) => reasonAct({ title: `Cancel order ${o.orderNo}?`, message: 'The customer is refunded per the usual rules and the stock goes back on sale.', confirmLabel: 'Cancel order', cancelLabel: 'Keep order', destructive: true },
    (reason) => adminPost(`/fbb/orders/${o._id}/cancel`, { reason }), reload);
  const actions = (o) => {
    const s = o.fbb?.status;
    return (
      <div className="fbb-row-actions">
        {s === 'awaiting_acceptance' && <Btn primary disabled={anyBusy} onClick={() => step(o, 'accept')}>Accept</Btn>}
        {s === 'accepted' && <Btn primary disabled={anyBusy} onClick={() => step(o, 'pick')}>Start picking</Btn>}
        {s === 'picking' && <Btn primary disabled={anyBusy} onClick={() => step(o, 'pack', { title: `Mark ${o.orderNo} packed?`, message: 'The packaging charge is booked now.', confirmLabel: 'Mark packed' })}>Mark packed</Btn>}
        {s === 'packed' && o.status === 'preparing' && !o.deliveryPartnerId && !o.shiprocket?.awb && <Btn primary disabled={anyBusy} onClick={() => setChoosing(choosing === o._id ? null : o._id)}>{choosing === o._id ? 'Close' : 'Choose delivery'}</Btn>}
        {s === 'packed' && o.shiprocket?.awb && <Btn primary disabled={anyBusy} onClick={() => step(o, 'handoff', { title: 'Courier collected the parcel?', message: 'Stock leaves the warehouse and the fulfilment charge is booked.', confirmLabel: 'Yes, collected' })}>Confirm courier pickup</Btn>}
        {o.fbb?.returnInspection?.status === 'pending' && <Btn primary disabled={anyBusy} onClick={() => setChoosing(choosing === o._id ? null : o._id)}>{choosing === o._id ? 'Close' : 'Inspect returned parcel'}</Btn>}
        {s !== 'handed_over' && ['placed', 'confirmed', 'preparing'].includes(o.status) && <Btn disabled={anyBusy} onClick={() => cancel(o)}>Cancel</Btn>}
      </div>
    );
  };
  const done = async () => { setChoosing(null); await reload(); };
  const columns = [
    ...(selectableRows.length ? [[
      <input key="select-all-fbb" type="checkbox" aria-label="Select all FBB orders shown that a bulk action fits" checked={allShownSelected} disabled={anyBusy} onChange={toggleAllShown} />,
      (o) => {
        const can = bulkSelectableFbb(o);
        return (
          <input
            type="checkbox"
            aria-label={`Select FBB order ${o.orderNo}`}
            checked={selectedIds.includes(o._id)}
            disabled={!can || anyBusy}
            title={can ? undefined : 'No bulk action fits this order right now'}
            onChange={() => toggleOne(o._id)}
          />
        );
      },
    ]] : []),
    ['Order', (o) => <><strong>{o.orderNo}</strong><div className="fbb-sub">{when(o.createdAt)}</div></>],
    ['Seller', (o) => sellerName(o.items?.[0]?.sellerId)],
    ['Items', (o) => o.items.map((i, k) => <div key={k}>{i.qty} × {i.name}{i.variantName ? ` (${i.variantName})` : ''}</div>)],
    ['Deliver to', (o) => `${o.shippingAddress?.city || ''} ${o.shippingAddress?.pincode || ''}`], ['Payment', (o) => <span className="fbb-upper">{o.paymentMethod}</span>],
    ['Status', (o) => <div className="fbb-sub-stack"><Badge value={o.status} /><Badge value={o.fbb?.status} label={FBB_STAGE[o.fbb?.status] || o.fbb?.status || '—'} /></div>],
    ['Delivery', (o) => (o.shiprocket?.awb ? `Shiprocket ${o.shiprocket.awb}` : o.deliveryPartnerId ? 'Bulkimart rider' : o.needsManualAssignment ? 'Waiting for a rider' : '—')],
    ['', actions],
  ];
  return (
    <section>
      <CardHead title="FBB orders">Accept → Start picking → Mark packed → Choose delivery (rider or Shiprocket). Tick several orders to move them together or print their Shiprocket labels in one file; choosing the delivery stays one order at a time.</CardHead>
      <div className="fbb-toolbar">
        <Segmented value={stage} onChange={setStage} options={[['open', 'To fulfil'], ['in_transit', 'In transit'], ['inspection', 'Returned — to inspect'], ['done', 'Finished']]} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <select aria-label="Filter FBB orders by seller" value={sellerId} disabled={anyBusy} onChange={(e) => setSellerId(e.target.value)} style={{ minWidth: 210, maxWidth: 280 }}>
            <option value="">All sellers ({sellers.length})</option>
            {sellers.map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}
          </select>
          {sellerId && <Btn disabled={anyBusy} onClick={() => setSellerId('')}>Clear seller</Btn>}
        </div>
      </div>
      {(selectableRows.length > 0 || (isOpenStage && awaitingTotal > 0)) && (
        <div role="toolbar" aria-label="Bulk FBB order actions" className="fbb-toolbar" style={{ padding: '10px 12px', borderRadius: 10, background: selectedIds.length ? '#f0f9ff' : '#f8fafc', border: '1px solid #e2e8f0' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>
              <input type="checkbox" checked={allShownSelected} disabled={!selectableRows.length || anyBusy} onChange={toggleAllShown} />
              Select all {selectableRows.length} shown
            </label>
            <span role="status" className="fbb-muted" style={{ fontWeight: 700 }}>{selectedIds.length} selected</span>
            {selectedIds.length > 0 && <Btn disabled={anyBusy} onClick={() => setSelectedIds([])}>Clear</Btn>}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            {isOpenStage && (
              <>
                <Btn primary disabled={anyBusy || !eligible('accept').length} onClick={() => runBulkAccept({ allAwaiting: false })}>
                  {bulkBusy ? 'Working…' : `Accept (${eligible('accept').length})`}
                </Btn>
                <Btn primary disabled={anyBusy || !eligible('pick').length} onClick={() => runBulkStep('pick')}>Start picking ({eligible('pick').length})</Btn>
                <Btn primary disabled={anyBusy || !eligible('pack').length} onClick={() => runBulkStep('pack')}>Mark packed ({eligible('pack').length})</Btn>
                <Btn disabled={anyBusy || !eligible('handoff').length} onClick={() => runBulkStep('handoff')}>Courier collected ({eligible('handoff').length})</Btn>
              </>
            )}
            <Btn disabled={anyBusy || !eligible('labels').length} title="One PDF with the Shiprocket labels of the selected orders" onClick={runLabels}>🖨 Print labels ({eligible('labels').length})</Btn>
            {isOpenStage && (
              <Btn disabled={anyBusy || !awaitingTotal} onClick={() => runBulkAccept({ allAwaiting: true })}>
                Accept all awaiting ({awaitingTotal})
              </Btn>
            )}
          </div>
        </div>
      )}
      {bulkResult && (
        <div role="status" className="fbb-panel" style={{ marginBottom: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong>{bulkResult.succeeded.length} of {bulkResult.requested} FBB order{bulkResult.requested === 1 ? '' : 's'} {bulkResult.title || 'accepted'}.</strong>
            <Btn onClick={() => setBulkResult(null)}>Dismiss</Btn>
          </div>
          {bulkResult.files?.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {bulkResult.files.map((f, i) => (
                <a key={f.url} href={f.url} target="_blank" rel="noopener noreferrer" className="fbb-btn is-primary">
                  Open labels{bulkResult.files.length > 1 ? ` file ${i + 1}` : ''} ({f.orderNos.length})
                </a>
              ))}
            </div>
          )}
          {bulkResult.failed.length > 0 && (
            <>
              <div style={{ marginTop: 8, fontWeight: 700 }}>{bulkResult.failed.length} not changed:</div>
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {bulkResult.failed.map((f) => <li key={f.orderId}><strong>{f.orderNo || 'Unknown order'}</strong> — {f.reason}</li>)}
              </ul>
            </>
          )}
        </div>
      )}
      <Refused error={error} />
      <Table rows={rows}
        onCloseExpand={() => setChoosing(null)} expandTitle={(o) => (o.fbb?.returnInspection?.status === 'pending' ? `Inspect returned parcel · ${o.orderNo}` : `Choose delivery · ${o.orderNo}`)}
        expand={(o) => choosing === o._id && (o.fbb?.returnInspection?.status === 'pending' ? <Inspect order={o} onDone={done} /> : <DeliveryChoice order={o} onDone={done} />)}
        columns={columns} empty="No orders in this stage." />
    </section>
  );
}

/* ------------------------------------------------------------------ returns -------------------------------------- */
function ReturnPickup({ ret, onDone }) {
  const { data, error } = useLoad(`/fbb/returns/${ret._id}/pickup-options`);
  const { busy, act, confirmAct, reasonAct } = useAct();
  const [rider, setRider] = useState('');
  if (error) return <Refused error={error} />;
  if (!data) return <p className="fbb-muted">Checking pickup options…</p>;
  return (
    <div className="fbb-panel">
      <div className="fbb-panel-row">Back to: <strong>{[data.drop?.name, data.drop?.city, data.drop?.pincode].filter(Boolean).join(', ')}</strong></div>
      <div className="fbb-row-actions">
        {data.manual?.riders?.length > 0 && <select value={rider} onChange={(e) => setRider(e.target.value)}><option value="">Choose rider…</option>{data.manual.riders.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}
        <Btn primary disabled={busy || !rider} onClick={() => act(() => adminPost(`/fbb/returns/${ret._id}/pickup`, { pickupMethod: 'MANUAL', riderId: rider }), onDone)}>Send rider</Btn>
        <Btn disabled={busy || !data.shiprocket?.available} onClick={() => confirmAct({ title: 'Book a Shiprocket return pickup?', message: 'Shiprocket collects the parcel from the customer and brings it to the warehouse.', confirmLabel: 'Book pickup' }, () => adminPost(`/fbb/returns/${ret._id}/pickup`, { pickupMethod: 'SHIPROCKET' }), onDone)}>Book Shiprocket</Btn>
        {data.manual?.reason && <em className="fbb-muted">{data.manual.reason}</em>}
      </div>
    </div>
  );
}
function Returns() {
  const { data, error, reload } = useLoad('/fbb/returns');
  const { busy, act, confirmAct, reasonAct } = useAct();
  const [picking, setPicking] = useState(null);
  const decide = (r, approve) => {
    if (approve) return act(() => adminPost(`/fbb/returns/${r._id}/decision`, { decision: 'APPROVED' }), reload);
    return reasonAct({ title: 'Reject this return?', message: 'Why is the return rejected? The customer sees this.', confirmLabel: 'Reject return', destructive: true },
      (reason) => adminPost(`/fbb/returns/${r._id}/decision`, { decision: 'REJECTED', rejectionReason: reason }), reload);
  };
  return (
    <section>
      <CardHead title="FBB returns">
        Bulkimart decides FBB returns and brings them back to the warehouse. After it arrives, inspect it and restock or refund on the Returns & Refunds screen: resellable units go back on sale, others to the damaged bucket.
      </CardHead>
      <Refused error={error} />
      <Table rows={data || []}
        onCloseExpand={() => setPicking(null)} expandTitle={(r) => `Arrange return pickup${r.returnNo || r.orderNo ? ` · ${r.returnNo || r.orderNo}` : ''}`}
        expand={(r) => picking === r._id && <ReturnPickup ret={r} onDone={async () => { setPicking(null); await reload(); }} />}
        columns={[
          ['Return', (r) => <strong>{r.returnNo || String(r._id).slice(-6)}</strong>], ['Requested', (r) => when(r.requestedAt)], ['Reason', (r) => r.reason], ['Status', (r) => <Badge value={r.status} />], ['Pickup', (r) => r.pickup?.status || '—'],
          ['', (r) => <div className="fbb-row-actions">
            {['RETURN_REQUESTED', 'UNDER_REVIEW'].includes(r.status) && <><Btn primary disabled={busy} onClick={() => decide(r, true)}>Approve</Btn><Btn disabled={busy} onClick={() => decide(r, false)}>Reject</Btn></>}
            {r.status === 'APPROVED' && <Btn primary onClick={() => setPicking(picking === r._id ? null : r._id)}>{picking === r._id ? 'Close' : 'Arrange pickup'}</Btn>}
            {r.status === 'AWAITING_RETURN' && <><Btn disabled={busy} onClick={() => act(() => adminPost(`/fbb/returns/${r._id}/pickup/refresh`), reload)}>Refresh courier</Btn>
              <Btn primary disabled={busy} onClick={() => confirmAct({ title: 'Parcel reached the warehouse?', message: 'Next, inspect it and restock or refund.', confirmLabel: 'Yes, received' }, () => adminPost(`/fbb/returns/${r._id}/mark-received`), reload)}>Received at warehouse</Btn></>}
          </div>],
        ]} empty="No FBB returns need attention." />
    </section>
  );
}

/* ------------------------------------------------------------------ charges (finance) ---------------------------- */
const TYPE = { storage: 'Storage', packaging: 'Packaging', fulfillment: 'Fulfilment' };
const BASIS = { per_unit: 'per unit', per_order: 'per order' };
function Charges() {
  const configs = useLoad('/fbb/finance/charge-config');
  const billing = useLoad('/fbb/finance/billing');
  const charges = useLoad('/fbb/finance/charges?limit=50');
  const recon = useLoad('/fbb/finance/charges/reconciliation');
  const { busy, act, confirmAct, reasonAct } = useAct();
  const [form, setForm] = useState(null);
  const saveRates = () => confirmAct({ title: 'Save new FBB rates?', message: 'Existing rate versions and orders already placed are not changed.', confirmLabel: 'Save rates' }, () => adminPost('/fbb/finance/charge-config', {
    effectiveFrom: form.effectiveFrom || undefined, reason: form.reason,
    storage: { amount: Number(form.storage), basis: 'per_unit' }, packaging: { amount: Number(form.packaging), basis: form.packagingBasis }, fulfillment: { amount: Number(form.fulfillment), basis: form.fulfillmentBasis },
  }), async () => { setForm(null); await configs.reload(); });
  const reverse = (c) => reasonAct({ title: `Reverse ${money(c.amount)} ${TYPE[c.type] || c.type} charge?`, message: 'The seller no longer owes this amount.', confirmLabel: 'Reverse charge', destructive: true },
    (reason) => adminPost(`/fbb/finance/charges/${encodeURIComponent(c._id)}/reverse`, { reason }), async () => { await charges.reload(); await billing.reload(); });
  const settle = (s) => confirmAct({ title: `Deduct from ${s.sellerName || 'this seller'}’s earnings?`, message: `Outstanding FBB charges (${money(s.outstanding)}) are deducted from eligible earnings now. Only what is eligible is deducted.`, confirmLabel: 'Deduct now' },
    () => adminPost(`/fbb/finance/billing/${s.sellerId}/settle`), billing.reload);
  const amount = (k) => <input type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />;
  const basis = (k) => <select value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })}><option value="per_order">per order</option><option value="per_unit">per unit</option></select>;
  const latest = (configs.data || [])[0];
  return (
    <>
      <section>
        <CardHead title="Rates" action={!form && <Btn primary onClick={() => setForm({
          storage: latest ? String(latest.storage.amount) : '', packaging: latest ? String(latest.packaging.amount) : '', packagingBasis: latest?.packaging.basis || 'per_order',
          fulfillment: latest ? String(latest.fulfillment.amount) : '', fulfillmentBasis: latest?.fulfillment.basis || 'per_unit', effectiveFrom: '', reason: '' })}>+ New rate version</Btn>}>
          Each change is a new version; earlier versions never change. Orders keep the rates in force when they were placed. Tax treatment is pending accountant review.
        </CardHead>
        <Refused error={configs.error} />
        <Table rows={configs.data || []} columns={[
          ['Version', (c) => <strong>v{c.version}</strong>], ['From', (c) => when(c.effectiveFrom)], ['Storage', (c) => `${money(c.storage.amount)} ${BASIS[c.storage.basis]}`],
          ['Packaging', (c) => `${money(c.packaging.amount)} ${BASIS[c.packaging.basis]}`], ['Fulfilment', (c) => `${money(c.fulfillment.amount)} ${BASIS[c.fulfillment.basis]}`],
        ]} empty="No rates yet." />
        {form && (
          <Drawer title="New rate version" subtitle="Earlier versions never change; orders keep the rates in force when they were placed." onClose={() => setForm(null)}><div className="fbb-form-panel">
            
            <div className="fbb-form">
              <Field label="Storage" hint="₹ per unit, charged when stock is received">{amount('storage')}</Field>
              <Field label="Packaging" hint="₹, charged when the order is packed"><div className="fbb-input-group">{amount('packaging')}{basis('packagingBasis')}</div></Field>
              <Field label="Fulfilment" hint="₹, charged when the parcel leaves the warehouse"><div className="fbb-input-group">{amount('fulfillment')}{basis('fulfillmentBasis')}</div></Field>
              <Field label="Effective from" hint="Leave empty to start now"><input type="datetime-local" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} /></Field>
              <Field label="Reason for the change" span={2} hint="At least 5 characters"><input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. Revised warehouse costs from 1 Dec" /></Field>
            </div>
            <div className="fbb-actions">
              <Btn primary disabled={busy || form.reason.trim().length < 5 || form.storage === '' || form.packaging === '' || form.fulfillment === ''} onClick={saveRates}>Save version</Btn>
              <Btn onClick={() => setForm(null)}>Cancel</Btn>
            </div>
          </div></Drawer>
        )}
      </section>
      <section>
        <CardHead title="Outstanding by seller">
          Outstanding charges are deducted from eligible earnings automatically before payouts. Sellers can also pay in advance. Sellers are never suspended automatically.
        </CardHead>
        <Refused error={billing.error} />
        <Table rows={billing.data || []} columns={[
          ['Seller', (s) => <strong>{s.sellerName || String(s.sellerId)}</strong>], ['Outstanding', (s) => money(s.outstanding)],
          ['', (s) => <Btn disabled={busy} onClick={() => settle(s)}>Deduct from earnings now</Btn>],
        ]} empty="No seller owes FBB charges." />
      </section>
      <section>
        <CardHead title="Charges" />
        <Refused error={charges.error} />
        <Table rows={charges.data?.rows || []} columns={[
          ['When', (c) => when(c.createdAt)], ['Type', (c) => TYPE[c.type] || c.type], ['For', (c) => c.orderId?.orderNo || c.receiptId?.receiptNo || '—'], ['Qty', (c) => c.qty],
          ['Rate', (c) => `${money(c.rate)} ${BASIS[c.basis] || ''}`], ['Amount', (c) => <strong>{money(c.amount)}</strong>], ['Version', (c) => `v${c.configVersion}`], ['Status', (c) => <Badge value={c.status} />],
          ['', (c) => c.status === 'posted' && c.amountPaise > 0 && <Btn disabled={busy} onClick={() => reverse(c)}>Reverse</Btn>],
        ]} empty="No charges yet." />
      </section>
      <section>
        <CardHead title="Ledger check" />
        <Refused error={recon.error} />
        {recon.data && <p className={recon.data.problems.length ? 'fbb-error' : 'fbb-ok'}>{recon.data.checked} charges checked; {recon.data.problems.length ? `${recon.data.problems.length} problem(s)` : 'every charge matches its ledger entry.'}</p>}
        {recon.data?.problems?.length > 0 && <ul>{recon.data.problems.map((p, i) => <li key={i}>{typeof p === 'string' ? p : JSON.stringify(p)}</li>)}</ul>}
      </section>
    </>
  );
}

/* ------------------------------------------------------------------ pickups (warehouse) --------------------------- */
const SLOT_LABEL = { '09-12': '9 AM – 12 PM', '12-15': '12 PM – 3 PM', '15-18': '3 PM – 6 PM', '18-21': '6 PM – 9 PM' };
const PICKUP_STATUS = { pickup_requested: 'Requested', pickup_scheduled: 'Scheduled', in_transit: 'In transit', received: 'Received', cancelled: 'Cancelled' };
const PICKUP_FILTERS = [['pickup_requested', 'Requested'], ['pickup_scheduled', 'Scheduled'], ['in_transit', 'In transit'], ['received', 'Received'], ['cancelled', 'Cancelled'], ['', 'All']];
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const dayLabel = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const unitTotal = (s) => (s.lines || []).reduce((sum, l) => sum + l.qty, 0);
const addressText = (a) => [a?.line, a?.city, a?.state, a?.pincode].filter(Boolean).join(', ');

/** Opens the private invoice / challan of a pickup (fetched with the admin token). */
function InvoiceLink({ pickup }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  if (!pickup.invoiceDocument) return <span className="fbb-muted">No file</span>;
  const load = async () => {
    setError('');
    try {
      const token = localStorage.getItem('adminToken');
      const response = await fetch(apiUrl(`/api/admin/fbb/pickups/${pickup._id}/invoice`), { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message || 'Could not open the file');
      setUrl(URL.createObjectURL(await response.blob()));
    } catch (e) { setError(e.message); }
  };
  return (
    <span>
      {url ? <a href={url} target="_blank" rel="noreferrer">Open {pickup.invoiceDocument.name}</a> : <Btn ghost onClick={load}>Load invoice / challan</Btn>}
      {error && <span className="fbb-error"> {error}</span>}
    </span>
  );
}

/** Schedule (or change) who collects the stock and when. Only riders the server lists are offered; nothing is invented. */
function ScheduleForm({ pickup, riders, onDone }) {
  const current = pickup.pickupDispatch || {};
  const manual = current.method === 'manual';
  const [form, setForm] = useState({ method: current.method || 'manual', partnerId: current.partnerId ? String(current.partnerId) : '',
    driverName: manual ? current.driverName || '' : '', driverPhone: manual ? current.driverPhone || '' : '', vehicleNo: manual ? current.vehicleNo || '' : '',
    courierName: current.courierName || '', awbNumber: current.awbNumber || '',
    pickupDate: current.pickupDate || (pickup.preferredPickupDate >= istToday() ? pickup.preferredPickupDate : istToday()), slot: current.slot || pickup.preferredSlot || '09-12', notes: current.notes || '' });
  const { busy, act } = useAct();
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const phoneOk = /^\d{10}$/.test(form.driverPhone.replace(/\D/g, '').slice(-10));
  const awbOk = /^[A-Z0-9-]{4,40}$/.test(form.awbNumber.replace(/\s+/g, '').toUpperCase());
  const ready = form.pickupDate && form.slot && (form.method === 'rider' ? form.partnerId
    : form.method === 'courier' ? form.courierName.trim().length >= 2 && awbOk
      : form.driverName.trim().length >= 2 && phoneOk);
  const save = () => act(() => adminPost(`/fbb/pickups/${pickup._id}/schedule`, form), onDone);
  const noRiders = riders.data && !riders.data.length;
  return (
    <div className="fbb-form-panel">
      <h4>{pickup.status === 'pickup_scheduled' ? 'Change schedule or rider' : 'Schedule the pickup'}</h4>
      <Segmented options={[['manual', 'Driver / vehicle I arranged'], ['rider', 'Bulkimart rider'], ['courier', 'Courier I booked']]} value={form.method} onChange={(v) => set('method', v)} />
      <div className="fbb-form" style={{ marginTop: 12 }}>
        {form.method === 'courier' ? (
          <>
            <Field label="Courier company"><input value={form.courierName} maxLength={80} onChange={(e) => set('courierName', e.target.value)} placeholder="e.g. DTDC, Delhivery" /></Field>
            <Field label="AWB / tracking number" hint="The seller sees this to track the parcel"><input value={form.awbNumber} maxLength={40} onChange={(e) => set('awbNumber', e.target.value)} /></Field>
          </>
        ) : form.method === 'rider' ? (
          <Field label="Rider" hint={riders.error || (noRiders ? 'No approved rider is available. Use a driver instead.' : 'Approved Bulkimart riders, online riders first')}>
            <select value={form.partnerId} onChange={(e) => set('partnerId', e.target.value)}>
              <option value="">Choose…</option>
              {(riders.data || []).map((r) => <option key={r._id} value={r._id}>{r.name} · {r.phone}{r.vehicleNo ? ` · ${r.vehicleNo}` : ''}{r.online ? ' · online' : ''}</option>)}
            </select>
          </Field>
        ) : (
          <>
            <Field label="Driver name"><input value={form.driverName} maxLength={80} onChange={(e) => set('driverName', e.target.value)} /></Field>
            <Field label="Driver mobile"><input value={form.driverPhone} inputMode="tel" maxLength={14} onChange={(e) => set('driverPhone', e.target.value)} placeholder="10-digit mobile" /></Field>
            <Field label="Vehicle number (optional)"><input value={form.vehicleNo} maxLength={20} onChange={(e) => set('vehicleNo', e.target.value)} /></Field>
          </>
        )}
        <Field label="Pickup date"><DateInput value={form.pickupDate} min={istToday()} onChange={(e) => set('pickupDate', e.target.value)} /></Field>
        <Field label="Time slot">
          <select value={form.slot} onChange={(e) => set('slot', e.target.value)}>{Object.entries(SLOT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </Field>
        <Field label="Notes for the team (optional)" span={2}><input value={form.notes} maxLength={300} onChange={(e) => set('notes', e.target.value)} /></Field>
      </div>
      <div className="fbb-actions">
        <Btn primary disabled={busy || !ready} onClick={save}>{pickup.status === 'pickup_scheduled' ? 'Update schedule' : 'Schedule pickup'}</Btn>
        <span className="fbb-muted">The seller is notified{form.method === 'rider' ? ' and the rider gets the job in their notifications' : form.method === 'courier' ? ' with the courier name and AWB' : ''}.</span>
      </div>
    </div>
  );
}

function PickupDetail({ pickup, riders, onChanged }) {
  const { busy, confirmAct, reasonAct } = useAct();
  const [counting, setCounting] = useState(false);
  const collect = () => confirmAct({ title: `Mark ${pickup.shipmentNo} collected?`, message: 'Only when the rider, driver or courier actually has the boxes. The seller is told the stock is on its way, and the pickup can no longer be cancelled.', confirmLabel: 'Mark collected' },
    () => adminPost(`/fbb/pickups/${pickup._id}/collected`), onChanged);
  const cancel = () => reasonAct({ title: `Cancel pickup ${pickup.shipmentNo}?`, message: 'The seller is notified and the pickup is added back to their package.', confirmLabel: 'Cancel pickup', destructive: true },
    (reason) => adminPost(`/fbb/pickups/${pickup._id}/cancel`, { reason }), onChanged);
  const open = ['pickup_requested', 'pickup_scheduled'].includes(pickup.status);
  const pk = pickup.packageDetails || {};
  return (
    <div className="fbb-pickup-detail">
      <div className="fbb-form cols-2">
        <div>
          <h4>Collect from</h4>
          <p><strong>{pickup.pickupAddress?.storeName}</strong><br />{addressText(pickup.pickupAddress)}<br />
            {pickup.pickupAddress?.contactName} · <a href={`tel:${pickup.pickupAddress?.phone}`}>{pickup.pickupAddress?.phone}</a></p>
          <h4>Packages</h4>
          <p>{pk.boxes} box{pk.boxes === 1 ? '' : 'es'} · about {pk.totalWeightKg} kg{pk.lengthCm ? ` · largest box ${pk.lengthCm}×${pk.widthCm}×${pk.heightCm} cm` : ''}</p>
          <p>Invoice / challan {pickup.invoiceNo || '—'} · <InvoiceLink pickup={pickup} /></p>
          {pickup.note && <p className="fbb-sub">Seller’s note: {pickup.note}</p>}
        </div>
        <div>
          <h4>History</h4>
          <ol className="fbb-history">
            {(pickup.history || []).map((h, i) => <li key={i}><span className="fbb-sub">{when(h.at)}</span> {String(h.action || h.status).replace(/_/g, ' ')}{h.note ? ` — ${h.note}` : ''}</li>)}
          </ol>
          {pickup.cancellation?.reason && <p className="fbb-sub">Cancelled by {pickup.cancellation.actorType}: {pickup.cancellation.reason}</p>}
          {pickup.receiptId && <p>Receipt <strong>{pickup.receiptId.receiptNo}</strong> <Badge value={pickup.receiptId.status} /></p>}
        </div>
      </div>
      {open && <ScheduleForm pickup={pickup} riders={riders} onDone={onChanged} />}
      <div className="fbb-actions">
        {pickup.status === 'pickup_scheduled' && <Btn primary disabled={busy} onClick={collect}>Mark collected</Btn>}
        {pickup.status === 'in_transit' && !pickup.receiptId && <Btn primary onClick={() => setCounting(true)}>Count at warehouse</Btn>}
        {open && <Btn disabled={busy} onClick={cancel}>Cancel pickup</Btn>}
      </div>
      {counting && <ReceiptDrawer initial={draftFromShipment(pickup)} onClose={() => setCounting(false)} onSaved={onChanged} />}
    </div>
  );
}

// Temporary, admin-only pause of new pickup requests and subscription purchases. Existing pickups, receiving,
// stock, orders and returns are not affected. Sellers see the reason on their FBB page.
function PickupServiceControl() {
  const service = useLoad('/fbb/pickup-service');
  const { busy, confirmAct, reasonAct } = useAct();
  const s = service.data;
  if (!s) return <Refused error={service.error} />;
  const pause = () => reasonAct({ title: 'Pause Bulkimart Pickup?', message: 'Sellers will not be able to request new stock pickups or buy an FBB subscription until you resume. Pickups already requested, receiving, stock, orders and returns carry on. Sellers will see this reason.', confirmLabel: 'Pause pickups', maxLength: 300 },
    (reason) => adminPut('/fbb/pickup-service', { paused: true, reason }), service.reload);
  const resume = () => confirmAct({ title: 'Resume Bulkimart Pickup?', message: 'Sellers with an active subscription can request pickups and buy subscriptions again.', confirmLabel: 'Resume pickups' },
    () => adminPut('/fbb/pickup-service', { paused: false }), service.reload);
  return s.paused ? (
    <div role="status" className="fbb-warn">
      <strong>New pickups are paused.</strong> Reason: {s.reason || '—'}{s.pausedAt ? ` · since ${when(s.pausedAt)}` : ''}. Sellers cannot request pickups or buy subscriptions; everything already in progress carries on.{' '}
      <Btn disabled={busy} onClick={resume}>Resume pickups</Btn>
    </div>
  ) : (
    <p className="fbb-sub">Bulkimart Pickup is running for all approved sellers with an active subscription.{' '}
      <Btn ghost disabled={busy} onClick={pause}>Pause new pickups</Btn>
    </p>
  );
}

function Pickups() {
  const [status, setStatus] = useState('pickup_requested');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState('');
  const list = useLoad(`/fbb/pickups${qs({ status, q: search, limit: 50 })}`);
  const riders = useLoad('/fbb/pickups/riders');
  const counts = list.data?.counts || {};
  return (
    <section>
      <RatesMissing />
      <CardHead title="Stock pickups">Sellers with an active FBB Service Subscription can request a pickup here. Schedule a rider or driver, mark it collected when they have the boxes, then count it under Receiving. It is received only when that receipt is posted.</CardHead>
      <PickupServiceControl />
      <div className="fbb-toolbar">
        <Segmented options={PICKUP_FILTERS.map(([v, l]) => [v, v && counts[v] ? `${l} (${counts[v]})` : l])} value={status} onChange={(v) => { setStatus(v); setOpenId(''); }} />
        <form onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); }} className="fbb-search">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Pickup no. or seller" aria-label="Search pickups" />
          <Btn type="submit">Search</Btn>
        </form>
      </div>
      <Refused error={list.error} />
      {!list.data && !list.error ? <Loading /> : (
        <Table rows={list.data?.rows || []} empty="No pickups here." onCloseExpand={() => setOpenId('')} expandTitle={(p) => `Pickup ${p.shipmentNo} · ${p.sellerId?.storeDetails?.name || p.sellerId?.businessName || ''}`} expand={(p) => (openId === String(p._id) ? <PickupDetail pickup={p} riders={riders} onChanged={list.reload} /> : null)} columns={[
          ['Pickup', (p) => <><strong>{p.shipmentNo}</strong><div className="fbb-sub">requested {when(p.createdAt)}</div></>],
          ['Seller', (p) => <>{p.sellerId?.storeDetails?.name || p.sellerId?.businessName || '—'}<div className="fbb-sub">{p.pickupAddress?.phone}</div></>],
          ['From → to', (p) => <>{[p.pickupAddress?.city, p.pickupAddress?.pincode].filter(Boolean).join(' ')}<div className="fbb-sub">→ {p.warehouseId?.name || '—'}</div></>],
          ['Items', (p) => <>{p.lines.map((l, i) => <div key={i}>{l.qty} × {l.productName}{l.variantName && l.variantName !== 'Default' ? ` (${l.variantName})` : ''}</div>)}<div className="fbb-sub">{unitTotal(p)} units · {p.packageDetails?.boxes} boxes · {p.packageDetails?.totalWeightKg} kg</div></>],
          ['When', (p) => (p.pickupDispatch?.pickupDate
            ? <>{dayLabel(p.pickupDispatch.pickupDate)}<div className="fbb-sub">{SLOT_LABEL[p.pickupDispatch.slot]} · {p.pickupDispatch.method === 'courier' ? `${p.pickupDispatch.courierName} · AWB ${p.pickupDispatch.awbNumber}` : p.pickupDispatch.driverName}</div></>
            : <>{dayLabel(p.preferredPickupDate)}<div className="fbb-sub">preferred · {SLOT_LABEL[p.preferredSlot]}</div></>)],
          ['Package', (p) => p.subscriptionId?.planSnapshot?.name || '—'],
          ['Status', (p) => <Badge value={p.status} label={PICKUP_STATUS[p.status]} />],
          ['', (p) => <Btn ghost onClick={() => setOpenId(openId === String(p._id) ? '' : String(p._id))}>{openId === String(p._id) ? 'Close' : 'Open'}</Btn>],
        ]} />
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ FBB service plans (finance) ------------------- */
const CYCLES = [['monthly', '1 month (30 days)'], ['quarterly', '3 months (90 days)'], ['yearly', '1 year (365 days)'], ['custom', 'Custom number of days']];
const SUB_STATES = [['active', 'Active'], ['scheduled', 'Starts later'], ['pending_payment', 'Awaiting payment'], ['payment_failed', 'Payment failed'], ['expired', 'Expired'], ['cancelled', 'Cancelled'], ['abandoned', 'Abandoned'], ['', 'All']];
const blankPlan = () => ({ name: '', description: '', billingCycle: 'monthly', durationDays: '', price: '', unlimitedPickups: false, includedPickups: '', maxWeightKgPerPickup: '', benefits: '', terms: '', sortOrder: 0, isActive: true });
const allowanceText = (s) => (s.unlimitedPickups ? `${s.pickupsUsed} used · unlimited` : `${s.pickupsUsed} of ${s.pickupsIncluded} used · ${s.pickupsRemaining} left`);

function PlanForm({ plan, onDone, onClose }) {
  const [form, setForm] = useState(() => (plan
    ? { ...blankPlan(), ...plan, benefits: (plan.benefits || []).join('\n'), includedPickups: plan.includedPickups ?? '', maxWeightKgPerPickup: plan.maxWeightKgPerPickup ?? '', durationDays: plan.durationDays }
    : blankPlan()));
  const { busy, confirmAct } = useAct();
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const body = () => ({ name: form.name, description: form.description, billingCycle: form.billingCycle, ...(form.billingCycle === 'custom' ? { durationDays: Number(form.durationDays) } : {}),
    price: Number(form.price), unlimitedPickups: form.unlimitedPickups, ...(form.unlimitedPickups ? {} : { includedPickups: Number(form.includedPickups) }),
    maxWeightKgPerPickup: form.maxWeightKgPerPickup === '' ? null : Number(form.maxWeightKgPerPickup), benefits: form.benefits, terms: form.terms, sortOrder: Number(form.sortOrder) || 0, isActive: form.isActive });
  const ready = form.name.trim().length >= 2 && Number(form.price) >= 1 && (form.unlimitedPickups || Number(form.includedPickups) >= 1) && (form.billingCycle !== 'custom' || Number(form.durationDays) >= 1);
  const save = () => confirmAct(plan
    ? { title: `Save changes to ${plan.name}?`, message: 'Sellers who already bought this package keep exactly what they bought. New purchases use the new terms.', confirmLabel: 'Save package' }
    : { title: 'Create this package?', message: 'Sellers can buy it as soon as it is active.', confirmLabel: 'Create package' },
  () => (plan ? adminPut(`/fbb/finance/pickup-plans/${plan._id}`, body()) : adminPost('/fbb/finance/pickup-plans', body())), onDone);
  return (
    <Drawer title={plan ? `Edit ${plan.name}` : "New FBB Service Subscription plan"} onClose={onClose}><div className="fbb-form-panel">
      
      <div className="fbb-form">
        <Field label="Package name"><input value={form.name} maxLength={80} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Monthly Pickup" /></Field>
        <Field label="Duration">
          <select value={form.billingCycle} onChange={(e) => set('billingCycle', e.target.value)}>{CYCLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </Field>
        {form.billingCycle === 'custom' && <Field label="Days" hint="1–1095"><input type="number" min="1" max="1095" step="1" value={form.durationDays} onChange={(e) => set('durationDays', e.target.value)} /></Field>}
        <Field label="Price (₹)" hint="Separate from FBB storage, packaging and fulfilment charges"><input type="number" min="1" step="0.01" value={form.price} onChange={(e) => set('price', e.target.value)} /></Field>
        <Field label="Pickups included">
          <label className="fbb-check"><input type="checkbox" checked={form.unlimitedPickups} onChange={(e) => set('unlimitedPickups', e.target.checked)} /> Unlimited</label>
          {!form.unlimitedPickups && <input type="number" min="1" step="1" value={form.includedPickups} onChange={(e) => set('includedPickups', e.target.value)} placeholder="e.g. 5" />}
        </Field>
        <Field label="Max weight per pickup (kg)" hint="Leave empty for no limit"><input type="number" min="0.1" step="0.1" value={form.maxWeightKgPerPickup} onChange={(e) => set('maxWeightKgPerPickup', e.target.value)} /></Field>
        <Field label="Display order" hint="Lower shows first"><input type="number" step="1" value={form.sortOrder} onChange={(e) => set('sortOrder', e.target.value)} /></Field>
        <Field label="Status"><label className="fbb-check"><input type="checkbox" checked={form.isActive} onChange={(e) => set('isActive', e.target.checked)} /> Active (sellers can buy it)</label></Field>
        <Field label="Description" span={2}><input value={form.description} maxLength={500} onChange={(e) => set('description', e.target.value)} /></Field>
        <Field label="Benefits" hint="One per line (up to 12)" span={2}><textarea value={form.benefits} onChange={(e) => set('benefits', e.target.value)} /></Field>
        <Field label="Terms" span={2}><textarea value={form.terms} maxLength={2000} onChange={(e) => set('terms', e.target.value)} /></Field>
      </div>
      <div className="fbb-actions">
        <Btn primary disabled={busy || !ready} onClick={save}>{plan ? 'Save package' : 'Create package'}</Btn>
        <Btn onClick={onClose}>Close</Btn>
      </div>
    </div></Drawer>
  );
}

function GrantForm({ plans, onDone, onClose }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  const [form, setForm] = useState({ sellerId: '', planId: '', note: '', key: key() });
  const [error, setError] = useState('');
  const { busy, confirmAct } = useAct();
  // Seller search reuses the FBB pilot-seller lookup (needs manage_warehouse as well).
  const find = async () => {
    setError('');
    try { setFound((await adminGet(`/fbb/pilot-sellers${qs({ q })}`)).data.rows); } catch (e) { setError(e.message); }
  };
  const grant = () => confirmAct({ title: 'Grant this package without payment?', message: 'It starts after any package the seller already has. No money is collected and it is not counted as revenue.', confirmLabel: 'Grant package' },
    () => adminPost('/fbb/finance/subscriptions/grant', { sellerId: form.sellerId, planId: form.planId, note: form.note, idempotencyKey: form.key }), onDone);
  return (
    <Drawer title="Grant or extend a package" subtitle="Give a seller a package without payment." onClose={onClose}><div className="fbb-form-panel">
      
      <div className="fbb-form">
        <Field label="Find seller"><span className="fbb-search"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Store or business name" /><Btn onClick={find} disabled={q.trim().length < 2}>Find</Btn></span></Field>
        <Field label="Seller" hint={error || (found && !found.length ? 'No seller matches' : undefined)}>
          <select value={form.sellerId} onChange={(e) => setForm({ ...form, sellerId: e.target.value })}>
            <option value="">Choose…</option>{(found || []).map((s) => <option key={s._id} value={s._id}>{s.storeName || s.businessName}</option>)}
          </select>
        </Field>
        <Field label="Package">
          <select value={form.planId} onChange={(e) => setForm({ ...form, planId: e.target.value })}>
            <option value="">Choose…</option>{plans.map((p) => <option key={p._id} value={p._id}>{p.name}{p.isActive ? '' : ' (inactive)'}</option>)}
          </select>
        </Field>
        <Field label="Reason" span={2}><input value={form.note} maxLength={300} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Kept in the subscription history" /></Field>
      </div>
      <div className="fbb-actions">
        <Btn primary disabled={busy || !form.sellerId || !form.planId || form.note.trim().length < 5} onClick={grant}>Grant package</Btn>
        <Btn onClick={onClose}>Close</Btn>
      </div>
    </div></Drawer>
  );
}

function SubscriptionDetail({ id }) {
  const { data, error } = useLoad(`/fbb/finance/subscriptions/${id}`);
  if (error) return <Refused error={error} />;
  if (!data) return <Loading />;
  return (
    <div className="fbb-form cols-2">
      <div>
        <h4>History</h4>
        <ol className="fbb-history">{data.history.map((h, i) => <li key={i}><span className="fbb-sub">{when(h.at)}</span> {h.action.replace(/_/g, ' ')} ({h.actorType}){h.note ? ` — ${h.note}` : ''}</li>)}</ol>
        {data.plan?.terms && <p className="fbb-sub">Terms bought: {data.plan.terms}</p>}
      </div>
      <div>
        <h4>Payment</h4>
        {data.payment
          ? <p>{money(data.payment.amount)} · <Badge value={data.payment.status} />{data.payment.gateway?.paymentId ? ` · ${data.payment.gateway.paymentId}` : ''}{data.payment.paidAt ? ` · ${when(data.payment.paidAt)}` : ''}
            {(data.payment.refundObligations || []).map((o) => <span key={o.key} className="fbb-error"><br />Refund to handle: {money(o.amountPaise / 100)} ({o.reason}) · {o.status}</span>)}</p>
          : <p>{data.source === 'admin_grant' ? 'Granted by an admin; no payment.' : '—'}</p>}
        <h4>Pickups under this package</h4>
        {data.pickups.length ? data.pickups.map((p) => <div key={p._id}>{p.shipmentNo} <Badge value={p.status} label={PICKUP_STATUS[p.status]} />{p.allowanceRestoredAt ? ' · pickup given back' : ''}</div>) : <p className="fbb-muted">None yet.</p>}
      </div>
    </div>
  );
}

function PickupPackages() {
  const plans = useLoad('/fbb/finance/pickup-plans');
  const revenue = useLoad('/fbb/finance/subscriptions/revenue');
  const [state, setState] = useState('active');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const subs = useLoad(`/fbb/finance/subscriptions${qs({ state, q: search, limit: 50 })}`);
  const [editing, setEditing] = useState(null); // null | 'new' | plan
  const [granting, setGranting] = useState(false);
  const [openId, setOpenId] = useState('');
  const { busy, confirmAct, reasonAct } = useAct();
  const toggle = (p) => confirmAct({ title: `${p.isActive ? 'Deactivate' : 'Activate'} ${p.name}?`, message: p.isActive ? 'Sellers can no longer buy it. Sellers who already bought it keep it until it ends.' : 'Sellers can buy it again.', confirmLabel: p.isActive ? 'Deactivate' : 'Activate' },
    () => adminPut(`/fbb/finance/pickup-plans/${p._id}`, { isActive: !p.isActive }), plans.reload);
  const cancel = (s) => reasonAct({ title: `Cancel ${s.subscriptionNo}?`, message: 'The seller can no longer start new FBB onboarding or inbound stock operations with it. Existing stock, orders and fulfilment continue. No refund is made automatically; pickups already requested continue.', confirmLabel: 'Cancel subscription', destructive: true },
    (reason) => adminPost(`/fbb/finance/subscriptions/${s._id}/cancel`, { reason }), async () => { await subs.reload(); await revenue.reload(); });
  const r = revenue.data;
  return (
    <>
      <section>
      <CardHead title="FBB subscription revenue">Subscription fees only, on their own account. They are never part of FBB storage, packaging or fulfilment charges, seller earnings or payouts.</CardHead>
        <Refused error={revenue.error} />
        {r && (
          <>
            <div className="fbb-stats">
              {[['Collected', money(r.collected)], ['Refunded', money(r.reversed)], ['Net', money(r.net)], ['Paid purchases', r.payments], ['Active now', r.activeSubscriptions], ['Starting later', r.scheduledSubscriptions],
                ['Refunds to handle', `${r.refundObligations.count} · ${money(r.refundObligations.amount)}`]].map(([label, value]) => (
                <div key={label} className={`fbb-stat${label === 'Refunds to handle' && r.refundObligations.count ? ' is-attention' : ''}`}><span className="fbb-stat-label">{label}</span><span className="fbb-stat-value">{value}</span></div>
              ))}
            </div>
            {r.months.length > 0 && <Table rows={r.months.map((m) => ({ ...m, _id: m.month }))} columns={[['Month', (m) => m.month], ['Collected', (m) => money(m.collected)], ['Refunded', (m) => money(m.reversed)], ['Net', (m) => money(m.net)]]} />}
          </>
        )}
      </section>
      <section>
        <CardHead title="FBB Service Plans" action={!editing && <Btn primary onClick={() => setEditing('new')}>+ New plan</Btn>}>
          What approved sellers buy to activate FBB. Included pickups are one plan benefit. Plans are never deleted; deactivate one to stop selling it.
        </CardHead>
        <Refused error={plans.error} />
        {editing && <PlanForm plan={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onDone={async () => { setEditing(null); await plans.reload(); }} />}
        <Table rows={plans.data || []} empty="No plans yet. Create one so approved sellers can activate FBB." columns={[
          ['Package', (p) => <><strong>{p.name}</strong><div className="fbb-sub">{p.code} · v{p.version}</div></>],
          ['Duration', (p) => `${p.durationDays} days`], ['Price', (p) => money(p.price)],
          ['Pickups', (p) => (p.unlimitedPickups ? 'Unlimited' : p.includedPickups)], ['Max weight', (p) => (p.maxWeightKgPerPickup ? `${p.maxWeightKgPerPickup} kg` : 'No limit')],
          ['Status', (p) => <Badge value={p.isActive ? 'active' : 'inactive'} />],
          ['', (p) => <div className="fbb-row-actions"><Btn ghost onClick={() => setEditing(p)}>Edit</Btn><Btn ghost disabled={busy} onClick={() => toggle(p)}>{p.isActive ? 'Deactivate' : 'Activate'}</Btn></div>],
        ]} />
      </section>
      <section>
        <CardHead title="Seller subscriptions" action={!granting && <Btn onClick={() => setGranting(true)}>Grant / extend</Btn>}>Search by seller or subscription number.</CardHead>
        {granting && <GrantForm plans={plans.data || []} onClose={() => setGranting(false)} onDone={async () => { setGranting(false); await subs.reload(); await revenue.reload(); }} />}
        <div className="fbb-toolbar">
          <Segmented options={SUB_STATES} value={state} onChange={(v) => { setState(v); setOpenId(''); }} />
          <form onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); }} className="fbb-search">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Seller or FBS-…" aria-label="Search subscriptions" />
            <Btn type="submit">Search</Btn>
          </form>
        </div>
        <Refused error={subs.error} />
        <Table rows={subs.data?.rows || []} empty="No subscriptions here." onCloseExpand={() => setOpenId('')} expandTitle={(s) => `Subscription ${s.subscriptionNo || ''}`} expand={(s) => (openId === String(s._id) ? <SubscriptionDetail id={s._id} /> : null)} columns={[
          ['Subscription', (s) => <><strong>{s.subscriptionNo}</strong><div className="fbb-sub">{s.source === 'admin_grant' ? 'granted' : 'purchased'} {when(s.createdAt)}</div></>],
          ['Seller', (s) => s.seller?.name || '—'], ['Package', (s) => s.plan?.name],
          ['Payment', (s) => (s.payment ? <><Badge value={s.payment.status} /><div className="fbb-sub">{money(s.payment.amount)}{s.payment.refundsPending ? ` · ${s.payment.refundsPending} refund to handle` : ''}</div></> : <span className="fbb-muted">No payment (granted)</span>)],
          ['Status', (s) => <Badge value={s.state} />],
          ['Period', (s) => (s.firstDay ? <>{dayLabel(s.firstDay)} → {dayLabel(s.lastDay)}{s.state === 'active' && <div className="fbb-sub">{s.remainingDays} days left</div>}</> : '—')],
          ['Pickups', (s) => (s.status === 'paid' || s.status === 'cancelled' ? allowanceText(s) : '—')],
          ['', (s) => (
            <div className="fbb-row-actions">
              <Btn ghost onClick={() => setOpenId(openId === String(s._id) ? '' : String(s._id))}>{openId === String(s._id) ? 'Close' : 'Details'}</Btn>
              {['active', 'scheduled'].includes(s.state) && <Btn ghost disabled={busy} onClick={() => cancel(s)}>Cancel</Btn>}
            </div>
          )],
        ]} />
      </section>
    </>
  );
}

const VIEWS = { overview: Overview, products: Products, pickups: Pickups, warehouses: Warehouses, pilot: PilotSellers, receiving: Receiving, stock: Stock, adjustments: Adjustments, orders: Orders, returns: Returns, packages: PickupPackages, charges: Charges };

export default function FbbTab() {
  const [section, setSection] = useState(() => sectionFromUrl() || 'overview');
  // A notification opens a section through ?section=… (same tab already open → the event re-reads it).
  useEffect(() => {
    const open = () => { const s = sectionFromUrl(); if (s) setSection(s); };
    window.addEventListener('fbb-section-open', open);
    return () => window.removeEventListener('fbb-section-open', open);
  }, []);
  // Keep the open section in the URL, so a refresh or a shared link lands on the same section.
  useEffect(() => {
    if (window.location.pathname.replace(/\/$/, '') === '/admin/fbb' && sectionFromUrl() !== section) {
      window.history.replaceState(null, '', section === 'overview' ? '/admin/fbb' : `/admin/fbb?section=${section}`);
    }
  }, [section]);
  const go = useCallback((s) => { setSection(s); window.scrollTo?.({ top: 0, behavior: 'smooth' }); }, []);
  const View = VIEWS[section];
  const props = section === 'overview' ? { go } : {};
  return (
    <div className="fbb-ws">
      <div className="fbb-ws-head">
        <h2 className="fbb-ws-title">Fulfilled by Bulkimart</h2>
        <p className="fbb-ws-subtitle">Stock pickups, warehouse stock, FBB orders and returns, FBB Service Plans and FBB service charges.</p>
      </div>
      <nav aria-label="FBB sections" className="fbb-tabs">
        {SECTIONS.map(([id, label]) => <button key={id} type="button" aria-current={section === id ? 'page' : undefined} className={`fbb-tab${section === id ? ' is-active' : ''}`} onClick={() => setSection(id)}>{label}</button>)}
      </nav>
      <View key={section} {...props} />
    </div>
  );
}
