import React, { useCallback, useEffect, useState } from 'react';
import { adminGet } from '../../../utils/adminApi';

/** Small building blocks shared by the Access & Security screens (styles from FbbTab.css). */
export const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export const day = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : '—');
export const who = (a) => (a ? `${a.name || '—'}${a.email ? ` (${a.email})` : ''}` : '—');

export function Badge({ tone = 'is-info', children }) { return <span className={`fbb-badge ${tone}`}>{children}</span>; }
export const Btn = ({ primary, className = '', ...props }) => <button type="button" className={`fbb-btn${primary ? ' is-primary' : ''} ${className}`.trim()} {...props} />;
export const CardHead = ({ title, children, action }) => (
  <div className="fbb-card-head"><div><h3>{title}</h3>{children && <p>{children}</p>}</div>{action && <div className="fbb-card-action">{action}</div>}</div>
);
export function Table({ columns, rows, empty = 'Nothing here.' }) {
  if (!rows?.length) return <p className="fbb-empty">{empty}</p>;
  return (
    <div className="fbb-table-wrap">
      <table className="fbb-table">
        <thead><tr>{columns.map(([label], i) => <th key={label || `c${i}`}>{label}</th>)}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={row._id || i}>{columns.map(([label, render], c) => <td key={label || `c${c}`}>{render(row)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}
export function useLoad(path) {
  const [state, setState] = useState({ data: null, meta: {}, error: '' });
  const reload = useCallback(async () => {
    if (!path) return;
    try { const res = await adminGet(path); setState({ data: res.data, meta: res.meta || {}, error: '' }); }
    catch (e) { setState({ data: null, meta: {}, error: e.message || 'Could not load' }); }
  }, [path]);
  useEffect(() => { reload(); }, [reload]);
  return { ...state, reload };
}
export const Refused = ({ error }) => (error ? <p role="alert" className="fbb-empty" style={{ color: '#b42318' }}>{error}</p> : null);
