import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import AdminRole from '../models/AdminRole.js';
import ApprovalRequest from '../models/ApprovalRequest.js';
import ApprovalTeam from '../models/ApprovalTeam.js';
import { ADMIN_MODULES, isSuperAdmin } from '../constants/adminPermissions.js';
import { canDo, effectiveAccess, isRoleAccount } from './adminRbac.service.js';
import { resolveEffectiveScope, resolveActorDepartmentId } from './recordAccess.service.js';
import { OPERATION_META } from './approval.service.js';
import { istDateTime } from '../utils/xlsxReport.js';

/**
 * Approval chains Phase 4 — read-only Task monitor for Super Admin and Reporting Managers.
 *
 * Who sees which task (Super Admin sees all):
 *   1. the task's module must be one the viewer can view (`<module>.view`); and
 *   2. one of: the viewer's record scope for that module is "all"; scope "department" and the requester is in the
 *      viewer's department; the requester is the viewer or reports to the viewer (directly or further down); or the
 *      viewer is, or was, an approver of one of its steps.
 * Legacy (pre-RBAC) admin accounts keep today's behaviour and see everything, as they do elsewhere.
 */

const MAX_ROWS = 2000;
const LEGACY_OVERDUE_HOURS = 48; // Confirmed default (2026-12-22): a step is late after 48 hours.
const COMPLETED = ['approved', 'executed', 'rejected', 'cancelled'];
const FAILED = ['execution_failed', 'needs_review'];
const httpError = (status, message) => Object.assign(new Error(message), { status, statusCode: status });

const moduleLabel = (m) => ADMIN_MODULES[m]?.label?.split(' (')[0] || m;
const levelApprover = (l) => {
  if (!l) return '';
  if (l.legacyPermission) return 'Anyone with the approval permission';
  if (l.approverType === 'team') return `Team: ${l.teamId?.name || 'approval team'}`;
  if (l.approverType === 'role') return `Role: ${l.roleId?.name || 'staff role'}`;
  if (l.approverType === 'requester_manager') return "Requester's manager";
  return 'Super Admin';
};

/** Everyone who reports to `adminId`, directly or further down (cycle-safe, at most 10 levels). */
export const reportingTree = async (adminId) => {
  const found = new Set();
  let frontier = [String(adminId)];
  for (let depth = 0; depth < 10 && frontier.length; depth += 1) {
    const next = await Admin.find({ 'rbac.reportsTo': { $in: frontier.map((id) => new mongoose.Types.ObjectId(id)) } }).select('_id').lean();
    frontier = next.map((a) => String(a._id)).filter((id) => !found.has(id) && id !== String(adminId));
    frontier.forEach((id) => found.add(id));
  }
  return found;
};

/** Parses a YYYY-MM-DD (or DD-MM-YYYY) day as the start of that day in India time. */
const istDay = (value, endOfDay = false) => {
  const s = String(value || '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/) || s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!m) throw httpError(400, 'Dates must be in DD-MM-YYYY format');
  const [y, mo, d] = m[1].length === 4 ? [m[1], m[2], m[3]] : [m[3], m[2], m[1]];
  const at = new Date(`${y}-${mo}-${d}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+05:30`);
  const ist = new Date(at.getTime() + 330 * 60000);
  if (Number.isNaN(at.getTime()) || ist.getUTCDate() !== Number(d) || ist.getUTCMonth() + 1 !== Number(mo)) throw httpError(400, 'That date does not exist');
  return at;
};

const stepOf = (r, now) => {
  const levels = r.levels || [];
  if (r.status !== 'pending_approval' || !levels.length) return null;
  const index = Math.min(r.currentLevel || 0, levels.length - 1);
  const level = levels[index];
  const waitingSince = level.activeSince || r.submittedAt || r.createdAt;
  const configured = r.chainSnapshot?.configured === true;
  const dueAt = level.escalateAt || (waitingSince ? new Date(new Date(waitingSince).getTime() + LEGACY_OVERDUE_HOURS * 3600000) : null);
  return {
    index, total: levels.length, name: configured ? level.name : 'Single approval', approver: levelApprover(level), configured,
    waitingSince, dueAt, overdue: Boolean(dueAt && new Date(dueAt) < now),
  };
};

const rowView = (r, now) => {
  const step = stepOf(r, now);
  return {
    _id: r._id,
    requestNo: r.requestNo,
    operation: r.operation,
    task: OPERATION_META[r.operation]?.label || r.operation,
    module: r.module,
    moduleLabel: moduleLabel(r.module),
    record: r.recordName || r.recordRef || '',
    amount: r.amount ?? null,
    requester: r.requestedBy ? { _id: r.requestedBy._id, name: r.requestedBy.name || '', email: r.requestedBy.email || '' } : null,
    status: r.status,
    submittedAt: r.submittedAt || r.createdAt,
    step,
    overdue: Boolean(step?.overdue),
    completedAt: r.executedAt || r.decidedAt || r.cancelledAt || null,
    decidedBy: r.decidedBy ? r.decidedBy.name || r.decidedBy.email || '' : '',
    stepsDone: (r.levels || []).filter((l) => ['approved', 'overridden'].includes(l.status)).length,
  };
};

/** What the visibility rule needs to know about the viewer, loaded once per request. */
const viewerContext = async (req) => {
  const actor = req.user;
  const seesAll = isSuperAdmin(actor) || !isRoleAccount(actor);
  const tree = await reportingTree(actor._id);
  if (seesAll) return { req, seesAll, tree, me: String(actor._id) };
  const access = req.adminPermissions || (await effectiveAccess(actor));
  const deptId = resolveActorDepartmentId(actor);
  const deptMembers = deptId ? new Set((await Admin.find({ 'rbac.departmentId': deptId }).select('_id').lean()).map((a) => String(a._id))) : new Set();
  return { req, seesAll, tree, me: String(actor._id), access, deptMembers, scopes: new Map() };
};

/** The visibility rule in the header comment, for one (unpopulated) request. */
const isVisibleTo = async (ctx, r) => {
  if (ctx.seesAll) return true;
  if (!canDo(ctx.access, `${r.module}.view`)) return false;
  const requester = String(r.requestedBy?._id || r.requestedBy);
  if (requester === ctx.me || ctx.tree.has(requester)) return true;
  if ((r.levels || []).some((l) => String(l.decidedBy || '') === ctx.me || (l.eligibleAdminIds || []).some((id) => String(id) === ctx.me))) return true;
  if (!ctx.scopes.has(r.module)) ctx.scopes.set(r.module, await resolveEffectiveScope(ctx.req, r.module));
  const scope = ctx.scopes.get(r.module);
  return scope === 'all' || (scope === 'department' && ctx.deptMembers.has(requester));
};

/** May this viewer open the request from the Task monitor? Same rule as the list, plus the monitor's own permission. */
export const canViewInMonitor = async (req, request) => {
  const ctx = await viewerContext(req);
  if (!ctx.seesAll && !canDo(ctx.access, 'reports.view')) return false;
  return isVisibleTo(ctx, request);
};

/** The rows this viewer may see, before the view (pending/overdue/…) filter. */
const visibleRequests = async ({ req, module: moduleFilter, staff, from, to, team }) => {
  const filter = { status: { $ne: 'draft' } };
  if (moduleFilter && moduleFilter !== 'all') filter.module = String(moduleFilter);
  if (staff && staff !== 'all') {
    if (!mongoose.isValidObjectId(staff)) throw httpError(400, 'Choose a staff member from the list');
    filter.requestedBy = new mongoose.Types.ObjectId(String(staff));
  }
  const start = istDay(from); const end = istDay(to, true);
  if (start && end && start > end) throw httpError(400, 'The From date is after the To date');
  if (start || end) filter.createdAt = { ...(start ? { $gte: start } : {}), ...(end ? { $lte: end } : {}) };

  const ctx = await viewerContext(req);
  const { tree } = ctx;
  if (team === 'mine') filter.requestedBy = filter.requestedBy
    ? (tree.has(String(filter.requestedBy)) ? filter.requestedBy : new mongoose.Types.ObjectId())
    : { $in: [...tree].map((id) => new mongoose.Types.ObjectId(id)) };

  const rows = await ApprovalRequest.find(filter).sort({ createdAt: -1 }).limit(MAX_ROWS)
    .select('-payload -beforeSnapshot -afterSnapshot -executionResult -exportArtifact').lean();
  if (ctx.seesAll) return { rows, truncated: rows.length >= MAX_ROWS };
  const out = [];
  for (const r of rows) if (await isVisibleTo(ctx, r)) out.push(r);
  return { rows: out, truncated: rows.length >= MAX_ROWS };
};

const VIEWS = {
  pending: (v) => v.status === 'pending_approval',
  overdue: (v) => v.overdue,
  completed: (v) => COMPLETED.includes(v.status),
  failed: (v) => FAILED.includes(v.status),
  all: () => true,
};

export const getTaskMonitor = async ({ req, query = {}, now = new Date() }) => {
  const view = VIEWS[query.view] ? query.view : 'pending';
  const { rows, truncated } = await visibleRequests({ req, module: query.module, staff: query.staff, from: query.from, to: query.to, team: query.team });
  await ApprovalRequest.populate(rows, [
    { path: 'requestedBy', select: 'name email', model: Admin },
    { path: 'decidedBy', select: 'name email', model: Admin },
    { path: 'levels.teamId', select: 'name', model: ApprovalTeam },
    { path: 'levels.roleId', select: 'name', model: AdminRole },
  ]);
  const all = rows.map((r) => rowView(r, now));

  const summary = {
    pending: all.filter(VIEWS.pending).length,
    overdue: all.filter(VIEWS.overdue).length,
    completed: all.filter(VIEWS.completed).length,
    failed: all.filter(VIEWS.failed).length,
    total: all.length,
  };
  const steps = new Map();
  for (const v of all.filter(VIEWS.pending)) {
    const key = `${v.step.index}|${v.step.name}|${v.step.approver}`;
    const s = steps.get(key) || { step: v.step.index + 1, name: v.step.name, approver: v.step.approver, count: 0, overdue: 0, oldest: null };
    s.count += 1;
    if (v.overdue) s.overdue += 1;
    if (!s.oldest || new Date(v.step.waitingSince) < new Date(s.oldest)) s.oldest = v.step.waitingSince;
    steps.set(key, s);
  }
  const staffMap = new Map();
  for (const v of all) if (v.requester?._id) staffMap.set(String(v.requester._id), { _id: v.requester._id, name: v.requester.name, email: v.requester.email });
  const shown = all.filter(VIEWS[view]).sort((a, b) => (view === 'completed'
    ? new Date(b.completedAt || 0) - new Date(a.completedAt || 0)
    : (Number(b.overdue) - Number(a.overdue)) || (new Date(a.step?.waitingSince || a.submittedAt) - new Date(b.step?.waitingSince || b.submittedAt))));

  return {
    view,
    summary,
    byStep: [...steps.values()].sort((a, b) => a.step - b.step || b.count - a.count),
    rows: shown,
    staffOptions: [...staffMap.values()].sort((a, b) => String(a.name).localeCompare(String(b.name))),
    modules: [...new Set(all.map((v) => v.module))].map((m) => ({ key: m, label: moduleLabel(m) })),
    myTeamSize: (await reportingTree(req.user._id)).size,
    truncated,
  };
};

const VIEW_TITLE = { pending: 'Pending', overdue: 'Overdue', completed: 'Completed', failed: 'Failed / needs review', all: 'All' };
const STATUS_WORD = { pending_approval: 'Pending approval', needs_review: 'Needs review', execution_failed: 'Failed' };

/** Excel columns and rows for the current monitor view. */
export const taskMonitorSheet = (monitor, query = {}) => ({
  title: `Approval tasks – ${VIEW_TITLE[monitor.view]}`,
  meta: [
    ['View', VIEW_TITLE[monitor.view]],
    ['Module', query.module && query.module !== 'all' ? moduleLabel(query.module) : 'All'],
    ['Staff', query.staff && query.staff !== 'all' ? (monitor.staffOptions.find((s) => String(s._id) === String(query.staff))?.name || 'Selected staff') : (query.team === 'mine' ? 'My team' : 'All')],
    ['Dates', query.from || query.to ? `${query.from || '…'} to ${query.to || '…'}` : 'All'],
  ],
  columns: [
    { label: 'Request', width: 16 }, { label: 'Task', width: 26 }, { label: 'Module', width: 18 }, { label: 'Record', width: 28 },
    { label: 'Amount', type: 'rupees', width: 14 }, { label: 'Requested by', width: 22 }, { label: 'Submitted', width: 20 },
    { label: 'Status', width: 18 }, { label: 'Current step', width: 26 }, { label: 'Waiting with', width: 26 }, { label: 'Waiting since', width: 20 },
    { label: 'Due by', width: 20 }, { label: 'Overdue', type: 'bool', width: 10 }, { label: 'Steps approved', type: 'number', width: 14 },
    { label: 'Decided by', width: 22 }, { label: 'Completed', width: 20 },
  ],
  rows: monitor.rows.map((v) => [
    v.requestNo, v.task, v.moduleLabel, v.record, v.amount, v.requester?.name || v.requester?.email || '', istDateTime(v.submittedAt),
    STATUS_WORD[v.status] || String(v.status).replace(/_/g, ' '), v.step ? `Step ${v.step.index + 1} of ${v.step.total}: ${v.step.name}` : '', v.step?.approver || '',
    istDateTime(v.step?.waitingSince), istDateTime(v.step?.dueAt), v.overdue, v.stepsDone, v.decidedBy, istDateTime(v.completedAt),
  ]),
});
