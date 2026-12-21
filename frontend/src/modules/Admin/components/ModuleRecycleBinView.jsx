import React, { useState } from 'react';
import RecycleBinTab from './RecycleBinTab';
import AuditLogTab from './AuditLogTab';
import './FbbTab.css';

export default function ModuleRecycleBinView({ module, label = 'Records', showActivity = true, children }) {
  const [tab, setTab] = useState('active');

  return (
    <div>
      <div className="fbb-ws" style={{ padding: '0 0 4px 0' }}>
        <nav className="fbb-tabs" aria-label={`${label} workspace views`}>
          <button
            type="button"
            onClick={() => setTab('active')}
            className={`fbb-tab${tab === 'active' ? ' is-active' : ''}`}
          >
            {label}
          </button>
          <button
            type="button"
            onClick={() => setTab('recycle-bin')}
            className={`fbb-tab${tab === 'recycle-bin' ? ' is-active' : ''}`}
          >
            🗑️ Recycle Bin
          </button>
          {showActivity && module && (
            <button
              type="button"
              onClick={() => setTab('activity')}
              className={`fbb-tab${tab === 'activity' ? ' is-active' : ''}`}
            >
              📜 Activity Log
            </button>
          )}
        </nav>
      </div>

      {tab === 'recycle-bin' ? (
        <RecycleBinTab module={module} embedded />
      ) : tab === 'activity' && showActivity && module ? (
        <AuditLogTab module={module} embedded />
      ) : (
        children
      )}
    </div>
  );
}
