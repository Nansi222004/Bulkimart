import React, { useEffect, useState } from 'react';
import { adminGet } from '../../../utils/adminApi';

/**
 * How riders rated a customer (shop deliveries and parcels). Private to the team: the customer never sees it.
 * Backend: GET /api/admin/users/:id/rider-ratings, customerRating.service.js.
 */
const stars = (n) => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));

/** Average, count and a warning when riders rated the customer low several times. */
export function RiderRatingBadge({ summary }) {
  if (!summary?.count) return <span style={{ color: 'var(--admin-text-muted)' }}>Not rated yet</span>;
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ color: '#d97706', letterSpacing: 1 }} aria-hidden="true">{stars(summary.average)}</span>
      <strong>{Number(summary.average).toFixed(1)}</strong>
      <span style={{ color: 'var(--admin-text-muted)' }}>({summary.count} rating{summary.count === 1 ? '' : 's'})</span>
      {summary.flagged && (
        <span className="admin-status-pill" style={{ background: '#fee2e2', color: '#b91c1c' }}>
          {summary.low} low ratings · check this customer
        </span>
      )}
    </span>
  );
}

/** The panel in the customer's profile: summary and the latest ratings with reasons. */
export function CustomerRiderRatings({ userId }) {
  const [state, setState] = useState({ loading: true, error: '', data: null });
  useEffect(() => {
    let live = true;
    setState({ loading: true, error: '', data: null });
    adminGet(`/users/${userId}/rider-ratings`)
      .then(({ data }) => { if (live) setState({ loading: false, error: '', data }); })
      .catch((e) => { if (live) setState({ loading: false, error: e.message || 'Could not load rider ratings', data: null }); });
    return () => { live = false; };
  }, [userId]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <span className="admin-item-label" style={{ fontWeight: 800 }}>Rated by riders (private)</span>
      {state.loading ? <span style={{ fontSize: 12.5, color: 'var(--admin-text-muted)' }}>Loading…</span>
        : state.error ? <span style={{ fontSize: 12.5, color: '#b91c1c' }}>{state.error}</span>
          : <>
            <RiderRatingBadge summary={state.data?.summary} />
            {(state.data?.recent || []).map((r, i) => (
              <div key={i} style={{ border: '1px solid var(--admin-border-color)', borderRadius: 10, padding: '8px 12px', fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 3 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span><strong style={{ color: r.rating <= 2 ? '#b91c1c' : '#d97706' }}>{stars(r.rating)}</strong> · {r.job}</span>
                  <span style={{ color: 'var(--admin-text-muted)' }}>{r.ratedAt ? new Date(r.ratedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : ''}</span>
                </div>
                <span style={{ color: 'var(--admin-text-muted)' }}>By {r.rider}</span>
                {r.tagLabels?.length > 0 && <span>{r.tagLabels.join(' · ')}</span>}
                {r.note && <span style={{ fontStyle: 'italic' }}>“{r.note}”</span>}
              </div>
            ))}
          </>}
    </div>
  );
}
