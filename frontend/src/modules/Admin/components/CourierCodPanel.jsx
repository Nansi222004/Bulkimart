import React, { useEffect, useRef, useState } from 'react';
import { adminGet, adminPost } from '../../../utils/adminApi';
import { formatDateTime } from '../../../utils/dateFormat';
import { hint, rupeesFromPaise as money, COD_STATUS } from './financeText';
import './CourierCodPanel.css';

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
  // The form stays folded until there is something to record.
  const [recordOpen, setRecordOpen] = useState(false), formRef = useRef(null);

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
    setRecordOpen(true);
    setTimeout(() => formRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }), 0);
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
  return <section className="finance-workflow courier-cod">
    <div><h2>Courier COD (Shiprocket)</h2>
    <p className="courier-cod-intro">Record the COD money Shiprocket sends to Bulkimart’s bank.</p>
    <details className="courier-cod-help"><summary>How it works</summary>
      <p className="courier-cod-intro">The courier collects the cash and Shiprocket later sends it to Bulkimart’s bank. Record each payout from Shiprocket’s COD remittance report or the bank credit. Until then the order stays “cash pending” and the seller’s earning is not released. Delivery alone never counts as cash received.</p></details></div>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status" className="finance-notice">{message}</p>}

    <div className="finance-panel">
      <div className="courier-cod-head"><h3>COD orders shipped by Shiprocket</h3>
        <label className="courier-cod-check"><input type="checkbox" checked={needsAction} onChange={(e) => { setNeedsAction(e.target.checked); setPage(1); }} /> Only orders still waiting for cash</label></div>
      {!report ? <p role="status">Loading…</p> : <>
        {!report.rows.length ? <p className="courier-cod-empty">{needsAction ? 'No Shiprocket COD order is waiting for cash.' : 'No COD orders have been shipped with Shiprocket yet.'}</p>
        : <div className="finance-table courier-cod-orders" role="region" tabIndex={0} aria-label="Courier COD orders"><table><thead><tr>{['Order', 'AWB', 'Delivery', 'Expected', 'Received', 'Still due', 'Cash', ''].map((h) => <th key={h} className={['Expected', 'Received', 'Still due'].includes(h) ? 'is-money' : undefined}>{h}</th>)}</tr></thead><tbody>
          {report.rows.map((row) => <tr key={row.orderId}>
            <td>{row.orderNo}</td><td>{row.shipment.awb || '—'}</td>
            <td><span className="finance-capitalize">{String(row.orderStatus || '').replaceAll('_', ' ')}</span>{row.shipment.tracking ? <small>{row.shipment.tracking}</small> : null}</td>
            <td className="is-money">{money(row.amounts.grossCodPaise)}</td><td className="is-money">{money(row.amounts.remittedPaise)}</td><td className="is-money">{money(row.amounts.outstandingPaise)}</td>
            <td className="is-todo">{COD_STATUS[row.cashStatus] || row.cashStatus}{row.action ? <small>{row.action}</small> : null}</td>
            <td className="is-action">{row.orderStatus === 'delivered' && row.shipment.awb && row.amounts.outstandingPaise > 0 && <button type="button" onClick={() => addFromReport(row)}>Add to remittance</button>}</td>
          </tr>)}
        </tbody></table></div>}
        {report.total > report.limit && <div className="courier-cod-actions"><button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button> {`Page ${page} of ${pages}`} <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>}
      </>}
    </div>

    <details ref={formRef} className="finance-panel courier-cod-record" open={recordOpen} onToggle={(e) => setRecordOpen(e.currentTarget.open)}>
      <summary>Record a Shiprocket COD remittance</summary>
      <form onSubmit={submit}>
      <div className="finance-grid">
        <label>Remittance reference<input required minLength={3} maxLength={100} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />{hint('The remittance ID or bank UTR from Shiprocket. Each reference can be recorded only once.', 'CRF-2026-12-23 or UTR 4123…')}</label>
        <label>Date received<input type="date" required max={today()} value={form.remittedAt} onChange={(e) => setForm({ ...form, remittedAt: e.target.value })} /></label>
        <label>Evidence<input required minLength={5} maxLength={500} value={form.evidenceNote} onChange={(e) => setForm({ ...form, evidenceNote: e.target.value })} />{hint('Where you saw it.', 'Shiprocket COD remittance report, credited to IndusInd on 23 Dec')}</label>
      </div>
      <div className="courier-cod-block"><h4>Lines (one per AWB)</h4>
      <div className="finance-table courier-cod-lines"><table><thead><tr><th>AWB</th><th>Amount sent (₹)</th><th /></tr></thead><tbody>
        {form.lines.map((line, index) => <tr key={index}>
          <td><input aria-label={`AWB ${index + 1}`} maxLength={64} value={line.awb} onChange={(e) => setLine(index, { awb: e.target.value })} /></td>
          <td><input aria-label={`Amount ${index + 1}`} type="number" min="0.01" step="0.01" value={line.amount} onChange={(e) => setLine(index, { amount: e.target.value })} /></td>
          <td className="is-action"><button type="button" onClick={() => setForm((f) => ({ ...f, lines: f.lines.length > 1 ? f.lines.filter((_, i) => i !== index) : [{ awb: '', amount: '' }] }))}>Remove</button></td>
        </tr>)}
      </tbody></table></div>
      <div className="courier-cod-actions">
        <button type="button" onClick={() => setForm((f) => ({ ...f, lines: [...f.lines, { awb: '', amount: '' }] }))}>Add line</button>
        <strong>Total: {money(totalPaise)} · {lines.length} line{lines.length === 1 ? '' : 's'}</strong>
      </div></div>
      <details className="courier-cod-help"><summary>Paste many lines from Shiprocket’s report</summary>
      <div className="courier-cod-block"><label>AWB and amount
        <textarea rows={3} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'80218579265, 1250.00\n80218579270, 499'} />
        {hint('One AWB and its amount per line, copied from the remittance report or Excel.')}
      </label>
      <div className="courier-cod-actions"><button type="button" onClick={importPaste} disabled={!paste.trim()}>Add pasted lines</button></div></div></details>
      <div className="courier-cod-submit"><button className="is-primary" disabled={busy}>{busy ? 'Saving…' : 'Record remittance'}</button>
      {hint('Enter what Shiprocket actually sent. If it is less than expected, the order shows “part received” and waits for the rest.')}</div>
      </form>
    </details>

    {result && <div className="finance-panel" role="status"><h3>Result · {result.reference}</h3>
      <div className="finance-table"><table><thead><tr><th>AWB</th><th className="is-money">Amount</th><th>Result</th></tr></thead><tbody>
        {(result.lines || []).map((line) => <tr key={line.awb}><td>{line.awb}</td><td className="is-money">{money(line.amountPaise)}</td><td>{outcomeText(line.outcome)}{line.detail ? <small>{line.detail}</small> : null}</td></tr>)}
      </tbody></table></div></div>}

    <div className="finance-panel">
      <h3>Recorded remittances</h3>
      {!remittances ? <p role="status">Loading…</p> : !remittances.rows.length ? <p className="courier-cod-empty">No remittance recorded yet.</p> : <div className="finance-table courier-cod-history" role="region" tabIndex={0} aria-label="Recorded remittances"><table><thead><tr>{['Reference', 'Received', 'Total', 'Lines', 'Waiting', ''].map((h) => <th key={h} className={h === 'Total' ? 'is-money' : undefined}>{h}</th>)}</tr></thead><tbody>
        {remittances.rows.map((row) => {
          const latest = latestLines(row);
          const waiting = latest.filter((line) => REAPPLICABLE.includes(line.outcome)).length;
          return <React.Fragment key={row._id}>
            <tr>
              <td>{row.reference}<small>{row.evidenceNote}</small></td>
              <td>{formatDateTime(row.remittedAt)}</td><td className="is-money">{money(row.totalPaise)}</td><td>{latest.length}</td>
              <td>{waiting ? <span style={{ color: '#92400e', fontWeight: 600 }}>{waiting} not matched yet</span> : 'None'}</td>
              <td className="is-action"><div className="courier-cod-actions"><button type="button" onClick={() => setExpanded(expanded === row._id ? null : row._id)}>{expanded === row._id ? 'Hide' : 'Lines'}</button>
                {waiting > 0 && <button type="button" onClick={() => setReapply({ id: row._id, reference: row.reference, reason: '' })}>Re-apply</button>}</div></td>
            </tr>
            {expanded === row._id && <tr><td colSpan={6}>{latest.map((line) => <div key={line.awb} className="courier-cod-line">{line.awb} · {money(line.amountPaise)} · {outcomeText(line.outcome)}</div>)}</td></tr>}
          </React.Fragment>;
        })}
      </tbody></table></div>}
    </div>

    {reapply && <form className="finance-panel" onSubmit={submitReapply}>
      <h3>Re-apply · {reapply.reference}</h3>
      <p>Tries again only the lines that could not be matched (not delivered yet, or no order had the AWB). Lines already applied are never counted twice.</p>
      <label>Reason<input required minLength={5} maxLength={500} value={reapply.reason} onChange={(e) => setReapply({ ...reapply, reason: e.target.value })} placeholder="Orders are now marked delivered" /></label>
      <div className="courier-cod-actions"><button className="is-primary" disabled={busy}>Re-apply lines</button><button type="button" onClick={() => setReapply(null)}>Cancel</button></div>
    </form>}
  </section>;
}
