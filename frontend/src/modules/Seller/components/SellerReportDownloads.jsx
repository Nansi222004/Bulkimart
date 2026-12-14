import React, { useState } from 'react';
import { apiUrl } from '../../../utils/api';
import { getPortalToken } from '../../../utils/portalSession';

// Month in India time, as YYYY-MM.
const thisMonth = () => new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 7);

const REPORTS = [
  { kind: 'gst', title: 'GST Report', hint: 'Every invoice and credit note line for the month, with taxable value, CGST, SGST and IGST.', monthly: true },
  { kind: 'tax_invoices', title: 'Tax Invoice', hint: 'One row per tax invoice and credit note issued in the month, with its totals.', monthly: true },
  { kind: 'bulkimart_charges', title: 'Supplier Tax Invoice (Bulkimart charges)', hint: 'Commission Bulkimart charged you in the month and the GST on it, plus TCS and TDS, order by order.', monthly: true },
  { kind: 'revenue', title: 'Revenue Report', hint: 'Delivered orders in the month: item sales, discounts, commission, TCS, TDS and your net earning.', monthly: true },
  { kind: 'payments', title: 'Payments to Date', hint: 'Every payout Bulkimart has sent to your bank account.' },
  { kind: 'outstanding', title: 'Outstanding Payments', hint: 'Money earned but not yet paid out, order by order.' },
  { kind: 'reviews', title: 'Product Reviews', hint: 'Every customer review of your products: rating, comment and whether it is published.' },
];

// Downloads (CSV, opens in Excel or Google Sheets) through a short-lived signed link.
export default function SellerReportDownloads() {
  const [month, setMonth] = useState(thisMonth), [busy, setBusy] = useState(''), [message, setMessage] = useState(null);
  const download = async report => {
    setBusy(report.kind); setMessage(null);
    try {
      const res = await fetch(apiUrl(`/api/sellers/reports/${report.kind}/link`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getPortalToken('seller')}` },
        body: JSON.stringify(report.monthly ? { month } : {}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.data?.path) throw new Error(json.message || 'The report could not be prepared');
      const link = document.createElement('a');
      link.href = apiUrl(json.data.path); link.rel = 'noopener';
      document.body.appendChild(link); link.click(); link.remove();
      setMessage({ text: `${report.title} is downloading.` });
    } catch (e) { setMessage({ text: e.message, error: true }); } finally { setBusy(''); }
  };
  return <section aria-labelledby="seller-downloads" style={{ padding: 16, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, marginBottom: 20 }}>
    <h2 id="seller-downloads" style={{ margin: '0 0 6px', fontSize: 17 }}>Download reports</h2>
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, margin: '4px 0 12px' }}>
      Month for GST and Revenue
      <input type="month" value={month} max={thisMonth()} onChange={e => setMonth(e.target.value || thisMonth())} style={{ padding: '6px 8px', border: '1px solid #cbd5e1', borderRadius: 8 }} />
    </label>
    <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))' }}>
      {REPORTS.map(report => <div key={report.kind} style={{ border: '1px solid #e2e8f0', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <strong style={{ fontSize: 14 }}>{report.title}</strong>
        <span style={{ color: '#64748b', fontSize: 12, flex: 1 }}>{report.hint}</span>
        <button type="button" className="seller-tab-btn active" disabled={!!busy} onClick={() => download(report)}>
          {busy === report.kind ? 'Preparing…' : report.monthly ? `Download ${month}` : 'Download'}
        </button>
      </div>)}
    </div>
    {message && <p role={message.error ? 'alert' : 'status'} style={{ margin: '10px 0 0', fontSize: 13, color: message.error ? '#b91c1c' : '#15803d' }}>{message.text}</p>}
  </section>;
}
