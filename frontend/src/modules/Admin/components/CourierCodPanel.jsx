import React, { useEffect, useRef, useState } from 'react';
import { adminGet, adminPost } from '../../../utils/adminApi';
import { formatDateTime } from '../../../utils/dateFormat';
import { hint, rupeesFromPaise as money, COD_STATUS } from './financeText';

/**
 * Courier COD (Shiprocket). The courier collects the cash and Shiprocket later sends it to Bulkimart's bank.
 * A COD order shipped by Shiprocket is settled ONLY when finance records that remittance here: a Delivered scan
 * never counts as cash received. Each line is matched to its order by AWB on the server; seller earnings for the
 * order are released by the normal finance run once the full amount is recorded.
 */
const OUTCOME = {
  applied: ['Cash received in full', '#166534'],
  partial: ['Part received: rest still due', '#92400e'],
  excess: ['More than expected: finance review', '#b91c1c'],
  duplicate: ['Already recorded earlier', '#475569'],
  unmatched: ['No order has this AWB', '#b91c1c'],
  not_courier: ['Not a Shiprocket delivery', '#b91c1c'],
  not_delivered: ['Not delivered yet: re-apply after delivery', '#92400e'],
  no_finance_snapshot: ['Old order: needs finance review', '#92400e'],
  not_cod: ['Not a COD order', '#b91c1c'],
};
const REAPPLICABLE = ['not_delivered', 'unmatched'];
const today = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const emptyForm = () => ({ reference: '', remittedAt: today(), evidenceNote: '', lines: [{ awb: '', amount: '' }] });
const outcomeText = (outcome) => { const [text, color] = OUTCOME[outcome] || [outcome, '#334155']; return <span style={{ color, fontWeight: 600 }}>{text}</span>; };
// The latest outcome of every line, after any re-application attempts.
const latestLines = (remittance) => {
  const map = new Map((remittance.lines || []).map((line) => [line.awb, { ...line }]));
  for (const attempt of remittance.reapplications || []) for (const result of attempt.results || []) {
    const line = map.get(result.awb);
    if (line) map.set(result.awb, { ...line, outcome: result.outcome, detail: result.detail });
  }
  return [...map.values()];
};

/** "AWB amount" per line, separated by comma, tab or spaces (as copied from Shiprocket's remittance report). */
const parsePasted = (text) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
  const parts = line.split(/[,\t;]+|\s{1,}/).map((part) => part.trim()).filter(Boolean);
  const amount = parts.length > 1 ? parts[parts.length - 1].replace(/[₹,]/g, '') : '';
  return { awb: parts[0] || '', amount };
}).filter((line) => /^[A-Za-z0-9-]{4,64}$/.test(line.awb) && /^\d+(\.\d{1,2})?$/.test(line.amount));

export default function CourierCodPanel() {
  const generation = useRef(0);
  const [needsAction, setNeedsAction] = useState(true), [page, setPage] = useState(1);
  const [report, setReport] = useState(null), [remittances, setRemittances] = useState(null);
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const [form, setForm] = useState(emptyForm), [paste, setPaste] = useState(''), [result, setResult] = useState(null);
  const [reapply, setReapply] = useState(null), [expanded, setExpanded] = useState(null);

  const load = async () => {
    const current = ++generation.current;
    const [rep, rem] = await Promise.all([
      adminGet(`/finance/courier-cod/report?needsAction=${needsAction}&page=${page}`),
      adminGet('/finance/courier-cod/remittances?limit=20'),
    ]);
    if (current === generation.current) { setReport(rep.data); setRemittances(rem.data); }
  };
  useEffect(() => { setError(''); load().catch((e) => setError(e.message)); }, [needsAction, page]);

  const setLine = (index, patch) => setForm((f) => ({ ...f, lines: f.lines.map((line, i) => (i === index ? { ...line, ...patch } : line)) }));
  const addLines = (lines) => setForm((f) => {
    const kept = f.lines.filter((line) => line.awb.trim() || String(line.amount).trim());
    const known = new Set(kept.map((line) => line.awb.trim()));
    return { ...f, lines: [...kept, ...lines.filter((line) => !known.has(line.awb))] };
  });
  const addFromReport = (row) => {
    addLines([{ awb: row.shipment.awb, amount: String(row.amounts.outstandingPaise / 100) }]);
    setMessage(`Added ${row.shipment.awb}. Change the amount if Shiprocket sent a different figure.`);
  };
  const importPaste = () => {
    const lines = parsePasted(paste);
    if (!lines.length) { setError('No “AWB amount” lines found. Put one AWB and its amount on each line, e.g. 80218579265, 1250.00'); return; }
    addLines(lines); setPaste(''); setError(''); setMessage(`Added ${lines.length} line${lines.length > 1 ? 's' : ''} from the pasted report.`);
  };

  const lines = form.lines.filter((line) => line.awb.trim() || String(line.amount).trim());
  const totalPaise = lines.reduce((sum, line) => sum + Math.round((Number(line.amount) || 0) * 100), 0);

  const submit = async (event) => {
    event.preventDefault();
    setError(''); setMessage(''); setResult(null);
    if (!lines.length) { setError('Add at least one AWB and amount.'); return; }
    const bad = lines.find((line) => !line.awb.trim() || !/^\d+(\.\d{1,2})?$/.test(String(line.amount).trim()) || Number(line.amount) <= 0);
    if (bad) { setError(`Check the line for AWB “${bad.awb || '(empty)'}”: it needs an AWB and an amount above zero with at most 2 decimals.`); return; }
    setBusy(true);
    try {
      const res = await adminPost('/finance/courier-cod/remittances', {
        reference: form.reference.trim(), remittedAt: (form.remittedAt === today() ? new Date() : new Date(`${form.remittedAt}T12:00:00+05:30`)).toISOString(), evidenceNote: form.evidenceNote.trim(),
        lines: lines.map((line) => ({ awb: line.awb.trim(), amount: Number(line.amount) })),
      });
      setResult(res.data); setMessage(res.message || 'Remittance recorded'); setForm(emptyForm());
      await load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const submitReapply = async (event) => {
    event.preventDefault();
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await adminPost(`/finance/courier-cod/remittances/${reapply.id}/reapply`, { reason: reapply.reason.trim() });
      const applied = (res.data?.results || []).filter((row) => row.outcome === 'applied' || row.outcome === 'partial').length;
      setMessage(`${res.message || 'Re-applied'}: ${applied} of ${res.data?.results?.length || 0} line(s) now matched to delivered orders.`);
      setReapply(null); await load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const pages = report ? Math.max(1, Math.ceil(report.total / report.limit)) : 1;
  return <section className="finance-workflow"><h2>Courier COD (Shiprocket)</h2>
    <p>When a Shiprocket courier delivers a COD order, it collects the cash and Shiprocket later sends it to Bulkimart’s bank. Record each payout from Shiprocket here (Seller Remittance / COD remittance report, or the bank credit). Until it is recorded, the order stays “cash pending” and the seller’s earning for it is not released. Delivery alone never counts as cash received.</p>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status" className="finance-notice">{message}</p>}

    <div className="finance-panel">
      <h3>COD orders shipped by Shiprocket</h3>
      <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 13 }}><input type="checkbox" checked={needsAction} onChange={(e) => { setNeedsAction(e.target.checked); setPage(1); }} /> Only orders still waiting for cash</label>
      {!report ? <p role="status">Loading…</p> : <>
        <div className="finance-table" role="region" tabIndex={0} aria-label="Courier COD orders"><table><thead><tr>{['Order', 'AWB', 'Delivery', 'Expected', 'Received', 'Still due', 'Cash', 'What to do', ''].map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>
          {report.rows.map((row) => <tr key={row.orderId}>
            <td>{row.orderNo}</td><td>{row.shipment.awb || '—'}</td>
            <td>{row.orderStatus}{row.shipment.tracking ? <small style={{ display: 'block', color: '#64748b' }}>{row.shipment.tracking}</small> : null}</td>
            <td>{money(row.amounts.grossCodPaise)}</td><td>{money(row.amounts.remittedPaise)}</td><td>{money(row.amounts.outstandingPaise)}</td>
            <td>{COD_STATUS[row.cashStatus] || row.cashStatus}</td><td>{row.action}</td>
            <td>{row.orderStatus === 'delivered' && row.shipment.awb && row.amounts.outstandingPaise > 0 && <button type="button" onClick={() => addFromReport(row)}>Add to remittance</button>}</td>
          </tr>)}
          {!report.rows.length && <tr><td colSpan={9}>{needsAction ? 'No Shiprocket COD order is waiting for cash.' : 'No COD orders have been shipped with Shiprocket yet.'}</td></tr>}
        </tbody></table></div>
        {report.total > report.limit && <div><button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button> {`Page ${page} of ${pages}`} <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>}
      </>}
    </div>

    <form className="finance-panel" onSubmit={submit}>
      <h3>Record a Shiprocket COD remittance</h3>
      <div className="finance-grid">
        <label>Remittance reference<input required minLength={3} maxLength={100} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />{hint('The remittance ID or bank UTR from Shiprocket. Each reference can be recorded only once.', 'CRF-2026-12-23 or UTR 4123…')}</label>
        <label>Date received<input type="date" required max={today()} value={form.remittedAt} onChange={(e) => setForm({ ...form, remittedAt: e.target.value })} /></label>
        <label>Evidence<input required minLength={5} maxLength={500} value={form.evidenceNote} onChange={(e) => setForm({ ...form, evidenceNote: e.target.value })} />{hint('Where you saw it.', 'Shiprocket COD remittance report, credited to IndusInd on 23 Dec')}</label>
      </div>
      <h4 style={{ margin: '14px 0 6px' }}>Lines (one per AWB)</h4>
      <div className="finance-table"><table><thead><tr><th>AWB</th><th>Amount sent (₹)</th><th /></tr></thead><tbody>
        {form.lines.map((line, index) => <tr key={index}>
          <td><input aria-label={`AWB ${index + 1}`} maxLength={64} value={line.awb} onChange={(e) => setLine(index, { awb: e.target.value })} /></td>
          <td><input aria-label={`Amount ${index + 1}`} type="number" min="0.01" step="0.01" value={line.amount} onChange={(e) => setLine(index, { amount: e.target.value })} /></td>
          <td><button type="button" onClick={() => setForm((f) => ({ ...f, lines: f.lines.length > 1 ? f.lines.filter((_, i) => i !== index) : [{ awb: '', amount: '' }] }))}>Remove</button></td>
        </tr>)}
      </tbody></table></div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '8px 0' }}>
        <button type="button" onClick={() => setForm((f) => ({ ...f, lines: [...f.lines, { awb: '', amount: '' }] }))}>Add line</button>
        <strong>Total: {money(totalPaise)} · {lines.length} line{lines.length === 1 ? '' : 's'}</strong>
      </div>
      <label style={{ display: 'block' }}>Paste from Shiprocket’s report (optional)
        <textarea rows={3} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'80218579265, 1250.00\n80218579270, 499'} style={{ width: '100%' }} />
        {hint('One AWB and its amount per line, copied from the remittance report or Excel.')}
      </label>
      <button type="button" onClick={importPaste} disabled={!paste.trim()}>Add pasted lines</button>
      <div style={{ marginTop: 12 }}><button disabled={busy}>{busy ? 'Saving…' : 'Record remittance'}</button></div>
      {hint('Enter what Shiprocket actually sent for each AWB. If it is less than expected, the order shows “part received” and waits for the rest or a finance review; nothing is written off automatically.')}
    </form>

    {result && <div className="finance-panel" role="status"><h3>Result · {result.reference}</h3>
      <div className="finance-table"><table><thead><tr><th>AWB</th><th>Amount</th><th>Result</th></tr></thead><tbody>
        {(result.lines || []).map((line) => <tr key={line.awb}><td>{line.awb}</td><td>{money(line.amountPaise)}</td><td>{outcomeText(line.outcome)}{line.detail ? <small style={{ display: 'block', color: '#64748b' }}>{line.detail}</small> : null}</td></tr>)}
      </tbody></table></div></div>}

    <div className="finance-panel">
      <h3>Recorded remittances</h3>
      {!remittances ? <p role="status">Loading…</p> : <div className="finance-table" role="region" tabIndex={0} aria-label="Recorded remittances"><table><thead><tr>{['Reference', 'Received', 'Total', 'Lines', 'Waiting', ''].map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>
        {remittances.rows.map((row) => {
          const latest = latestLines(row);
          const waiting = latest.filter((line) => REAPPLICABLE.includes(line.outcome)).length;
          return <React.Fragment key={row._id}>
            <tr>
              <td>{row.reference}<small style={{ display: 'block', color: '#64748b' }}>{row.evidenceNote}</small></td>
              <td>{formatDateTime(row.remittedAt)}</td><td>{money(row.totalPaise)}</td><td>{latest.length}</td>
              <td>{waiting ? <span style={{ color: '#92400e', fontWeight: 600 }}>{waiting} not matched yet</span> : 'None'}</td>
              <td><button type="button" onClick={() => setExpanded(expanded === row._id ? null : row._id)}>{expanded === row._id ? 'Hide' : 'Lines'}</button>
                {waiting > 0 && <button type="button" onClick={() => setReapply({ id: row._id, reference: row.reference, reason: '' })}>Re-apply</button>}</td>
            </tr>
            {expanded === row._id && <tr><td colSpan={6}>{latest.map((line) => <div key={line.awb} style={{ fontSize: 12.5, padding: '2px 0' }}>{line.awb} · {money(line.amountPaise)} · {outcomeText(line.outcome)}</div>)}</td></tr>}
          </React.Fragment>;
        })}
        {!remittances.rows.length && <tr><td colSpan={6}>No remittance recorded yet.</td></tr>}
      </tbody></table></div>}
    </div>

    {reapply && <form className="finance-panel" onSubmit={submitReapply}>
      <h3>Re-apply · {reapply.reference}</h3>
      <p>Tries again only the lines that could not be matched (not delivered yet, or no order had the AWB). Lines already applied are never counted twice.</p>
      <label>Reason<input required minLength={5} maxLength={500} value={reapply.reason} onChange={(e) => setReapply({ ...reapply, reason: e.target.value })} placeholder="Orders are now marked delivered" /></label>
      <div><button disabled={busy}>Re-apply lines</button><button type="button" onClick={() => setReapply(null)}>Cancel</button></div>
    </form>}
  </section>;
}
