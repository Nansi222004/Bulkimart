import React, { useCallback, useEffect, useState } from 'react';
import { adminGet, adminPut } from '../../../utils/adminApi';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';

const GROUPS = [
  ['Support', 'Shown on the Contact page. Use an email your team really answers.', [
    ['supportEmail', 'Support email', { maxLength: 254, type: 'email' }],
    ['supportHours', 'Support hours (optional)', { maxLength: 120, placeholder: 'Monday to Saturday, 10 am to 6 pm' }],
  ]],
  ['Become a Seller page', 'The joining fee is shown automatically from your finance settings.', [
    ['sellerFeesNote', 'Commission and other charges (optional)', { area: true, maxLength: 600 }],
  ]],
  ['App links', 'Leave an App Store box empty until that iPhone app is live. Its button stays hidden.', [
    ['playCustomer', 'Customer app on Google Play', { type: 'url' }],
    ['playSeller', 'Seller app on Google Play', { type: 'url' }],
    ['playDelivery', 'Delivery app on Google Play', { type: 'url' }],
    ['appStoreCustomer', 'Customer app on App Store', { type: 'url' }],
    ['appStoreSeller', 'Seller app on App Store', { type: 'url' }],
    ['appStoreDelivery', 'Delivery app on App Store', { type: 'url' }],
  ]],
];
// Edited on their own pages, so they are only shown here.
const SHARED = [
  ['legalName', 'Legal business name', '/admin/reports?report=tax', 'Tax reports → Tax settings'],
  ['address', 'Business address', '/admin/reports?report=tax', 'Tax reports → Tax settings'],
  ['supportPhone', 'Support phone', '/admin/helpline-settings', 'Helpline & SOS Settings'],
];
const input = { width: '100%', minHeight: 44, padding: '10px 12px', border: '1px solid #cbd5e1', borderRadius: 10, font: 'inherit', fontSize: 14, boxSizing: 'border-box' };

export default function WebsiteDetailsTab() {
  const ui = useFeedback();
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try { setForm((await adminGet('/site-info')).data); } catch (err) { setError(err.message || 'Could not load the website details.'); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async (event) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      setForm((await adminPut('/site-info', form)).data);
      ui.notify('Website details saved. They are live now.', { type: 'success' });
    } catch (err) {
      ui.notify(err.message || 'Could not save the website details.', { type: 'error' });
    } finally { setSaving(false); }
  };

  if (error) return <div role="alert" style={{ padding: 24 }}><p>{error}</p><button type="button" onClick={load}>Try again</button></div>;
  if (!form) return <p role="status" style={{ padding: 24 }}>Loading website details…</p>;
  return <form onSubmit={save} style={{ padding: 24, maxWidth: 820, display: 'grid', gap: 16, textAlign: 'left', color: '#0f172a' }}>
    <header><h2 style={{ margin: 0, fontSize: 20 }}>Website footer &amp; contact</h2></header>
    <section style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: 20 }}>
      <h3 style={{ margin: 0, fontSize: 16 }}>Taken from your other settings</h3>
      <p style={{ margin: '4px 0 14px', fontSize: 13, color: '#64748b' }}>Everyone can see these on the website. Change them on their own page and the website updates too.</p>
      <dl style={{ display: 'grid', gap: 12, margin: 0, fontSize: 14 }}>
        {SHARED.map(([key, label, href, page]) => <div key={key}>
          <dt style={{ fontSize: 13, fontWeight: 700 }}>{label}</dt>
          <dd style={{ margin: '2px 0 0', whiteSpace: 'pre-line' }}>{form[key] || 'Not set yet, so the website does not show it.'} <a href={href}>Change in {page}</a></dd>
        </div>)}
      </dl>
    </section>
    {GROUPS.map(([title, hint, fields]) => <section key={title} style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: 20 }}>
      <h3 style={{ margin: 0, fontSize: 16 }}>{title}</h3>
      <p style={{ margin: '4px 0 14px', fontSize: 13, color: '#64748b' }}>{hint}</p>
      <div style={{ display: 'grid', gap: 14 }}>
        {fields.map(([key, label, { area, ...props }]) => {
          const Field = area ? 'textarea' : 'input';
          return <label key={key} style={{ display: 'grid', gap: 5, fontSize: 13, fontWeight: 700 }}>{label}
            <Field style={input} rows={area ? 3 : undefined} disabled={saving} value={form[key] || ''} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} {...props} />
          </label>;
        })}
      </div>
    </section>)}
    <div><button type="submit" disabled={saving} aria-busy={saving} style={{ minHeight: 44, padding: '0 24px', border: 0, borderRadius: 10, background: '#0891b2', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>{saving ? 'Saving…' : 'Save and publish'}</button></div>
  </form>;
}
