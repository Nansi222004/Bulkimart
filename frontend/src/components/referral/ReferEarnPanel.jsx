import React, { useCallback, useEffect, useState } from 'react';
import { apiUrl } from '../../utils/api';
import { feedback } from '../../utils/feedback';
import './referral.css';

// Referral & Earn on the website (customer profile, seller panel, rider earnings). Everything shown — rewards, steps,
// code, share text — comes from GET /api/referrals/me for the signed-in portal; nothing is fixed here.
// tokenKey: which session to use ('userToken' | 'sellerToken' | 'deliveryToken'); the server picks the programme from it.

const rupees = (paise) => `₹${((Number(paise) || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const STATUS = { active: 'In progress', completed: 'Finished', under_review: 'Under review', cancelled: 'Cancelled' };
const STEP_TEXT = { earned: 'Earned', waiting: 'Reached — being checked', locked: 'Not yet', expired: 'Time ran out', reversed: 'Taken back', rejected: 'Not paid' };
const PEOPLE = { customer: 'Friends', seller: 'Sellers referred', rider: 'Riders referred' };

export async function referralRequest(tokenKey, path, { method = 'GET', body } = {}) {
  const res = await fetch(apiUrl(`/api/referrals${path}`), {
    method,
    headers: { Authorization: `Bearer ${localStorage.getItem(tokenKey) || ''}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.success === false) throw new Error(json.message || 'Request failed');
  return json.data ?? null;
}

function StepsList({ steps }) {
  return <div className="refer-steps">{steps.map((s) => (
    <div key={s.key || s.step || s.label} className={`refer-step ${s.state === 'earned' ? 'is-earned' : ''}`}>
      <span>{s.label}</span>
      <strong>{rupees(s.rewardPaise)}{s.state ? <small> · {STEP_TEXT[s.state] || s.state}</small> : null}</strong>
    </div>
  ))}</div>;
}

export default function ReferEarnPanel({ tokenKey }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  const [scheme, setScheme] = useState(null);

  const load = useCallback(async () => {
    try { setData(await referralRequest(tokenKey, '/me')); setError(''); }
    catch (e) { setError(e.message || 'Could not load Refer & Earn.'); }
  }, [tokenKey]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!scheme && data?.offer?.schemes?.length) setScheme(data.offer.schemes[0].key); }, [data, scheme]);

  const copy = async (text, what) => {
    try { await navigator.clipboard.writeText(text); feedback.notify(`${what} copied`, { type: 'success' }); }
    catch { feedback.notify(`Could not copy the ${what.toLowerCase()}`, { type: 'error' }); }
  };
  const share = async () => {
    const text = data.share.message;
    if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e?.name === 'AbortError') return; } }
    copy(text, 'Invite message');
  };

  if (!data) return <section className="refer-panel"><p className="refer-muted">{error ? <>{error} <button type="button" className="refer-link" onClick={load}>Retry</button></> : 'Loading Refer & Earn…'}</p></section>;

  const schemes = data.offer?.schemes;
  const chosen = schemes?.find((s) => s.key === scheme);
  return (
    <section className="refer-panel">
      <div className="refer-totals">
        <div><span>Earned</span><strong>{rupees(data.totals.earnedPaise)}</strong></div>
        <div><span>Waiting</span><strong>{rupees(data.totals.waitingPaise)}</strong></div>
        <div><span>{PEOPLE[data.programme] || 'Referred'}</span><strong>{data.totals.referrals}</strong></div>
      </div>

      {!data.canRefer ? <p className="refer-notice">{data.reason || 'Referrals are not open right now.'}</p> : (
        <div className="refer-card">
          {schemes ? <>
            <h3>Who are you referring?</h3>
            <div className="refer-schemes" role="radiogroup">
              {schemes.map((s) => (
                <button type="button" key={s.key} role="radio" aria-checked={scheme === s.key} className={`refer-scheme ${scheme === s.key ? 'is-on' : ''}`} onClick={() => setScheme(s.key)}>
                  <strong>{s.name}</strong>
                  <span>Earn up to <b>{rupees(s.upToPaise)}</b> per rider</span>
                  <small>{s.vehicleLabels.join(', ')}</small>
                </button>
              ))}
            </div>
            {chosen ? <StepsList steps={chosen.milestones.map((m, i) => ({ key: i, label: `${m.deliveries} deliveries within ${m.days} day${m.days === 1 ? '' : 's'} of approval`, rewardPaise: m.rewardPaise }))} /> : null}
          </> : <>
            <h3>Invite and earn up to {rupees(data.offer?.upToPaise)} each</h3>
            <StepsList steps={data.offer?.steps || []} />
            {data.offer?.expiryDays ? <p className="refer-muted">Your friend has {data.offer.expiryDays} days from joining to finish each step.</p> : null}
          </>}
          <button type="button" className="refer-code" onClick={() => copy(data.share.code, 'Code')} aria-label={`Copy referral code ${data.share.code}`}>
            <span>Your referral code · click to copy</span><strong>{data.share.code}</strong>
          </button>
          <div className="refer-actions">
            <button type="button" className="refer-primary" onClick={share}>Share invite</button>
            <button type="button" className="refer-secondary" onClick={() => copy(data.share.webLink, 'Link')}>Copy link</button>
          </div>
          {data.termsNote ? <p className="refer-muted">{data.termsNote}</p> : null}
        </div>
      )}

      <div className="refer-card">
        <h3>Your referrals</h3>
        {!data.referrals.length ? <p className="refer-muted">People who join with your code appear here with their progress.</p> : null}
        {data.referrals.map((r) => (
          <div key={r._id} className="refer-row">
            <button type="button" className="refer-row-head" aria-expanded={open === r._id} onClick={() => setOpen(open === r._id ? null : r._id)}>
              <span><strong>{r.name}</strong> <small>{r.phone}</small><br /><small>Joined {new Date(r.joinedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} · {STATUS[r.status] || r.status}{r.schemeName ? ` · ${r.schemeName}` : ''}</small></span>
              <span className="refer-row-money"><strong>{rupees(r.earnedPaise)}</strong><small>of {rupees(r.upToPaise)} {open === r._id ? '▴' : '▾'}</small></span>
            </button>
            {open === r._id ? <div className="refer-row-body">
              {r.status === 'under_review' ? <p className="refer-notice">Being checked by Bulkimart. Rewards wait until it is cleared.</p> : null}
              {r.note ? <p className="refer-muted">{r.note}</p> : null}
              {data.programme === 'rider' ? <p className="refer-muted">{r.onboarded ? `Approved ${new Date(r.startedAt).toLocaleDateString('en-IN')} · ${r.deliveries || 0} deliveries so far` : 'Waiting for Bulkimart to approve them'}</p> : null}
              <StepsList steps={r.steps} />
            </div> : null}
          </div>
        ))}
        <p className="refer-muted">Rewards follow the terms on offer when your friend joined.</p>
      </div>
    </section>
  );
}

/** Registration: who referred this person, or a box to add a code they skipped (accepted only before submitting). */
export function ReferralCodeBox({ tokenKey, who = 'friend' }) {
  const [joined, setJoined] = useState(undefined);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setJoined(await referralRequest(tokenKey, '/joined')); } catch { setJoined(null); }
  }, [tokenKey]);
  useEffect(() => { load(); }, [load]);
  const apply = async () => {
    setBusy(true); setError('');
    try {
      const { getPushDeviceId } = await import('../../utils/firebaseMessaging');
      await referralRequest(tokenKey, '/apply', { method: 'POST', body: { code, deviceId: getPushDeviceId() } });
      feedback.notify('Referral code added', { type: 'success' });
      await load();
    } catch (e) { setError(e.message || 'Could not add the code.'); } finally { setBusy(false); }
  };
  if (joined === undefined) return null;
  if (joined) return <div className="refer-card"><p className="refer-muted">Referred by <strong>{joined.referrerName}</strong> (code {joined.code}).</p></div>;
  return (
    <div className="refer-card">
      <h3>Have a referral code?</h3>
      <p className="refer-muted">If a {who} invited you, add their code before you submit your application.</p>
      <div className="refer-actions">
        <input className="refer-input" aria-label="Referral code" placeholder="Referral code" value={code}
          onChange={(e) => { setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)); setError(''); }} />
        <button type="button" className="refer-secondary" disabled={busy || code.length < 4} onClick={apply}>{busy ? 'Adding…' : 'Add code'}</button>
      </div>
      {error ? <p className="refer-error" role="alert">{error}</p> : null}
    </div>
  );
}
