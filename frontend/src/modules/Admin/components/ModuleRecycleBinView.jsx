import React, { useState } from 'react';
import RecycleBinTab from './RecycleBinTab';
import AuditLogTab from './AuditLogTab';

export default function ModuleRecycleBinView({ module, label = 'Records', showActivity = true, children }) {
  const [tab, setTab] = useState('active');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2 px-1">
        <button
          type="button"
          onClick={() => setTab('active')}
          className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap ${
            tab === 'active'
              ? 'bg-slate-900 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
        >
          {label}
        </button>
        <button
          type="button"
          onClick={() => setTab('recycle-bin')}
          className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap ${
            tab === 'recycle-bin'
              ? 'bg-rose-700 text-white'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
        >
          🗑️ Recycle Bin
        </button>
        {showActivity && module && (
          <button
            type="button"
            onClick={() => setTab('activity')}
            className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors whitespace-nowrap ${
              tab === 'activity'
                ? 'bg-sky-700 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            📜 Activity Log
          </button>
        )}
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
