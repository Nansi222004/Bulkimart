import React, { useMemo, useState } from 'react';
import { useAdmin } from '../context/AdminContext';
import { useAdminAccess } from '../context/AdminAccessContext';
import { canDo } from '../utils/adminAccess';
import { adminDelete, adminGet, adminPost, qs } from '../../../utils/adminApi';
import { Badge, Btn, CardHead, Refused, Table, useLoad, when } from './accessUi';
import { Drawer } from './FbbTab';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import './FbbTab.css';

const MODULE_OPTIONS = [
  ['orders', 'Orders'],
  ['returns', 'Returns & Refunds'],
  ['customers', 'Customers'],
  ['sellers', 'Sellers / Vendors'],
  ['products', 'Products'],
  ['inventory_fbb', 'Inventory & FBB'],
  ['delivery', 'Delivery Partners'],
  ['parcels', 'Parcel Deliveries'],
  ['finance', 'Finance & Payouts'],
  ['support', 'Support Tickets & Chat'],
  ['marketing', 'Marketing & Campaigns'],
  ['services', 'Services & GST'],
];

const ACTION_LABEL = { assigned: 'Assigned', reassigned: 'Reassigned', unassigned: 'Removed' };

export default function RecordAssignmentsTab() {
  const { triggerToast } = useAdmin();
  const access = useAdminAccess();
  const availableModules = useMemo(
    () => MODULE_OPTIONS.filter(([key]) => canDo(access, `${key}.view`) || canDo(access, `${key}.assign`)),
    [access],
  );
  const [module, setModule] = useState(() => availableModules[0]?.[0] || 'orders');
  const [filterType, setFilterType] = useState('all'); // all | unassigned | assigned
  const [assignedAdminId, setAssignedAdminId] = useState('');
  const [selectedIds, setSelectedIds] = useState([]);
  const [targetAdminId, setTargetAdminId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [historyModal, setHistoryModal] = useState(null);
  const [assigning, setAssigning] = useState(null); // { row, adminId, note } while the Assign popup is open
  const ui = useFeedback();

  const canAssign = canDo(access, `${module}.assign`);
  const recordsPath = availableModules.length
    ? `/assignments/${module}/records${qs({ filter: filterType, assignedAdminId: assignedAdminId || undefined, limit: 50 })}`
    : null;
  const staffPath = availableModules.length ? `/assignments/${module}/staff` : null;

  const records = useLoad(recordsPath);
  const staff = useLoad(staffPath);
  const scopeLabel = records.meta?.scope || 'all';
  const rows = records.data || [];
  const staffList = staff.data || [];

  const toggleSelect = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAll = () => {
    if (selectedIds.length === rows.length) setSelectedIds([]);
    else setSelectedIds(rows.map((r) => r._id));
  };

  const runAssign = async (recordId, assigneeId, assignNote = '') => {
    if (!assigneeId) { triggerToast('Select a staff member first', { type: 'error' }); return; }
    setBusy(true);
    try {
      const res = await adminPost(`/assignments/${module}/${recordId}`, { assignedAdminId: assigneeId, note: assignNote });
      triggerToast(res.message || 'Record assigned');
      setAssigning(null);
      setSelectedIds((prev) => prev.filter((x) => x !== recordId));
      await records.reload();
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const runBulkAssign = async () => {
    if (!selectedIds.length) { triggerToast('Select one or more records', { type: 'error' }); return; }
    if (!targetAdminId) { triggerToast('Select a staff member first', { type: 'error' }); return; }
    setBusy(true);
    try {
      const res = await adminPost(`/assignments/${module}/bulk`, { recordIds: selectedIds, assignedAdminId: targetAdminId, note });
      triggerToast(res.message || 'Records assigned');
      setSelectedIds([]);
      setNote('');
      await records.reload();
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const runUnassign = async (row) => {
    const ok = await ui.ask({ title: 'Remove assignment?', message: `${row.label} will no longer be assigned to ${row.assignment?.assignedAdmin?.name || 'this staff member'}. It goes back to the unassigned queue.`, confirmLabel: 'Remove', destructive: true });
    if (!ok) return;
    const recordId = row._id;
    setBusy(true);
    try {
      const res = await adminDelete(`/assignments/${module}/${recordId}`, { note });
      triggerToast(res.message || 'Assignment removed');
      await records.reload();
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const openHistory = async (row) => {
    try {
      const res = await adminGet(`/assignments/${module}/${row._id}/history`);
      setHistoryModal({ row, doc: res.data });
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
    }
  };

  if (!availableModules.length) {
    return (
      <div className="fbb-ws" role="alert" style={{ padding: 24 }}>
        <h2 className="fbb-ws-title">Record Assignments</h2>
        <p className="fbb-ws-subtitle">You do not have permission to view or assign records in any module.</p>
      </div>
    );
  }

  return (
    <div className="fbb-ws">
      <div className="fbb-ws-head">
        <h2 className="fbb-ws-title">Record Assignments</h2>
        <p className="fbb-ws-subtitle">
          Give an order, return, seller or other record to a staff member to handle. Staff whose role is limited to “assigned records” see only what is given to them. History shows every hand-over. Your access for{' '}
          <strong>{MODULE_OPTIONS.find(([k]) => k === module)?.[1] || module}</strong>: <Badge tone="is-info">{scopeLabel}</Badge>
        </p>
      </div>

      <section className="fbb-card">
        <CardHead title="Assignments &amp; Queue">
          {scopeLabel === 'all' ? 'You can view all records including unassigned ones.' : 'Only records within your authorized scope are listed.'}
        </CardHead>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end', marginBottom: 12 }}>
          <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
            Module
            <select
              className="fbb-input"
              value={module}
              onChange={(e) => { setModule(e.target.value); setSelectedIds([]); setAssignedAdminId(''); }}
            >
              {availableModules.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </label>
          <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
            Queue filter
            <select className="fbb-input" value={filterType} onChange={(e) => setFilterType(e.target.value)}>
              <option value="all">All permitted records</option>
              {scopeLabel === 'all' && <option value="unassigned">Unassigned only</option>}
              <option value="assigned">Assigned only</option>
            </select>
          </label>
          <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
            Assigned employee
            <select className="fbb-input" value={assignedAdminId} onChange={(e) => setAssignedAdminId(e.target.value)}>
              <option value="">Any employee</option>
              {staffList.map((s) => <option key={s._id} value={s._id}>{s.name} ({s.email})</option>)}
            </select>
          </label>
          <Btn onClick={() => records.reload()}>Refresh</Btn>
        </div>

        {canAssign && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end', padding: 12, borderRadius: 10, background: '#f8fafc', border: '1px solid #e2e8f0', marginBottom: 12 }}>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
              Assign to staff
              <select className="fbb-input" value={targetAdminId} onChange={(e) => setTargetAdminId(e.target.value)} disabled={busy}>
                <option value="">Choose staff…</option>
                {staffList.map((s) => (
                  <option key={s._id} value={s._id}>
                    {s.name}{s.departmentName ? ` · ${s.departmentName}` : ''}{s.employeeId ? ` (${s.employeeId})` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600, flex: '1 1 200px' }}>
              Note (optional)
              <input className="fbb-input" value={note} maxLength={300} placeholder="Reason or handoff note…" onChange={(e) => setNote(e.target.value)} disabled={busy} />
            </label>
            <Btn primary onClick={runBulkAssign} disabled={busy || !selectedIds.length}>
              Bulk assign ({selectedIds.length})
            </Btn>
            <span style={{ fontSize: 12, color: '#64748b', alignSelf: 'center', flex: '1 1 220px' }}>Tick records in the list, choose a staff member here and click Bulk assign. To assign one record, use its Assign button.</span>
          </div>
        )}

        <Refused error={records.error || staff.error} />

        {canAssign && rows.length > 0 && (
          <div style={{ marginBottom: 6 }}>
            <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
              <input type="checkbox" checked={rows.length > 0 && selectedIds.length === rows.length} onChange={toggleAll} />
              Select all visible ({rows.length})
            </label>
          </div>
        )}

        <Table
          rows={rows}
          empty="No records match this filter in your scope."
          columns={[
            ...(canAssign ? [['', (r) => (
              <input
                type="checkbox"
                checked={selectedIds.includes(r._id)}
                onChange={() => toggleSelect(r._id)}
                aria-label={`Select ${r.label}`}
              />
            )]] : []),
            ['Record', (r) => <><strong>{r.label}</strong><div className="fbb-sub">{r._id}</div></>],
            ['Record status', (r) => (r.status ? <Badge>{r.status}</Badge> : '—')],
            ['Assigned to', (r) => (r.assignment?.assignedAdmin
              ? <><strong>{r.assignment.assignedAdmin.name}</strong><div className="fbb-sub">{r.assignment.assignedAdmin.email}{r.assignment.department ? ` · ${r.assignment.department.name}` : ''}</div></>
              : <Badge tone="is-warn">Unassigned</Badge>)],
            ['Assigned at', (r) => when(r.assignment?.assignedAt)],
            ['Actions', (r) => (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {canAssign && (
                  <Btn primary={!r.assignment} disabled={busy} onClick={() => setAssigning({ row: r, adminId: r.assignment?.assignedAdmin?._id ? '' : targetAdminId, note: '' })}>
                    {r.assignment ? 'Reassign' : 'Assign'}
                  </Btn>
                )}
                {canAssign && r.assignment && (
                  <Btn disabled={busy} onClick={() => runUnassign(r)}>Remove</Btn>
                )}
                <Btn onClick={() => openHistory(r)}>History</Btn>
              </div>
            )],
          ]}
        />
      </section>

      {assigning && (
        <Drawer title={`${assigning.row.assignment ? 'Reassign' : 'Assign'} ${assigning.row.label}`}
          subtitle={assigning.row.assignment ? `Now with ${assigning.row.assignment.assignedAdmin?.name || 'someone'}. Choose who should handle it instead.` : 'Choose the staff member who will handle this record. It then shows in their queue.'}
          onClose={() => setAssigning(null)}>
          <div className="fbb-form cols-2">
            <label className="fbb-field span-2"><span className="fbb-field-label">Staff member</span>
              <select className="fbb-input" value={assigning.adminId} onChange={(e) => setAssigning((a) => ({ ...a, adminId: e.target.value }))}>
                <option value="">Choose staff…</option>
                {staffList.filter((st) => String(st._id) !== String(assigning.row.assignment?.assignedAdmin?._id || '')).map((st) => (
                  <option key={st._id} value={st._id}>{st.name}{st.departmentName ? ` · ${st.departmentName}` : ''}{st.employeeId ? ` (${st.employeeId})` : ''}</option>
                ))}
              </select>
              {!staffList.length && <span className="fbb-field-hint">No active staff can take records of this module yet. Add staff under Access &amp; Security → Staff.</span>}
            </label>
            <label className="fbb-field span-2"><span className="fbb-field-label">Note (optional)</span>
              <input className="fbb-input" value={assigning.note} maxLength={300} placeholder="Reason or handoff note…" onChange={(e) => setAssigning((a) => ({ ...a, note: e.target.value }))} />
            </label>
          </div>
          <div className="fbb-actions">
            <Btn primary disabled={busy || !assigning.adminId} onClick={() => runAssign(assigning.row._id, assigning.adminId, assigning.note)}>{assigning.row.assignment ? 'Reassign' : 'Assign'}</Btn>
            <Btn onClick={() => setAssigning(null)}>Cancel</Btn>
          </div>
        </Drawer>
      )}

      {historyModal && (
        <Drawer wide title={`History of ${historyModal.row.label}`}
          subtitle={`Who this record was given to, by whom and when. Now: ${historyModal.doc?.assignedAdminId?.name || (historyModal.doc?.status === 'active' ? 'assigned' : 'unassigned')}.`}
          onClose={() => setHistoryModal(null)}>
          <Table
            rows={historyModal.doc?.history || []}
            empty="Nobody has assigned this record yet."
            columns={[
              ['When', (h) => when(h.at)],
              ['What', (h) => <Badge tone={h.action === 'unassigned' ? 'is-warn' : 'is-info'}>{ACTION_LABEL[h.action] || h.action}</Badge>],
              ['From', (h) => h.fromAdminId?.name || 'Nobody'],
              ['To', (h) => h.toAdminId?.name || 'Nobody'],
              ['By', (h) => h.by?.name || '—'],
              ['Note', (h) => h.note || '—'],
            ]}
          />
        </Drawer>
      )}
    </div>
  );
}
