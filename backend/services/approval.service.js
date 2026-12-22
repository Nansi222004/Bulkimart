import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import ApprovalPolicy, { APPROVAL_OPERATIONS, RECORD_APPROVAL_OPERATIONS } from '../models/ApprovalPolicy.js';
import ApprovalRequest from '../models/ApprovalRequest.js';
import ApprovalTeam from '../models/ApprovalTeam.js';
import AdminRole from '../models/AdminRole.js';
import Return from '../models/Return.js';
import SellerPayout from '../models/SellerPayout.js';
import DeliveryPayout from '../models/DeliveryPayout.js';
import Payment from '../models/Payment.js';
import Seller from '../models/Seller.js';
import Delivery from '../models/Delivery.js';
import { isSuperAdmin } from '../constants/adminPermissions.js';
import { canDo, effectiveAccess, isRoleAccount } from './adminRbac.service.js';
import { assertRecordAccess, getRecordScopeContext } from './recordAccess.service.js';
import { writeAudit } from './adminSecurity.service.js';
import * as notificationService from './notification.service.js';
import { RECORD_TYPES, RECORD_DELETE_MODULES, countActiveSuperAdmins, runSoftDelete } from './recordDeleteApproval.service.js';
import RecycleBinItem from '../models/RecycleBinItem.js';
import { checkPermanentDeleteDependencies, executePermanentDeleteRecord, executeRestoreRecord } from './recycleBin.service.js';
import { ADMIN_MODULES } from '../constants/adminPermissions.js';
import { processReturnRefund, markCodRefundSettled, settleRazorpayRefundWebhook, assertReturnRefundable } from './return.service.js';
import { processRefundObligation } from './paymentRecovery.service.js';
import { executeSellerPayoutSettlement } from './sellerPayoutAdmin.service.js';
import { resolveVerifiedRiderPayout } from './deliveryPayout.service.js';
import { postLedgerEntry } from './sellerLedger.service.js';
import { financialTransaction, requireFinanceOperation } from './financeSafety.service.js';
import { exportReport, parseReportQuery, toCsv } from './adminReports.service.js';
import { listBroadcasts } from './broadcast.service.js';
import { resolveMaskedFieldsForRequest, maskPhoneValue } from './masking.service.js';
import { httpError } from '../utils/response.js';
import { VEHICLE_APPROVAL_OPERATIONS, vehicleApprovalTarget, executeApprovedVehicleChange } from './vehicleCatalog.service.js';

/**
 * RBAC Phase 3 — Centralized Maker-Checker / Two-Person Approval Service.
 *
 * Lifecycle:
 *   draft -> submitted -> pending_approval -> approved / rejected -> executed (or execution_failed)
 *
 * Security invariants:
 *   - Request creator cannot approve or reject their own request.
 *   - Disabled accounts and expired permissions cannot submit, approve, or execute.
 *   - Approver must hold the required approval permission AND record-level access to the target record.
 *   - Rejected / pending requests cannot execute; duplicate approval & execution are atomically blocked.
 */

export const OPERATION_META = {
  customer_refund: { module: 'returns', requiredPermission: 'finance.approve', requesterPermission: 'returns.view', label: 'Customer Refund' },
  cod_settlement: { module: 'returns', requiredPermission: 'finance.approve', requesterPermission: 'returns.view', label: 'Manual COD Refund Settlement' },
  refund_recovery: { module: 'finance', requiredPermission: 'finance.approve', requesterPermission: 'finance.view', label: 'Payment Refund Recovery' },
  seller_payout: { module: 'finance', requiredPermission: 'finance.approve', requesterPermission: 'finance.view', label: 'Seller Payout Settlement' },
  rider_payout: { module: 'finance', requiredPermission: 'finance.approve', requesterPermission: 'finance.view', label: 'Rider Payout Settlement' },
  financial_adjustment: { module: 'finance', requiredPermission: 'finance.approve', requesterPermission: 'finance.create', label: 'Seller Financial Adjustment' },
  sensitive_export: { module: 'reports', requiredPermission: 'reports.export', requesterPermission: 'reports.view', label: 'Sensitive Data Export' },
  record_delete: { module: 'access', requiredPermission: 'superAdmin', requesterPermission: null, label: 'Record Delete' },
  record_restore: { module: 'access', requiredPermission: 'superAdmin', requesterPermission: null, label: 'Record Restore' },
  record_permanent_delete: { module: 'access', requiredPermission: 'superAdmin', requesterPermission: null, label: 'Permanent Delete' },
  vehicle_config_change: { module: 'parcels', requiredPermission: 'superAdmin', requesterPermission: 'parcels.edit', label: 'Vehicle / Parcel Settings Change' },
  vehicle_version_restore: { module: 'parcels', requiredPermission: 'superAdmin', requesterPermission: 'parcels.edit', label: 'Vehicle Version Restore' },
  compliance_blocking_change: { module: 'parcels', requiredPermission: 'superAdmin', requesterPermission: 'superAdmin', label: 'Document Blocking Switch' },
};

const isRecordOp = (op) => RECORD_APPROVAL_OPERATIONS.includes(op);
const isVehicleOp = (op) => VEHICLE_APPROVAL_OPERATIONS.includes(op);
// Operations only a genuine Super Admin may approve, reject or execute.
const isSuperAdminOnlyOp = (op) => isRecordOp(op) || isVehicleOp(op);

const assertGenuineSuperAdminApprover = (actor) => {
  if (!actor || !actor.isActive) throw httpError(403, 'Disabled accounts cannot perform approval actions');
  if (!isSuperAdmin(actor)) {
    throw httpError(403, 'Only a genuine Super Admin can approve or reject delete, restore, or permanent-delete requests. Deputy Super Admins and staff cannot approve.');
  }
};

const DEFAULT_RULES = {
  customer_refund: { required: false, minAmount: 0 },
  cod_settlement: { required: false, minAmount: 0 },
  refund_recovery: { required: false, minAmount: 0 },
  seller_payout: { required: false, minAmount: 0 },
  rider_payout: { required: false, minAmount: 0 },
  financial_adjustment: { required: true, minAmount: 0 },
  sensitive_export: { required: false, minAmount: 0 },
  record_delete: { required: true, minAmount: 0 },
  record_restore: { required: false, minAmount: 0 },
  record_permanent_delete: { required: true, minAmount: 0 },
  vehicle_config_change: { required: true, minAmount: 0 },
  vehicle_version_restore: { required: true, minAmount: 0 },
  compliance_blocking_change: { required: true, minAmount: 0 },
};

const normalizeModuleRules = (saved = {}) => Object.fromEntries(
  RECORD_DELETE_MODULES.map((mod) => [
    mod,
    {
      record_delete: typeof saved?.[mod]?.record_delete === 'boolean' ? saved[mod].record_delete : DEFAULT_RULES.record_delete.required,
      record_restore: typeof saved?.[mod]?.record_restore === 'boolean' ? saved[mod].record_restore : DEFAULT_RULES.record_restore.required,
      record_permanent_delete: typeof saved?.[mod]?.record_permanent_delete === 'boolean' ? saved[mod].record_permanent_delete : DEFAULT_RULES.record_permanent_delete.required,
    },
  ]),
);

let policyCache = { doc: null, at: 0 };
const CACHE_TTL_MS = 5000;
export const invalidateApprovalPolicyCache = () => { policyCache = { doc: null, at: 0 }; };

export const getApprovalPolicy = async ({ fresh = false, actor = null } = {}) => {
  let doc;
  if (!fresh && policyCache.doc && Date.now() - policyCache.at < CACHE_TTL_MS) {
    doc = policyCache.doc;
  } else {
    const saved = await ApprovalPolicy.findById('current').lean().catch(() => null);
    doc = {
      _id: 'current',
      enabled: saved?.enabled ?? true,
      rules: Object.fromEntries(
        APPROVAL_OPERATIONS.map((op) => [
          op,
          {
            required: saved?.rules?.[op]?.required ?? DEFAULT_RULES[op].required,
            minAmount: Number(saved?.rules?.[op]?.minAmount ?? DEFAULT_RULES[op].minAmount) || 0,
          },
        ]),
      ),
      moduleRules: normalizeModuleRules(saved?.moduleRules),
      chains: saved?.chains instanceof Map ? Object.fromEntries(saved.chains) : (saved?.chains || {}),
      recordModules: RECORD_DELETE_MODULES.map((key) => ({ key, label: ADMIN_MODULES[key]?.label || key })),
      operations: APPROVAL_OPERATIONS.map((op) => ({ key: op, label: OPERATION_META[op].label, module: OPERATION_META[op].module, requiredPermission: OPERATION_META[op].requiredPermission })),
      revision: saved?.revision || 1,
      note: saved?.note || '',
      updatedAt: saved?.updatedAt || null,
    };
    policyCache = { doc, at: Date.now() };
  }
  const activeSuperAdminCount = await countActiveSuperAdmins();
  const isGenuineSuperAdmin = Boolean(actor && actor.isActive && isSuperAdmin(actor));
  return {
    ...doc,
    activeSuperAdminCount,
    isGenuineSuperAdmin,
    canDirectDeleteAsSoleSuperAdmin: isGenuineSuperAdmin && activeSuperAdminCount <= 1,
  };
};

const MANDATORY_DIRECTOR_OPS = new Set(['record_delete', 'record_restore', 'record_permanent_delete', 'vehicle_config_change', 'vehicle_version_restore', 'compliance_blocking_change']);
export const EXECUTION_RETRY_SAFETY = {
  customer_refund: 'not_safe_to_retry', cod_settlement: 'not_safe_to_retry', refund_recovery: 'not_safe_to_retry',
  seller_payout: 'not_safe_to_retry', rider_payout: 'not_safe_to_retry', financial_adjustment: 'safe_to_retry',
  sensitive_export: 'safe_to_retry', record_delete: 'safe_to_retry', record_restore: 'safe_to_retry',
  record_permanent_delete: 'not_safe_to_retry', vehicle_config_change: 'safe_to_retry', vehicle_version_restore: 'safe_to_retry',
  compliance_blocking_change: 'safe_to_retry',
};
const validHours = (n) => Number.isInteger(Number(n)) && Number(n) >= 1 && Number(n) <= 168;

const normalizeConfiguredChains = async (inputChains = {}, existing = {}) => {
  const out = { ...existing };
  for (const [operation, levelsInput] of Object.entries(inputChains || {})) {
    // null removes the chain: the task goes back to today's single-step rule. Requests already submitted keep theirs.
    if (APPROVAL_OPERATIONS.includes(operation) && levelsInput === null) { delete out[operation]; continue; }
    if (!APPROVAL_OPERATIONS.includes(operation) || !Array.isArray(levelsInput) || levelsInput.length < 1 || levelsInput.length > 3) throw httpError(400, `Invalid approval chain for ${operation}`);
    const levels = [];
    for (let i = 0; i < levelsInput.length; i += 1) {
      const raw = levelsInput[i] || {};
      const approverType = String(raw.approverType || '');
      if (!['team', 'role', 'requester_manager', 'super_admin'].includes(approverType)) throw httpError(400, `Invalid approver type at ${operation} level ${i + 1}`);
      if (i === 0 && Number(raw.minAmount || 0) !== 0) throw httpError(400, 'Level 1 cannot have an amount threshold');
      if (i > 0 && raw.minAmount !== undefined && (!Number.isFinite(Number(raw.minAmount)) || Number(raw.minAmount) < 0)) throw httpError(400, 'Approval amount threshold must be zero or higher');
      const reminderAfterHours = raw.reminderAfterHours ?? 24;
      const escalateAfterHours = raw.escalateAfterHours ?? 48;
      if (!validHours(reminderAfterHours) || !validHours(escalateAfterHours)) throw httpError(400, 'Reminder and escalation hours must be between 1 and 168');
      const level = { key: String(raw.key || `level_${i + 1}`).slice(0, 40), name: String(raw.name || `Level ${i + 1}`).trim().slice(0, 80), approverType, teamId: null, roleId: null,
        minAmount: i === 0 ? 0 : Number(raw.minAmount || 0), reminderAfterHours: Number(reminderAfterHours), escalateAfterHours: Number(escalateAfterHours) };
      if (approverType === 'team') {
        if (!mongoose.isValidObjectId(raw.teamId)) throw httpError(400, `Level ${i + 1} requires a valid approval team`);
        const team = await ApprovalTeam.findOne({ _id: raw.teamId, status: 'active' }).lean();
        if (!team || !team.memberAdminIds?.length) throw httpError(400, `Level ${i + 1} requires an active, non-empty approval team`);
        level.teamId = team._id;
      }
      if (approverType === 'role') {
        const role = await AdminRole.findOne({ _id: raw.roleId, status: 'active' }).lean();
        if (!role) throw httpError(400, `Level ${i + 1} requires an active staff role`);
        level.roleId = role._id;
      }
      levels.push(level);
    }
    if (MANDATORY_DIRECTOR_OPS.has(operation) && levels.at(-1)?.approverType !== 'super_admin') throw httpError(400, `${operation} must end with a Super Admin approval level`);
    out[operation] = levels;
  }
  return out;
};

const activeSuperAdminIds = async (excludeId = null) => (await Admin.find({ isActive: true, role: 'superAdmin', ...(excludeId ? { _id: { $ne: excludeId } } : {}) }).select('_id').lean()).map((a) => a._id);

const resolveLevelMembers = async (level, requesterId) => {
  let ids = [];
  if (level.approverType === 'super_admin') ids = await activeSuperAdminIds();
  else if (level.approverType === 'team') {
    const team = await ApprovalTeam.findOne({ _id: level.teamId, status: 'active' }).select('memberAdminIds').lean();
    ids = team?.memberAdminIds || [];
  } else if (level.approverType === 'role') {
    const admins = await Admin.find({ accessModel: 'rbac', isActive: true, 'rbac.roleId': level.roleId }).select('_id').lean();
    ids = admins.map((a) => a._id);
  } else if (level.approverType === 'requester_manager') {
    const requester = await Admin.findById(requesterId).select('rbac.reportsTo').lean();
    const manager = requester?.rbac?.reportsTo ? await Admin.findOne({ _id: requester.rbac.reportsTo, isActive: true }).select('_id').lean() : null;
    if (!manager) return { ids: await activeSuperAdminIds(requesterId), fallback: true };
    ids = [manager._id];
  }
  const active = ids.length ? await Admin.find({ _id: { $in: ids }, isActive: true }).select('_id').lean() : [];
  const eligible = active.map((a) => a._id).filter((id) => String(id) !== String(requesterId));
  return eligible.length ? { ids: eligible, fallback: false } : { ids: await activeSuperAdminIds(requesterId), fallback: true };
};

const buildRequestChain = async ({ operation, requesterId, amount }) => {
  const policy = await getApprovalPolicy({ fresh: true });
  const configured = policy.chains?.[operation];
  if (!policy.enabled && !configured) return { required: false, levels: [], revision: policy.revision, configured: false };
  const rule = policy.rules?.[operation];
  if (!configured && (!rule?.required || (rule.minAmount > 0 && Number(amount || 0) < rule.minAmount))) return { required: false, levels: [], revision: policy.revision, configured: false };
  let source = configured;
  if (!source) {
    const superOnly = isSuperAdminOnlyOp(operation);
    source = [{ key: 'legacy_1', name: 'Approval', approverType: superOnly ? 'super_admin' : 'role', roleId: null,
      requiredPermission: OPERATION_META[operation]?.requiredPermission, minAmount: 0, reminderAfterHours: 24, escalateAfterHours: 48, legacyPermission: !superOnly }];
  }
  const included = source.filter((l, i) => i === 0 || (MANDATORY_DIRECTOR_OPS.has(operation) && i === source.length - 1 && l.approverType === 'super_admin') || Number(amount || 0) >= Number(l.minAmount || 0));
  if (MANDATORY_DIRECTOR_OPS.has(operation) && included.at(-1)?.approverType !== 'super_admin') {
    included.push({ key: 'director_final', name: 'Director approval', approverType: 'super_admin', minAmount: 0, reminderAfterHours: 24, escalateAfterHours: 48 });
  }
  const levels = [];
  for (const [index, raw] of included.entries()) {
    const resolved = raw.legacyPermission ? { ids: [], fallback: false } : await resolveLevelMembers(raw, requesterId);
    levels.push({ key: raw.key || `level_${index + 1}`, name: raw.name || `Level ${index + 1}`, approverType: resolved.fallback ? 'super_admin' : raw.approverType,
      teamId: resolved.fallback ? null : (raw.teamId || null), roleId: resolved.fallback ? null : (raw.roleId || null),
      eligibleAdminIds: resolved.ids, minAmount: raw.minAmount || 0,
      legacyPermission: Boolean(raw.legacyPermission),
      status: 'pending', reminderAfterHours: raw.reminderAfterHours || 24, escalateAfterHours: raw.escalateAfterHours || 48,
      activeSince: new Date(), nextReminderAt: new Date(Date.now() + (raw.reminderAfterHours || 24) * 3600000),
      escalateAt: new Date(Date.now() + (raw.escalateAfterHours || 48) * 3600000), history: resolved.fallback ? [{ action: 'reassigned', at: new Date(), reason: 'No active eligible approver; assigned to Super Admin' }] : [] });
  }
  return { required: true, levels, revision: policy.revision, configured: Boolean(configured) };
};

export const reassignUnavailableApprovers = async ({ adminIds = [], requestId = null, teamId = null, reason = 'Approver disabled' } = {}) => {
  const targetIds = adminIds.map(String);
  const stepMatch = { status: 'pending', eligibleAdminIds: { $in: adminIds } };
  if (teamId) stepMatch.teamId = teamId;
  const filter = { status: 'pending_approval', levels: { $elemMatch: stepMatch } };
  if (requestId) filter._id = requestId;
  const rows = await ApprovalRequest.find(filter).lean();
  let reassigned = 0;
  for (const row of rows) {
    for (let index = 0; index < (row.levels || []).length; index += 1) {
      const level = row.levels[index];
      if (level.status !== 'pending' || (teamId && String(level.teamId || '') !== String(teamId)) || !level.eligibleAdminIds.some((id) => targetIds.includes(String(id)))) continue;
      let ids = level.eligibleAdminIds.filter((id) => !targetIds.includes(String(id)));
      const active = ids.length ? await Admin.find({ _id: { $in: ids }, isActive: true }).select('_id').lean() : [];
      ids = active.map((a) => a._id);
      const at = new Date();
      const fallback = ids.length === 0;
      if (fallback) ids = await activeSuperAdminIds(row.requestedBy);
      const historyItem = { action: 'reassigned', at, reason: fallback ? `${reason}; assigned to Super Admin` : reason };
      const update = await ApprovalRequest.findOneAndUpdate({ _id: row._id, status: 'pending_approval', [`levels.${index}.status`]: 'pending' }, {
        $set: { [`levels.${index}.eligibleAdminIds`]: ids, ...(fallback ? { [`levels.${index}.approverType`]: 'super_admin', [`levels.${index}.teamId`]: null, [`levels.${index}.roleId`]: null } : {}) }, $push: { [`levels.${index}.history`]: historyItem },
      }, { returnDocument: 'after' });
      if (!update) continue;
      reassigned += 1;
      await writeAudit({ actorRole: 'system', category: 'approval', action: 'approval.reassigned', outcome: 'success', status: 200, module: row.module, recordId: String(row._id),
        detail: `${row.requestNo} level ${index + 1} approver reassigned`, reason: historyItem.reason, before: { eligibleAdminIds: level.eligibleAdminIds }, after: { eligibleAdminIds: ids } }, { throwOnError: true });
    }
  }
  return { reassigned };
};

export const updateApprovalTeam = async ({ teamId, input, actor, meta }) => {
  const reason = String(input?.reason || '').trim().slice(0, 500);
  if (reason.length < 5) throw httpError(400, 'Provide a team change reason of 5–500 characters');
  const before = teamId ? await ApprovalTeam.findById(oid(teamId, 'approval team')).lean() : null;
  if (teamId && !before) throw httpError(404, 'Approval team not found');
  const memberAdminIds = [...new Set((input.memberAdminIds || before?.memberAdminIds || []).map(String))];
  const members = memberAdminIds.length ? await Admin.find({ _id: { $in: memberAdminIds }, isActive: true }).select('_id').lean() : [];
  if (members.length !== memberAdminIds.length) throw httpError(400, 'Approval teams can contain only active admin accounts');
  const fields = { code: String(input.code ?? before?.code ?? '').trim().toLowerCase(), name: String(input.name ?? before?.name ?? '').trim(), description: String(input.description ?? before?.description ?? '').trim(), memberAdminIds, status: input.status ?? before?.status ?? 'active', updatedBy: actor._id };
  if (!fields.name || !fields.code) throw httpError(400, 'Team code and name are required');
  if (fields.status === 'active' && !memberAdminIds.length) throw httpError(400, 'An active approval team must have at least one member');
  const after = teamId ? await ApprovalTeam.findByIdAndUpdate(teamId, { $set: fields, $inc: { version: 1 } }, { returnDocument: 'after', runValidators: true }).lean() : await ApprovalTeam.create({ ...fields, version: 1, createdBy: actor._id });
  await writeAudit({ actorId: actor._id, actorRole: actor.role, category: 'approval', action: before ? 'approval.team_updated' : 'approval.team_created', outcome: 'success', status: 200, detail: `Approval team ${after.name} ${before ? 'updated' : 'created'}`, before: before || undefined, after, reason, ...(meta || {}) }, { throwOnError: true });
  if (before) await reassignUnavailableApprovers({ teamId: before._id, adminIds: fields.status !== 'active' ? before.memberAdminIds : before.memberAdminIds.filter((id) => !memberAdminIds.includes(String(id))), reason: fields.status !== 'active' ? 'Approval team disabled' : 'Removed from approval team' });
  return after;
};

export const listApprovalTeams = async () => ApprovalTeam.find({}).sort({ name: 1 }).lean();

export const updateApprovalPolicy = async ({ input, actor, meta }) => {
  const note = String(input?.note || '').trim();
  if (note.length < 5 || note.length > 500) {
    throw httpError(400, 'Provide a change reason of 5–500 characters');
  }
  const current = await getApprovalPolicy({ fresh: true });
  const nextEnabled = input?.enabled !== undefined ? Boolean(input.enabled) : current.enabled;
  const nextRules = {};
  for (const op of APPROVAL_OPERATIONS) {
    const incoming = input?.rules?.[op];
    const prev = current.rules[op];
    const minAmount = incoming?.minAmount !== undefined ? Math.max(0, Number(incoming.minAmount) || 0) : prev.minAmount;
    nextRules[op] = {
      required: incoming?.required !== undefined ? Boolean(incoming.required) : prev.required,
      minAmount,
    };
  }
  const nextModuleRules = normalizeModuleRules(current.moduleRules);
  if (input?.moduleRules && typeof input.moduleRules === 'object') {
    for (const mod of RECORD_DELETE_MODULES) {
      const incomingMod = input.moduleRules[mod];
      if (!incomingMod || typeof incomingMod !== 'object') continue;
      for (const op of RECORD_APPROVAL_OPERATIONS) {
        if (incomingMod[op] !== undefined) nextModuleRules[mod][op] = Boolean(incomingMod[op]);
      }
    }
  }
  const nextChains = input?.chains !== undefined ? await normalizeConfiguredChains(input.chains, current.chains) : current.chains;
  const before = { enabled: current.enabled, rules: current.rules, moduleRules: current.moduleRules, chains: current.chains };
  const updated = await ApprovalPolicy.findByIdAndUpdate(
    'current',
    {
      $set: { enabled: nextEnabled, rules: nextRules, moduleRules: nextModuleRules, chains: nextChains, note, updatedBy: actor._id, revision: (current.revision || 1) + 1 },
      $push: { history: { $each: [{ revision: current.revision || 1, changedAt: new Date(), changedBy: actor._id, note, before }], $slice: -50 } },
    },
    { upsert: true, returnDocument: 'after', runValidators: true },
  ).lean();
  invalidateApprovalPolicyCache();
  await writeAudit({
    actorId: actor._id,
    actorRole: actor.role,
    category: 'approval',
    action: 'approval.policy_updated',
    outcome: 'success',
    status: 200,
    detail: `Approval policy updated (rev ${updated.revision}): ${note}`.slice(0, 500),
    reason: note,
    before,
    after: { enabled: nextEnabled, rules: nextRules, moduleRules: nextModuleRules, chains: nextChains },
    ...(meta || {}),
  }, { throwOnError: true });
  return getApprovalPolicy({ fresh: true, actor });
};

export const isApprovalRequired = async (operation, amount = 0) => {
  const policy = await getApprovalPolicy();
  if (policy.chains?.[operation]?.length) return true;
  if (!policy.enabled) return false;
  const rule = policy.rules?.[operation];
  if (!rule?.required) return false;
  if (rule.minAmount > 0 && Number(amount || 0) < rule.minAmount) return false;
  return true;
};

/**
 * Gate called by sensitive financial/export routes before direct execution.
 * If Maker-Checker is required for the operation, direct execution is refused (409 APPROVAL_REQUIRED).
 */
export const assertDirectExecutionAllowed = async ({ operation, amount = 0, req }) => {
  if (req?.internalApprovalExecution) return;
  if (await isApprovalRequired(operation, amount)) {
    throw httpError(
      409,
      `${OPERATION_META[operation]?.label || operation} requires two-person Maker-Checker approval. Submit an approval request in Approvals first.`,
      { code: 'APPROVAL_REQUIRED', operation },
    );
  }
};

/* ------------------------------------------------------------------ helper checks ----------------------------- */

const oid = (value, label = 'id') => {
  if (!mongoose.isValidObjectId(value)) throw httpError(400, `Invalid ${label}`);
  return new mongoose.Types.ObjectId(String(value));
};

const requestNumber = () => {
  const d = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `APR-${d}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
};

const resolveExportMeta = (payload = {}) => {
  const exportType = payload.exportType || 'reports';
  if (exportType === 'delivery_history') return { module: 'delivery', requiredPermission: 'delivery.export', requesterPermission: 'delivery.view' };
  if (exportType === 'broadcasts') return { module: 'marketing', requiredPermission: 'marketing.export', requesterPermission: 'marketing.view' };
  return { module: 'reports', requiredPermission: 'reports.export', requesterPermission: 'reports.view' };
};

const assertActorPermission = async (actor, req, perm, module, recordId) => {
  if (!actor || !actor.isActive) throw httpError(403, 'Disabled accounts cannot perform approval actions');
  if (!isSuperAdmin(actor) && isRoleAccount(actor)) {
    const access = await effectiveAccess(actor);
    if (!canDo(access, perm)) {
      throw httpError(403, `Forbidden — missing required permission (${perm})`);
    }
  }
  if (recordId && req) {
    await assertRecordAccess(req, module, recordId);
  }
};

const SINGLE_REQUEST_OPERATIONS = ['customer_refund', 'cod_settlement', 'refund_recovery', 'seller_payout', 'rider_payout'];
// Requests that are queued or running. Drafts and failed executions cannot be cancelled, so they never block a new
// request (the money paths are idempotent: a refunded return or a paid payout is not paid again).
const OPEN_REQUEST_STATUSES = ['submitted', 'pending_approval', 'approved', 'executing', 'needs_review'];

const loadTargetContext = async ({ operation, recordId, payload = {} }) => {
  if (operation === 'customer_refund' || operation === 'cod_settlement') {
    const ret = await Return.findById(oid(recordId, 'return')).lean();
    if (!ret) throw httpError(404, 'Return not found');
    return {
      recordRef: ret.returnNumber || String(ret._id),
      amount: Number(ret.refundAmount ?? ret.refundBreakdown?.refundAmount ?? 0),
      beforeSnapshot: { status: ret.status, refundStatus: ret.refundStatus, refundAmount: ret.refundAmount },
    };
  }
  if (operation === 'refund_recovery') {
    const payment = await Payment.findById(oid(recordId, 'payment')).lean();
    if (!payment) throw httpError(404, 'Payment not found');
    return {
      recordRef: String(payment._id),
      amount: Number(payment.amount || 0),
      beforeSnapshot: { status: payment.status, amount: payment.amount },
    };
  }
  if (operation === 'seller_payout') {
    const payout = await SellerPayout.findById(oid(recordId, 'seller payout')).lean();
    if (!payout) throw httpError(404, 'Seller payout not found');
    return {
      recordRef: payout.payoutNo || String(payout._id),
      amount: Number(payout.amount || 0),
      beforeSnapshot: { status: payout.status, amount: payout.amount, sellerId: payout.sellerId },
    };
  }
  if (operation === 'rider_payout') {
    const payout = await DeliveryPayout.findById(oid(recordId, 'rider payout')).lean();
    if (!payout) throw httpError(404, 'Rider payout not found');
    return {
      recordRef: String(payout._id),
      amount: Number(payout.amount || 0),
      beforeSnapshot: { status: payout.status, amount: payout.amount, partnerId: payout.partnerId },
    };
  }
  if (operation === 'financial_adjustment') {
    const seller = await Seller.findById(oid(payload.sellerId || recordId, 'seller')).select('businessName storeDetails.name').lean();
    if (!seller) throw httpError(404, 'Seller not found');
    const amt = Number(payload.amount);
    if (!Number.isFinite(amt) || amt <= 0) throw httpError(400, 'Adjustment amount must be greater than 0');
    if (!['credit', 'debit'].includes(payload.direction)) throw httpError(400, 'Direction must be credit or debit');
    if (!['held', 'eligible'].includes(payload.bucket || 'eligible')) throw httpError(400, 'Bucket must be held or eligible');
    return {
      recordIdOverride: seller._id,
      recordRef: seller.storeDetails?.name || seller.businessName || String(seller._id),
      amount: amt,
      beforeSnapshot: { sellerId: seller._id, direction: payload.direction, bucket: payload.bucket || 'eligible', amount: amt },
    };
  }
  if (operation === 'sensitive_export') {
    const exportType = payload.exportType || 'reports';
    if (!['reports', 'delivery_history', 'broadcasts'].includes(exportType)) {
      throw httpError(400, 'Unsupported export type');
    }
    return {
      recordRef: exportType === 'reports' ? `report:${payload.report || 'overview'}` : exportType,
      amount: null,
      beforeSnapshot: { exportType, report: payload.report || null, query: payload.query || {} },
    };
  }
  if (isVehicleOp(operation)) {
    const target = await vehicleApprovalTarget(payload);
    return { ...target, amount: null };
  }
  if (isRecordOp(operation)) {
    const recordType = String(payload?.recordType || '').trim();
    const def = RECORD_TYPES[recordType];
    if (!def) throw httpError(400, `Unsupported record type: ${recordType || '(missing)'}`);
    if (operation === 'record_restore' || operation === 'record_permanent_delete') {
      const targetId = oid(recordId, recordType);
      const bin = await RecycleBinItem.findOne({ recordType, recordId: targetId, status: 'deleted' }).lean();
      if (!bin) throw httpError(404, 'Deleted record not found in Recycle Bin');
      if (operation === 'record_permanent_delete') {
        await checkPermanentDeleteDependencies(recordType, targetId);
      }
      return {
        moduleOverride: def.module,
        recordType,
        recordName: bin.recordName,
        recordRef: bin.recordRef,
        requesterPermissionOverride: operation === 'record_permanent_delete' ? 'superAdmin' : `${def.module}.edit`,
        requiredPermissionOverride: 'superAdmin',
        amount: null,
        beforeSnapshot: bin.snapshot || { status: bin.status, deletedAt: bin.deletedAt },
      };
    }
    const snap = await def.loadSnapshot(recordId);
    return {
      moduleOverride: def.module,
      recordType,
      recordName: snap.recordName,
      recordRef: snap.recordRef,
      ownerUserId: snap.ownerUserId,
      requesterPermissionOverride: def.requesterPermission,
      requiredPermissionOverride: 'superAdmin',
      amount: null,
      beforeSnapshot: snap.beforeSnapshot,
    };
  }
  throw httpError(400, `Unsupported approval operation: ${operation}`);
};

/* ------------------------------------------------------------------ lifecycle operations ---------------------- */

export const createApprovalRequest = async ({ input, req, meta }) => {
  const operation = String(input?.operation || '').trim();
  if (!APPROVAL_OPERATIONS.includes(operation)) throw httpError(400, 'Invalid approval operation');
  const mergedPayload = { ...(input?.payload || {}), ...(input?.recordType ? { recordType: input.recordType } : {}) };
  const reason = String(input?.reason || '').trim().slice(0, 500);
  const submitNow = input?.submit === true;
  if (submitNow && reason.length < 5) throw httpError(400, 'Provide a reason of 5–500 characters before submitting');

  const ctx = await loadTargetContext({ operation, recordId: input?.recordId, payload: mergedPayload });
  const opMeta = isRecordOp(operation)
    ? { module: ctx.moduleOverride, requiredPermission: ctx.requiredPermissionOverride, requesterPermission: ctx.requesterPermissionOverride }
    : (operation === 'sensitive_export' ? resolveExportMeta(mergedPayload) : OPERATION_META[operation]);
  const targetRecordId = ctx.recordIdOverride || (input?.recordId ? oid(input.recordId, 'recordId') : null);
  const scopeRecordId = isVehicleOp(operation) ? null : ctx.recordType === 'review' ? ctx.ownerUserId : targetRecordId;
  if (isRecordOp(operation) && operation === 'record_permanent_delete' && !isSuperAdmin(req.user)) {
    throw httpError(403, 'Only a genuine Super Admin can request permanent deletion.');
  }
  await assertActorPermission(req.user, req, opMeta.requesterPermission, opMeta.module, scopeRecordId);

  // One open request per record: prevent duplicate delete/restore/permanent-delete or money requests.
  if (targetRecordId && (SINGLE_REQUEST_OPERATIONS.includes(operation) || isSuperAdminOnlyOp(operation))) {
    const dupFilter = { operation, recordId: targetRecordId, status: { $in: OPEN_REQUEST_STATUSES } };
    if (ctx.recordType) dupFilter.recordType = ctx.recordType;
    const open = await ApprovalRequest.findOne(dupFilter).select('requestNo status').lean();
    if (open) {
      throw httpError(409, `${open.requestNo} is already open for ${ctx.recordName || ctx.recordRef} (${open.status.replace(/_/g, ' ')}). Finish, cancel, or reject it before raising another.`,
        { code: 'APPROVAL_ALREADY_OPEN', requestNo: open.requestNo });
    }
  }
  // A refund that cannot run must be refused now, not after a checker approves it.
  if (operation === 'customer_refund') await assertReturnRefundable(targetRecordId);

  const now = new Date();
  const initialStatus = submitNow ? 'pending_approval' : 'draft';
  const history = [{ status: 'draft', by: req.user._id, at: now, note: reason || 'Draft created' }];
  if (submitNow) {
    history.push({ status: 'submitted', by: req.user._id, at: now, note: reason });
    history.push({ status: 'pending_approval', by: req.user._id, at: now, note: isSuperAdminOnlyOp(operation) ? 'Awaiting Super Admin approval' : 'Awaiting independent approver' });
  }

  const resolvedChain = submitNow ? await buildRequestChain({ operation, requesterId: req.user._id, amount: ctx.amount }) : null;
  const doc = await ApprovalRequest.create({
    requestNo: requestNumber(),
    operation,
    module: opMeta.module,
    requiredPermission: opMeta.requiredPermission,
    recordId: targetRecordId,
    recordType: ctx.recordType || '',
    recordRef: String(ctx.recordRef ?? '').slice(0, 120),
    recordName: String(ctx.recordName || ctx.recordRef || '').slice(0, 200),
    amount: ctx.amount,
    reason,
    payload: mergedPayload,
    requestedBy: req.user._id,
    requesterRole: req.user.role || '',
    status: initialStatus,
    submittedAt: submitNow ? now : null,
    ...(submitNow && resolvedChain?.required ? { chainSnapshot: { revision: resolvedChain.revision, configured: resolvedChain.configured, levels: resolvedChain.levels.map((l) => (l.toObject ? l.toObject() : l)) }, currentLevel: 0, levels: resolvedChain.levels } : {}),
    beforeSnapshot: ctx.beforeSnapshot,
    history,
  });

  await writeAudit({
    actorId: req.user._id,
    actorRole: req.user.role,
    category: 'approval',
    action: submitNow ? 'approval.submitted' : 'approval.draft_created',
    module: opMeta.module,
    recordId: String(targetRecordId || doc._id),
    outcome: 'success',
    status: 200,
    detail: `${doc.requestNo} (${operation}${doc.recordType ? `:${doc.recordType}` : ''}) ${submitNow ? 'submitted for approval' : 'saved as draft'} — ${doc.recordName || doc.recordRef}`,
    reason: reason || undefined,
    after: { status: initialStatus, operation, recordType: doc.recordType, recordRef: doc.recordRef, recordName: doc.recordName, amount: doc.amount },
    ...(meta || {}),
  }, { throwOnError: true });

  if (submitNow && isSuperAdminOnlyOp(operation)) {
    await notificationService.notifySuperAdmins?.({
      event: notificationService.NOTIFICATION_EVENT?.APPROVAL_REQUEST || 'APPROVAL_REQUEST',
      title: `${OPERATION_META[operation]?.label || operation} request (${doc.requestNo})`,
      message: `${req.user.name || 'Staff'} requested ${OPERATION_META[operation]?.label?.toLowerCase() || operation} for ${doc.recordName || doc.recordRef}. Reason: ${reason}`.slice(0, 240),
      metadata: { approvalRequestId: doc._id, requestNo: doc.requestNo, operation, module: opMeta.module, recordType: doc.recordType, recordId: targetRecordId },
      route: '/admin/approvals',
      dedupeKey: `APR_SUBMIT:${doc._id}`,
      excludeAdminId: req.user._id,
    });
  }
  // A configured chain tells its first step's people directly; Super Admins were already told above for delete/vehicle tasks.
  if (submitNow && doc.chainSnapshot?.configured === true && !(isSuperAdminOnlyOp(doc.operation) && doc.levels?.[0]?.approverType === 'super_admin')) {
    await notifyLevelApprovers(doc, 0, { excludeAdminId: req.user._id });
  }

  return doc.toObject();
};

export const submitApprovalRequest = async ({ requestId, reason, req, meta }) => {
  const doc = await ApprovalRequest.findById(oid(requestId, 'approval request'));
  if (!doc) throw httpError(404, 'Approval request not found');
  if (String(doc.requestedBy) !== String(req.user._id) && !isSuperAdmin(req.user)) {
    throw httpError(403, 'Only the requester can submit this draft');
  }
  if (doc.status !== 'draft') throw httpError(409, 'Only draft requests can be submitted');
  const cleanReason = String(reason ?? doc.reason ?? '').trim().slice(0, 500);
  if (cleanReason.length < 5) throw httpError(400, 'Provide a reason of 5–500 characters');

  const opMeta = isRecordOp(doc.operation)
    ? { module: doc.module, requiredPermission: doc.requiredPermission, requesterPermission: doc.operation === 'record_permanent_delete' ? 'superAdmin' : (doc.operation === 'record_restore' ? `${doc.module}.edit` : RECORD_TYPES[doc.recordType]?.requesterPermission) }
    : (doc.operation === 'sensitive_export' ? resolveExportMeta(doc.payload) : OPERATION_META[doc.operation]);
  if (doc.operation === 'record_permanent_delete' && !isSuperAdmin(req.user)) {
    throw httpError(403, 'Only a genuine Super Admin can submit permanent deletion requests.');
  }
  await assertActorPermission(req.user, req, opMeta.requesterPermission, doc.module, doc.recordType === 'review' || isVehicleOp(doc.operation) ? null : doc.recordId);
  if (doc.recordId && (SINGLE_REQUEST_OPERATIONS.includes(doc.operation) || isSuperAdminOnlyOp(doc.operation))) {
    const dupFilter = { _id: { $ne: doc._id }, operation: doc.operation, recordId: doc.recordId, status: { $in: OPEN_REQUEST_STATUSES } };
    if (doc.recordType) dupFilter.recordType = doc.recordType;
    const open = await ApprovalRequest.findOne(dupFilter).select('requestNo status').lean();
    if (open) throw httpError(409, `${open.requestNo} is already open for ${doc.recordName || doc.recordRef} (${open.status.replace(/_/g, ' ')}).`, { code: 'APPROVAL_ALREADY_OPEN', requestNo: open.requestNo });
  }
  if (doc.operation === 'customer_refund') await assertReturnRefundable(doc.recordId);

  const now = new Date();
  const resolvedChain = await buildRequestChain({ operation: doc.operation, requesterId: doc.requestedBy, amount: doc.amount });
  doc.reason = cleanReason;
  doc.submittedAt = now;
  doc.status = 'pending_approval';
  if (resolvedChain.required) {
    doc.chainSnapshot = { revision: resolvedChain.revision, configured: resolvedChain.configured, levels: resolvedChain.levels.map((l) => l.toObject?.() || l) };
    doc.levels = resolvedChain.levels;
    doc.currentLevel = 0;
  }
  doc.history.push(
    { status: 'submitted', by: req.user._id, at: now, note: cleanReason },
    { status: 'pending_approval', by: req.user._id, at: now, note: isRecordOp(doc.operation) ? 'Awaiting Super Admin approval' : 'Awaiting independent approver' },
  );
  await doc.save();

  await writeAudit({
    actorId: req.user._id,
    actorRole: req.user.role,
    category: 'approval',
    action: 'approval.submitted',
    module: doc.module,
    recordId: String(doc.recordId || doc._id),
    outcome: 'success',
    status: 200,
    detail: `${doc.requestNo} submitted for approval`,
    reason: cleanReason,
    before: { status: 'draft' },
    after: { status: 'pending_approval' },
    ...(meta || {}),
  }, { throwOnError: true });

  if (isSuperAdminOnlyOp(doc.operation)) {
    await notificationService.notifySuperAdmins?.({
      event: notificationService.NOTIFICATION_EVENT?.APPROVAL_REQUEST || 'APPROVAL_REQUEST',
      title: `${OPERATION_META[doc.operation]?.label || doc.operation} request (${doc.requestNo})`,
      message: `${req.user.name || 'Staff'} requested ${OPERATION_META[doc.operation]?.label?.toLowerCase() || doc.operation} for ${doc.recordName || doc.recordRef}. Reason: ${cleanReason}`.slice(0, 240),
      metadata: { approvalRequestId: doc._id, requestNo: doc.requestNo, operation: doc.operation, module: doc.module, recordType: doc.recordType, recordId: doc.recordId },
      route: '/admin/approvals',
      dedupeKey: `APR_SUBMIT:${doc._id}`,
      excludeAdminId: req.user._id,
    });
  }
  // A configured chain tells its first step's people directly; Super Admins were already told above for delete/vehicle tasks.
  if (doc.chainSnapshot?.configured === true && !(isSuperAdminOnlyOp(doc.operation) && doc.levels?.[0]?.approverType === 'super_admin')) {
    await notifyLevelApprovers(doc, 0, { excludeAdminId: req.user._id });
  }

  return doc.toObject();
};

const runApprovedExecution = async ({ doc, executor, meta }) => {
  const requester = await Admin.findById(doc.requestedBy).select('-password').lean();
  if (!requester || !requester.isActive) {
    throw httpError(409, 'Requester account is disabled; request cannot execute');
  }
  const executorId = executor?._id || doc.decidedBy || doc.requestedBy;
  if (doc.operation === 'customer_refund') {
    const ret = await processReturnRefund({ returnId: doc.recordId, adminId: executorId });
    return {
      afterSnapshot: { status: ret.status, refundStatus: ret.refundStatus, refundAmount: ret.refundAmount, refundTransactionId: ret.refundTransactionId || null },
      result: { returnId: ret._id, status: ret.status, refundStatus: ret.refundStatus },
    };
  }
  if (doc.operation === 'cod_settlement') {
    const ret = await markCodRefundSettled({ returnId: doc.recordId, adminId: executorId, note: doc.payload?.note || doc.reason });
    return {
      afterSnapshot: { status: ret.status, refundStatus: ret.refundStatus },
      result: { returnId: ret._id, status: ret.status, refundStatus: ret.refundStatus },
    };
  }
  if (doc.operation === 'refund_recovery') {
    const res = await processRefundObligation({
      paymentId: doc.recordId,
      key: doc.payload?.key,
      actor: executorId,
      reconcile: Boolean(doc.payload?.reconcile),
      providerRefundId: doc.payload?.providerRefundId,
    });
    if (res.providerRefundId && ['processed', 'failed'].includes(res.status)) {
      await settleRazorpayRefundWebhook({ refundId: res.providerRefundId, state: res.status === 'processed' ? 'COMPLETED' : 'FAILED' });
    }
    return { afterSnapshot: { status: res.status, providerRefundId: res.providerRefundId || null }, result: res };
  }
  if (doc.operation === 'seller_payout') {
    const payout = await executeSellerPayoutSettlement({
      payoutId: doc.recordId,
      actorId: executorId,
      transactionRef: doc.payload?.transactionRef,
      reason: doc.payload?.reason || doc.reason,
      verified: doc.payload?.verified !== false,
    });
    return { afterSnapshot: { status: payout.status, transactionRef: payout.transactionRef }, result: payout };
  }
  if (doc.operation === 'rider_payout') {
    const payout = await resolveVerifiedRiderPayout({
      payoutId: doc.recordId,
      actorId: executorId,
      complete: true,
      input: { transactionRef: doc.payload?.transactionRef, reason: doc.payload?.reason || doc.reason, verified: doc.payload?.verified !== false },
    });
    return { afterSnapshot: { status: payout.status, transactionRef: payout.transactionRef }, result: payout };
  }
  if (doc.operation === 'financial_adjustment') {
    requireFinanceOperation('payouts');
    const amount = Number(doc.amount);
    const direction = doc.payload?.direction;
    const bucket = doc.payload?.bucket || 'eligible';
    const description = doc.payload?.description || doc.reason;
    const entry = await financialTransaction(async (session) => {
      await Seller.updateOne({ _id: doc.recordId }, { $inc: { financialLedgerVersion: 1 } }, { session });
      const posted = await postLedgerEntry({
        idempotencyKey: `APPROVAL_ADJ:${doc._id}`,
        sellerId: doc.recordId,
        type: 'adjustment',
        direction,
        bucket,
        amount,
        reference: doc.requestNo,
        description: `Approved adjustment (${doc.requestNo}): ${description}`.slice(0, 250),
        postedBy: executorId,
        postedByRole: 'admin',
        metadata: { source: 'maker-checker-approval', approvalRequestId: doc._id, approvedBy: doc.decidedBy },
      }, { session });
      return posted.entry;
    });
    return { afterSnapshot: { ledgerEntryId: entry._id, amount, direction, bucket }, result: { ledgerEntryId: entry._id } };
  }
  if (doc.operation === 'sensitive_export') {
    const exportType = doc.payload?.exportType || 'reports';
    const fakeReq = { user: requester };
    if (exportType === 'reports') {
      const report = doc.payload?.report || 'overview';
      const query = doc.payload?.query || {};
      const parsed = parseReportQuery(report, query);
      const SCOPE_MOD = { overview: 'reports', customers: 'customers', vendors: 'sellers', delivery: 'delivery', orders: 'orders' };
      const [reportsScope, targetScope] = await Promise.all([
        getRecordScopeContext(fakeReq, 'reports'),
        getRecordScopeContext(fakeReq, SCOPE_MOD[report] || 'reports'),
      ]);
      const { filename, csv } = await exportReport(report, { ...parsed, _scope: { reports: reportsScope, target: targetScope } });
      return {
        exportArtifact: { filename, contentType: 'text/csv; charset=utf-8', csvContent: `\uFEFF${csv}`, generatedAt: new Date(), scope: targetScope.scope },
        afterSnapshot: { filename, generatedAt: new Date(), scope: targetScope.scope },
        result: { filename, ready: true },
      };
    }
    if (exportType === 'delivery_history') {
      const deliveryScope = await getRecordScopeContext(fakeReq, 'delivery');
      const maskedSet = await resolveMaskedFieldsForRequest(fakeReq);
      const filter = { status: { $in: ['delivered', 'failed'] } };
      if (deliveryScope.scope !== 'all') filter.partnerId = { $in: deliveryScope.allowedIds };
      const trips = await Delivery.find(filter)
        .select('orderId partnerId status startTime endTime createdAt updatedAt otpVerified')
        .sort({ endTime: -1 })
        .limit(5000)
        .populate({ path: 'partnerId', select: 'userId', populate: { path: 'userId', select: 'name phone' } })
        .populate({ path: 'orderId', select: 'orderNo shippingAddress.name userId', populate: { path: 'userId', select: 'name phone' } })
        .lean();
      const csv = toCsv(
        ['Order ref', 'Delivery partner', 'Customer', 'Status'],
        trips.map((t) => [
          t.orderId?.orderNo || String(t._id),
          t.partnerId?.userId?.name || (maskedSet.has('delivery_contact') ? maskPhoneValue(t.partnerId?.userId?.phone) : t.partnerId?.userId?.phone) || 'Rider',
          t.orderId?.shippingAddress?.name || t.orderId?.userId?.name || 'Customer',
          t.status,
        ]),
      );
      const filename = `bulkimart-delivery-history-${doc.requestNo}.csv`;
      return {
        exportArtifact: { filename, contentType: 'text/csv; charset=utf-8', csvContent: `\uFEFF${csv}`, generatedAt: new Date(), recordCount: trips.length, scope: deliveryScope.scope },
        afterSnapshot: { filename, recordCount: trips.length, scope: deliveryScope.scope },
        result: { filename, recordCount: trips.length, ready: true },
      };
    }
    if (exportType === 'broadcasts') {
      const mktScope = await getRecordScopeContext(fakeReq, 'marketing');
      const { rows } = await listBroadcasts({ page: 1, limit: 1000 });
      const filtered = mktScope.scope === 'all' ? rows : rows.filter((b) => mktScope.allowedIds.some((id) => String(id) === String(b._id)));
      const csv = toCsv(['Broadcast ID', 'Title', 'Audience', 'Status'], filtered.map((b) => [String(b._id), b.title, b.targetAudience, b.status]));
      const filename = `bulkimart-broadcasts-${doc.requestNo}.csv`;
      return {
        exportArtifact: { filename, contentType: 'text/csv; charset=utf-8', csvContent: `\uFEFF${csv}`, generatedAt: new Date(), recordCount: filtered.length, scope: mktScope.scope },
        afterSnapshot: { filename, recordCount: filtered.length, scope: mktScope.scope },
        result: { filename, recordCount: filtered.length, ready: true },
      };
    }
  }
  if (isVehicleOp(doc.operation)) {
    return executeApprovedVehicleChange({ doc, executor });
  }
  if (doc.operation === 'record_delete') {
    const def = RECORD_TYPES[doc.recordType];
    if (!def) throw httpError(400, `Unsupported record type: ${doc.recordType}`);
    // Same reserve -> delete -> finalise flow as direct deletes, so the record and its Recycle Bin entry stay together.
    const res = await runSoftDelete(doc.recordType, {
      recordId: doc.recordId,
      actorId: executorId,
      reason: doc.reason,
      requestId: doc._id,
      approvedBy: doc.decidedBy || executorId,
      approvedAt: doc.decidedAt || new Date(),
      soleSuperAdmin: Boolean(doc.soleSuperAdmin),
      payload: doc.payload,
    });
    return {
      afterSnapshot: { deleted: true, recordType: doc.recordType, ...res },
      result: res,
    };
  }
  if (doc.operation === 'record_restore') {
    const res = await executeRestoreRecord({
      recordType: doc.recordType,
      recordId: doc.recordId,
      actorId: executorId,
      actorRole: executor?.role || '',
      reason: doc.reason,
      requestId: doc._id,
    });
    return { afterSnapshot: { restored: true, recordType: doc.recordType, ...res }, result: res };
  }
  if (doc.operation === 'record_permanent_delete') {
    const res = await executePermanentDeleteRecord({
      recordType: doc.recordType,
      recordId: doc.recordId,
      actorId: executorId,
      actorRole: executor?.role || '',
      reason: doc.reason,
      requestId: doc._id,
    });
    return { afterSnapshot: { permanentlyDeleted: true, recordType: doc.recordType, ...res }, result: res };
  }
  void executor;
  void meta;
  throw httpError(400, 'Unsupported approval execution operation');
};

export const executeApprovalRequest = async ({ requestId, req, meta }) => {
  const existing = await ApprovalRequest.findById(oid(requestId, 'approval request')).lean();
  if (!existing) throw httpError(404, 'Approval request not found');
  if (existing.status === 'needs_review') throw httpError(409, 'Execution needs Super Admin review before it can continue');
  if (['rejected', 'draft', 'submitted', 'pending_approval', 'cancelled'].includes(existing.status)) {
    throw httpError(409, `Cannot execute request in status "${existing.status}" — approval is required first`);
  }
  if (existing.status === 'executed') {
    throw httpError(409, 'This approval request has already been executed');
  }
  if (isSuperAdminOnlyOp(existing.operation)) assertGenuineSuperAdminApprover(req.user);
  else await assertActorPermission(req.user, req, existing.requiredPermission, existing.module, existing.recordId);

  const executionSafety = EXECUTION_RETRY_SAFETY[existing.operation] || 'not_safe_to_retry';
  const retryStatuses = executionSafety === 'safe_to_retry' ? ['approved', 'execution_failed'] : ['approved'];
  const claimed = await ApprovalRequest.findOneAndUpdate(
    { _id: existing._id, status: { $in: retryStatuses } },
    { $set: { status: 'executing', executionSafety, executionClaimId: crypto.randomUUID(), executionClaimedAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!claimed) throw httpError(409, 'Request is already executing or executed');

  // Only a failure of the action itself, or of saving its result, may mark the request failed. Once it is saved as
  // executed it never goes back: a failed audit write afterwards must not invite a second refund or payout.
  const failed = async (error) => {
    const status = executionSafety === 'safe_to_retry' ? 'execution_failed' : 'needs_review';
    const message = String(error?.message || 'Execution failed').slice(0, 500);
    const now = new Date();
    await ApprovalRequest.updateOne({ _id: claimed._id, status: 'executing', executionClaimId: claimed.executionClaimId }, {
      $set: { status, executionError: message, needsReviewAt: status === 'needs_review' ? now : null, needsReviewReason: status === 'needs_review' ? message : '' },
      $push: { history: { status, by: req.user._id, at: now, note: message } },
    }).catch((e) => console.error('[APPROVAL] could not record execution failure:', e.message));
    await writeAudit({
      actorId: req.user._id, actorRole: req.user.role, category: 'approval',
      action: status === 'needs_review' ? 'approval.needs_review' : 'approval.execution_failed',
      module: claimed.module, recordId: String(claimed._id), targetAdminId: claimed.requestedBy, outcome: 'failed',
      status: error?.status || 500, detail: `${claimed.requestNo} execution failed: ${message}`.slice(0, 500), ...(meta || {}),
    }, { throwOnError: true }).catch((e) => console.error('[APPROVAL] failure audit write failed:', e.message));
  };

  let out;
  try {
    out = await runApprovedExecution({ doc: claimed, executor: req.user, meta });
  } catch (error) {
    await failed(error);
    throw error;
  }

  try {
    claimed.status = 'executed';
    claimed.executedBy = req.user._id;
    claimed.executedAt = new Date();
    claimed.executionError = '';
    claimed.afterSnapshot = out.afterSnapshot;
    claimed.executionResult = out.result;
    if (out.exportArtifact) claimed.exportArtifact = out.exportArtifact;
    claimed.history.push({ status: 'executed', by: req.user._id, at: new Date(), note: 'Executed successfully' });
    await claimed.save();
  } catch (error) {
    // The action ran but its result could not be saved: a Super Admin must check it (or a safe action is retried).
    await failed(error);
    throw error;
  }

  try {
    await writeAudit({
      actorId: req.user._id,
      actorRole: req.user.role,
      category: 'approval',
      action: 'approval.executed',
      module: claimed.module,
      recordId: String(claimed._id),
      targetAdminId: claimed.requestedBy,
      outcome: 'success',
      status: 200,
      detail: `${claimed.requestNo} (${claimed.operation}) executed`,
      before: claimed.beforeSnapshot,
      after: claimed.afterSnapshot,
      ...(meta || {}),
    }, { throwOnError: true });
  } catch (auditError) {
    console.error('[APPROVAL] executed-audit write failed:', auditError.message);
    await writeAudit({ actorId: req.user._id, actorRole: req.user.role, category: 'approval', action: 'approval.audit_write_failed',
      module: claimed.module, recordId: String(claimed._id), outcome: 'failed', status: 500,
      detail: `${claimed.requestNo} (${claimed.operation}) was executed, but its audit record could not be saved: ${auditError.message}`.slice(0, 500) })
      .catch(() => {});
    throw httpError(500, `${claimed.requestNo} was completed, but its audit record could not be saved. Do not run it again; ask the technical team to check the audit log.`,
      { code: 'APPROVAL_EXECUTED_AUDIT_FAILED', requestId: String(claimed._id) });
  }

  const plain = claimed.toObject();
  if (plain.exportArtifact) delete plain.exportArtifact.csvContent;
  return plain;
};

const assertCurrentLevelApprover = async (doc, actor, req) => {
  if (!actor?.isActive) throw httpError(403, 'Disabled accounts cannot perform approval actions');
  if (String(doc.requestedBy) === String(actor._id)) throw httpError(403, 'Maker-Checker violation: you cannot approve your own request');
  const level = doc.levels?.[doc.currentLevel];
  if (!level || level.status !== 'pending') throw httpError(409, 'There is no pending approval level');
  if (doc.levels.some((l) => String(l.decidedBy || '') === String(actor._id))) throw httpError(403, 'One person cannot approve more than one level of the same request');
  if (level.approverType === 'super_admin') assertGenuineSuperAdminApprover(actor);
  else if (level.legacyPermission) await assertActorPermission(actor, req, doc.requiredPermission, doc.module, doc.recordId);
  else {
    if (level.approverType === 'team') {
      if (!level.eligibleAdminIds.some((id) => String(id) === String(actor._id))) throw httpError(403, 'This account was not in the submitted team snapshot');
      const team = await ApprovalTeam.findOne({ _id: level.teamId, status: 'active', memberAdminIds: actor._id }).lean();
      if (!team) { await reassignUnavailableApprovers({ requestId: doc._id, adminIds: [actor._id], reason: 'Team membership changed' }); throw httpError(403, 'This team member no longer has access to the approval step'); }
    } else if (level.approverType === 'requester_manager') {
      if (!level.eligibleAdminIds.some((id) => String(id) === String(actor._id))) throw httpError(403, 'Only the requester’s snapshotted manager may approve this level');
    } else if (level.approverType === 'role') {
      if (!level.eligibleAdminIds.some((id) => String(id) === String(actor._id))) throw httpError(403, 'This account is not assigned to the approval role');
      const current = await Admin.findOne({ _id: actor._id, accessModel: 'rbac', isActive: true, 'rbac.roleId': level.roleId }).lean();
      if (!current || !(await AdminRole.exists({ _id: level.roleId, status: 'active' }))) throw httpError(403, 'Role membership is no longer active');
    }
    if (doc.requiredPermission !== 'superAdmin') await assertActorPermission(actor, req, doc.requiredPermission, doc.module, doc.recordId);
  }
  return level;
};

// Tells the people at a configured chain step that a request is now waiting for them (in-app + push via notifyAdmin).
// Never throws: a failed notification must not undo an approval decision that is already saved.
const notifyLevelApprovers = async (doc, index, { excludeAdminId = null } = {}) => {
  try {
    const level = doc.levels?.[index];
    if (!level || doc.chainSnapshot?.configured !== true || level.legacyPermission) return;
    const label = OPERATION_META[doc.operation]?.label || doc.operation;
    const payload = {
      event: notificationService.NOTIFICATION_EVENT?.APPROVAL_REQUEST || 'APPROVAL_REQUEST',
      title: `Approval needed: ${doc.requestNo}`,
      message: `${label} for ${doc.recordName || doc.recordRef || 'a record'} is waiting at ${level.name} (step ${index + 1} of ${doc.levels.length}).`.slice(0, 240),
      metadata: { approvalRequestId: doc._id, requestNo: doc.requestNo, operation: doc.operation, currentLevel: index },
      route: '/admin/approvals',
    };
    if (level.approverType === 'super_admin') {
      await notificationService.notifySuperAdmins?.({ ...payload, dedupeKey: `APR_LEVEL:${doc._id}:${index}`, excludeAdminId: excludeAdminId || doc.requestedBy });
      return;
    }
    for (const recipientId of level.eligibleAdminIds || []) {
      if (String(recipientId) === String(doc.requestedBy) || String(recipientId) === String(excludeAdminId || '')) continue;
      await notificationService.notifyAdmin?.(recipientId, { ...payload, dedupeKey: `APR_LEVEL:${doc._id}:${index}:${recipientId}` });
    }
  } catch (e) {
    console.warn('[APPROVAL] level notification failed:', e.message);
  }
};

const decideCurrentLevel = async ({ requestId, req, reason, reject = false, meta }) => {
  const id = oid(requestId, 'approval request');
  const existing = await ApprovalRequest.findById(id).lean();
  if (!existing) throw httpError(404, 'Approval request not found');
  if (existing.status !== 'pending_approval' || !existing.levels?.length) throw httpError(409, 'Request is not awaiting a configured approval level');
  const level = await assertCurrentLevelApprover(existing, req.user, req);
  const clean = String(reason || '').trim().slice(0, 500);
  if (reject && clean.length < 5) throw httpError(400, 'Rejection reason (5–500 characters) is required');
  const now = new Date();
  const last = existing.currentLevel >= existing.levels.length - 1;
  const set = { [`levels.${existing.currentLevel}.status`]: reject ? 'rejected' : 'approved', [`levels.${existing.currentLevel}.decidedBy`]: req.user._id,
    [`levels.${existing.currentLevel}.decisionReason`]: clean, [`levels.${existing.currentLevel}.decidedAt`]: now,
    [`levels.${existing.currentLevel}.history`]: [...(level.history || []), { action: reject ? 'rejected' : 'approved', by: req.user._id, at: now, reason: clean }] };
  if (reject) set.status = 'rejected';
  else if (last) { set.status = 'approved'; set.decidedBy = req.user._id; set.decidedAt = now; set.decisionReason = clean; }
  else { set.currentLevel = existing.currentLevel + 1; set[`levels.${existing.currentLevel + 1}.activeSince`] = now; set[`levels.${existing.currentLevel + 1}.nextReminderAt`] = new Date(now.getTime() + (existing.levels[existing.currentLevel + 1].reminderAfterHours || 24) * 3600000); set[`levels.${existing.currentLevel + 1}.escalateAt`] = new Date(now.getTime() + (existing.levels[existing.currentLevel + 1].escalateAfterHours || 48) * 3600000); }
  const updated = await ApprovalRequest.findOneAndUpdate({ _id: id, status: 'pending_approval', currentLevel: existing.currentLevel, [`levels.${existing.currentLevel}.status`]: 'pending', 'levels.decidedBy': { $ne: req.user._id } }, { $set: set, $push: { history: { status: reject ? 'rejected' : 'pending_approval', by: req.user._id, at: now, note: clean || 'Approved level' } } }, { returnDocument: 'after' });
  if (!updated) throw httpError(409, 'Approval step changed; refresh and try again');
  await writeAudit({ actorId: req.user._id, actorRole: req.user.role, category: 'approval', action: reject ? 'approval.rejected' : (last ? 'approval.approved' : 'approval.level_approved'), outcome: 'success', status: 200, module: updated.module, recordId: String(updated._id), targetAdminId: updated.requestedBy,
    detail: `${updated.requestNo} level ${existing.currentLevel + 1} ${reject ? 'rejected' : 'approved'}`, reason: clean, before: { status: existing.status, currentLevel: existing.currentLevel, levelStatus: 'pending' }, after: { status: updated.status, currentLevel: updated.currentLevel, levelStatus: updated.levels[existing.currentLevel].status }, ...(meta || {}) }, { throwOnError: true });
  if (reject || last) await notificationService.notifyAdmin?.(updated.requestedBy, {
    event: notificationService.NOTIFICATION_EVENT?.APPROVAL_REQUEST || 'APPROVAL_REQUEST',
    title: `${reject ? 'Rejected' : 'Approved'}: ${updated.requestNo}`,
    message: reject ? `Your ${OPERATION_META[updated.operation]?.label || updated.operation} request was rejected: ${clean}`.slice(0, 240)
      : `Your ${OPERATION_META[updated.operation]?.label || updated.operation} request was approved by ${req.user.name || 'the approver'}.${clean ? ` Comment: ${clean}` : ''}`.slice(0, 240),
    metadata: { approvalRequestId: updated._id, requestNo: updated.requestNo, operation: updated.operation, status: reject ? 'rejected' : 'approved' }, route: '/admin/approvals',
    dedupeKey: `APR_${reject ? 'REJECTED' : 'APPROVED'}:${updated._id}`,
  });
  if (!reject && !last) await notifyLevelApprovers(updated, updated.currentLevel, { excludeAdminId: req.user._id });
  return updated.toObject();
};

export const approveApprovalRequest = async ({ requestId, reason = '', executeNow = true, req, meta }) => {
  const existing = await ApprovalRequest.findById(oid(requestId, 'approval request')).lean();
  if (!existing) throw httpError(404, 'Approval request not found');
  if (existing.levels?.length) {
    const updated = await decideCurrentLevel({ requestId, req, reason, meta });
    if (updated.status === 'approved' && executeNow) return executeApprovalRequest({ requestId: updated._id, req, meta });
    return updated;
  }
  if (String(existing.requestedBy) === String(req.user._id)) {
    throw httpError(403, 'Maker-Checker violation: you cannot approve your own request');
  }
  if (isSuperAdminOnlyOp(existing.operation)) assertGenuineSuperAdminApprover(req.user);
  else await assertActorPermission(req.user, req, existing.requiredPermission, existing.module, existing.recordId);

  const cleanReason = String(reason || '').trim().slice(0, 500);
  const now = new Date();
  const updated = await ApprovalRequest.findOneAndUpdate(
    { _id: existing._id, status: 'pending_approval' },
    {
      $set: { status: 'approved', decidedBy: req.user._id, decidedAt: now, decisionReason: cleanReason },
      $push: { history: { status: 'approved', by: req.user._id, at: now, note: cleanReason || 'Approved' } },
    },
    { returnDocument: 'after' },
  );
  if (!updated) throw httpError(409, 'Request is no longer pending approval');

  await writeAudit({
    actorId: req.user._id,
    actorRole: req.user.role,
    category: 'approval',
    action: 'approval.approved',
    module: updated.module,
    recordId: String(updated._id),
    targetAdminId: updated.requestedBy,
    outcome: 'success',
    status: 200,
    detail: `${updated.requestNo} (${updated.operation}) approved`,
    reason: cleanReason || undefined,
    before: { status: 'pending_approval' },
    after: { status: 'approved' },
    ...(meta || {}),
  }, { throwOnError: true });

  if (isSuperAdminOnlyOp(updated.operation)) {
    await notificationService.notifyAdmin?.(updated.requestedBy, {
      event: notificationService.NOTIFICATION_EVENT?.APPROVAL_REQUEST || 'APPROVAL_REQUEST',
      title: `Approved: ${updated.requestNo}`,
      message: `Your ${OPERATION_META[updated.operation]?.label?.toLowerCase() || updated.operation} request for ${updated.recordName || updated.recordRef} was approved by ${req.user.name || 'Super Admin'}.${cleanReason ? ` Comment: ${cleanReason}` : ''}`.slice(0, 240),
      metadata: { approvalRequestId: updated._id, requestNo: updated.requestNo, operation: updated.operation, status: 'approved' },
      route: '/admin/approvals',
      dedupeKey: `APR_APPROVED:${updated._id}`,
    });
  }

  if (executeNow) {
    return executeApprovalRequest({ requestId: updated._id, req, meta });
  }
  return updated.toObject();
};

export const rejectApprovalRequest = async ({ requestId, reason, req, meta }) => {
  const chainDoc = await ApprovalRequest.findById(oid(requestId, 'approval request')).select('levels').lean();
  if (chainDoc?.levels?.length) return decideCurrentLevel({ requestId, req, reason, reject: true, meta });
  const cleanReason = String(reason || '').trim().slice(0, 500);
  if (cleanReason.length < 5) throw httpError(400, 'Rejection reason (5–500 characters) is required');

  const existing = await ApprovalRequest.findById(oid(requestId, 'approval request')).lean();
  if (!existing) throw httpError(404, 'Approval request not found');
  if (String(existing.requestedBy) === String(req.user._id)) {
    throw httpError(403, 'Maker-Checker violation: you cannot reject your own request');
  }
  if (isSuperAdminOnlyOp(existing.operation)) assertGenuineSuperAdminApprover(req.user);
  else await assertActorPermission(req.user, req, existing.requiredPermission, existing.module, existing.recordId);

  const now = new Date();
  const updated = await ApprovalRequest.findOneAndUpdate(
    { _id: existing._id, status: 'pending_approval' },
    {
      $set: { status: 'rejected', decidedBy: req.user._id, decidedAt: now, decisionReason: cleanReason },
      $push: { history: { status: 'rejected', by: req.user._id, at: now, note: cleanReason } },
    },
    { returnDocument: 'after' },
  );
  if (!updated) throw httpError(409, 'Request is no longer pending approval');

  await writeAudit({
    actorId: req.user._id,
    actorRole: req.user.role,
    category: 'approval',
    action: 'approval.rejected',
    module: updated.module,
    recordId: String(updated._id),
    targetAdminId: updated.requestedBy,
    outcome: 'success',
    status: 200,
    detail: `${updated.requestNo} (${updated.operation}) rejected: ${cleanReason}`.slice(0, 500),
    reason: cleanReason,
    before: { status: 'pending_approval' },
    after: { status: 'rejected' },
    ...(meta || {}),
  }, { throwOnError: true });

  if (isSuperAdminOnlyOp(updated.operation)) {
    await notificationService.notifyAdmin?.(updated.requestedBy, {
      event: notificationService.NOTIFICATION_EVENT?.APPROVAL_REQUEST || 'APPROVAL_REQUEST',
      title: `Rejected: ${updated.requestNo}`,
      message: `Your ${OPERATION_META[updated.operation]?.label?.toLowerCase() || updated.operation} request for ${updated.recordName || updated.recordRef} was rejected: ${cleanReason}`.slice(0, 240),
      metadata: { approvalRequestId: updated._id, requestNo: updated.requestNo, operation: updated.operation, status: 'rejected' },
      route: '/admin/approvals',
      dedupeKey: `APR_REJECTED:${updated._id}`,
    });
  }

  return updated.toObject();
};

export const overrideApprovalRequest = async ({ requestId, reason, req, meta }) => {
  const clean = String(reason || '').trim().slice(0, 500);
  if (clean.length < 5) throw httpError(400, 'Override reason (5–500 characters) is required');
  assertGenuineSuperAdminApprover(req.user);
  const existing = await ApprovalRequest.findById(oid(requestId, 'approval request')).lean();
  if (!existing) throw httpError(404, 'Approval request not found');
  if (String(existing.requestedBy) === String(req.user._id)) throw httpError(403, 'A Super Admin cannot override their own request');
  if (existing.status !== 'pending_approval' || !existing.levels?.length) throw httpError(409, 'Only a pending multi-level request can be overridden');
  const now = new Date();
  const set = { status: 'approved', decidedBy: req.user._id, decidedAt: now, decisionReason: clean };
  const history = [];
  for (let i = existing.currentLevel; i < existing.levels.length; i += 1) {
    set[`levels.${i}.status`] = 'overridden'; set[`levels.${i}.decidedBy`] = req.user._id; set[`levels.${i}.decisionReason`] = clean; set[`levels.${i}.decidedAt`] = now;
    history.push({ action: 'overridden', by: req.user._id, at: now, reason: clean });
  }
  const updated = await ApprovalRequest.findOneAndUpdate({ _id: existing._id, status: 'pending_approval', currentLevel: existing.currentLevel }, { $set: set, $push: { history: { status: 'approved', by: req.user._id, at: now, note: `Super Admin override: ${clean}` }, [`levels.${existing.currentLevel}.history`]: { $each: history } } }, { returnDocument: 'after' });
  if (!updated) throw httpError(409, 'Request changed before override could be applied');
  await writeAudit({ actorId: req.user._id, actorRole: req.user.role, category: 'approval', action: 'approval.overridden', outcome: 'success', status: 200, module: updated.module, recordId: String(updated._id), reason: clean,
    before: { status: existing.status, currentLevel: existing.currentLevel }, after: { status: updated.status, overriddenLevels: history.length }, detail: `${updated.requestNo} overridden by Super Admin`, ...(meta || {}) }, { throwOnError: true });
  return executeApprovalRequest({ requestId: updated._id, req, meta });
};

export const addApprovalComment = async ({ requestId, text, req, meta }) => {
  const clean = String(text || '').trim().slice(0, 500);
  if (clean.length < 1) throw httpError(400, 'Comment is required');
  const doc = await ApprovalRequest.findById(oid(requestId, 'approval request'));
  if (!doc) throw httpError(404, 'Approval request not found');
  const isRequester = String(doc.requestedBy) === String(req.user._id);
  if (!isRequester && !isSuperAdmin(req.user)) await assertCurrentLevelApprover(doc.toObject(), req.user, req);
  const at = new Date();
  const updated = await ApprovalRequest.findOneAndUpdate({ _id: doc._id, status: { $in: ['pending_approval', 'approved', 'rejected', 'executed', 'needs_review'] } }, { $push: { [`levels.${doc.currentLevel}.comments`]: { by: req.user._id, at, text: clean } } }, { returnDocument: 'after' });
  if (!updated) throw httpError(409, 'Request is no longer open for comments');
  await writeAudit({ actorId: req.user._id, actorRole: req.user.role, category: 'approval', action: 'approval.comment_added', outcome: 'success', status: 200, module: doc.module, recordId: String(doc._id), reason: clean, after: { currentLevel: doc.currentLevel }, ...(meta || {}) }, { throwOnError: true });
  return updated.toObject();
};

export const resolveNeedsReview = async ({ requestId, action, reason, req, meta }) => {
  assertGenuineSuperAdminApprover(req.user);
  const clean = String(reason || '').trim().slice(0, 500);
  if (clean.length < 5) throw httpError(400, 'Resolution reason (5–500 characters) is required');
  if (!['mark_done', 'rerun'].includes(action)) throw httpError(400, 'Action must be mark_done or rerun');
  const doc = await ApprovalRequest.findById(oid(requestId, 'approval request')).lean();
  if (!doc || doc.status !== 'needs_review') throw httpError(409, 'Request does not need execution review');
  if (String(doc.requestedBy) === String(req.user._id)) throw httpError(403, 'A Super Admin cannot resolve their own request');
  const now = new Date();
  const nextStatus = action === 'mark_done' ? 'executed' : 'approved';
  const updated = await ApprovalRequest.findOneAndUpdate({ _id: doc._id, status: 'needs_review' }, { $set: { status: nextStatus, ...(action === 'mark_done' ? { executedBy: req.user._id, executedAt: now } : {}), needsReviewReason: '' }, $push: { history: { status: nextStatus, by: req.user._id, at: now, note: `Super Admin ${action}: ${clean}` } } }, { returnDocument: 'after' });
  if (!updated) throw httpError(409, 'Request was already resolved');
  await writeAudit({ actorId: req.user._id, actorRole: req.user.role, category: 'approval', action: `approval.needs_review_${action}`, outcome: 'success', status: 200, recordId: String(doc._id), module: doc.module, reason: clean, before: { status: 'needs_review' }, after: { status: nextStatus }, ...(meta || {}) }, { throwOnError: true });
  return action === 'rerun' ? executeApprovalRequest({ requestId: doc._id, req, meta }) : updated.toObject();
};

export const sweepApprovalRemindersOnce = async (now = new Date()) => {
  // Only requests submitted under a configured chain get reminders and escalation. Operations nobody has configured
  // keep today's behaviour: the request waits, open to the same approvers, however long it takes.
  const rows = await ApprovalRequest.find({ status: 'pending_approval', 'chainSnapshot.configured': true }).limit(500).lean();
  let reminders = 0; let escalations = 0;
  for (const row of rows) {
    const index = row.currentLevel || 0; const level = row.levels?.[index];
    if (!level || level.status !== 'pending') continue;
    if (level.escalateAt && level.escalateAt <= now && level.approverType !== 'super_admin') {
      let nextIndex = index + 1;
      const updateSet = {};
      if (nextIndex < row.levels.length) {
        // The timed-out step is closed as escalated (shown in the timeline); it can no longer be approved.
        updateSet[`levels.${index}.status`] = 'escalated';
        updateSet.currentLevel = nextIndex; updateSet[`levels.${nextIndex}.activeSince`] = now;
        updateSet[`levels.${nextIndex}.nextReminderAt`] = new Date(now.getTime() + (row.levels[nextIndex].reminderAfterHours || 24) * 3600000);
        updateSet[`levels.${nextIndex}.escalateAt`] = new Date(now.getTime() + (row.levels[nextIndex].escalateAfterHours || 48) * 3600000);
      } else {
        const ids = await activeSuperAdminIds(row.requestedBy);
        updateSet[`levels.${index}.approverType`] = 'super_admin'; updateSet[`levels.${index}.teamId`] = null; updateSet[`levels.${index}.roleId`] = null;
        updateSet[`levels.${index}.eligibleAdminIds`] = ids; updateSet[`levels.${index}.escalateAt`] = new Date(now.getTime() + 24 * 3600000);
      }
      updateSet[`levels.${index}.history`] = [...(level.history || []), { action: 'escalated', at: now, reason: 'Approval time limit exceeded' }];
      const changed = await ApprovalRequest.findOneAndUpdate({ _id: row._id, status: 'pending_approval', currentLevel: index, [`levels.${index}.status`]: 'pending', [`levels.${index}.escalateAt`]: level.escalateAt }, { $set: updateSet, $push: { history: { status: 'pending_approval', by: row.requestedBy, at: now, note: 'Approval escalated' } } }, { returnDocument: 'after' });
      if (changed) {
        escalations += 1;
        const next = changed.levels[changed.currentLevel];
        await writeAudit({ actorRole: 'system', category: 'approval', action: 'approval.escalated', outcome: 'success', status: 200, recordId: String(row._id), module: row.module, before: { currentLevel: index, approverType: level.approverType }, after: { currentLevel: changed.currentLevel, approverType: next.approverType } }, { throwOnError: true });
        for (const recipientId of next.eligibleAdminIds || []) await notificationService.notifyAdmin?.(recipientId, { event: notificationService.NOTIFICATION_EVENT?.APPROVAL_REQUEST || 'APPROVAL_REQUEST', title: `Escalated approval: ${row.requestNo}`, message: `Approval has escalated to ${next.name}.`, metadata: { approvalRequestId: row._id, requestNo: row.requestNo, currentLevel: changed.currentLevel }, route: '/admin/approvals', dedupeKey: `APR_ESCALATED:${row._id}:${changed.currentLevel}:${now.getTime()}` });
      }
      continue;
    }
    if (level.nextReminderAt && level.nextReminderAt <= now) {
      const eligible = level.eligibleAdminIds?.length ? level.eligibleAdminIds : await activeSuperAdminIds(row.requestedBy);
      const changed = await ApprovalRequest.findOneAndUpdate({ _id: row._id, status: 'pending_approval', currentLevel: index, [`levels.${index}.nextReminderAt`]: level.nextReminderAt }, { $set: { [`levels.${index}.nextReminderAt`]: new Date(now.getTime() + 24 * 3600000) }, $push: { [`levels.${index}.history`]: { action: 'reminder', at: now, reason: 'Approval reminder sent' } } }, { returnDocument: 'after' });
      if (!changed) continue;
      for (const recipientId of eligible) await notificationService.notifyAdmin?.(recipientId, { event: notificationService.NOTIFICATION_EVENT?.APPROVAL_REQUEST || 'APPROVAL_REQUEST', title: `Approval reminder: ${row.requestNo}`, message: `Approval is waiting at ${level.name}.`, metadata: { approvalRequestId: row._id, requestNo: row.requestNo, currentLevel: index }, route: '/admin/approvals', dedupeKey: `APR_REMINDER:${row._id}:${index}:${Math.floor(now.getTime() / 86400000)}` });
      reminders += 1;
      await writeAudit({ actorRole: 'system', category: 'approval', action: 'approval.reminder_sent', outcome: 'success', status: 200, recordId: String(row._id), module: row.module, after: { currentLevel: index, recipients: eligible } }, { throwOnError: true });
    }
  }
  return { reminders, escalations };
};

let approvalSweepTimer;
export const startApprovalSweeper = () => { if (approvalSweepTimer) return approvalSweepTimer; const tick = () => sweepApprovalRemindersOnce().catch((e) => console.warn('[APPROVAL] reminder sweep failed:', e.message)); void tick(); approvalSweepTimer = setInterval(tick, 60 * 1000); approvalSweepTimer.unref(); return approvalSweepTimer; };

export const cancelApprovalRequest = async ({ requestId, reason = '', req, meta }) => {
  const existing = await ApprovalRequest.findById(oid(requestId, 'approval request')).lean();
  if (!existing) throw httpError(404, 'Approval request not found');
  const isOwner = String(existing.requestedBy) === String(req.user._id);
  if (!isOwner && !isSuperAdmin(req.user)) {
    throw httpError(403, 'Only the requester or a Super Admin can cancel this request');
  }
  if (!['draft', 'pending_approval', 'submitted'].includes(existing.status)) {
    throw httpError(409, `Cannot cancel a request in status "${existing.status}"`);
  }
  const cleanReason = String(reason || '').trim().slice(0, 500) || 'Cancelled by requester';
  const now = new Date();
  const updated = await ApprovalRequest.findOneAndUpdate(
    { _id: existing._id, status: { $in: ['draft', 'pending_approval', 'submitted'] } },
    {
      $set: { status: 'cancelled', cancelledAt: now, cancelReason: cleanReason },
      $push: { history: { status: 'cancelled', by: req.user._id, at: now, note: cleanReason } },
    },
    { returnDocument: 'after' },
  );
  if (!updated) throw httpError(409, 'Request can no longer be cancelled');

  await writeAudit({
    actorId: req.user._id,
    actorRole: req.user.role,
    category: 'approval',
    action: 'approval.cancelled',
    module: updated.module,
    recordId: String(updated.recordId || updated._id),
    outcome: 'success',
    status: 200,
    detail: `${updated.requestNo} (${updated.operation}) cancelled`,
    reason: cleanReason,
    before: { status: existing.status },
    after: { status: 'cancelled' },
    ...(meta || {}),
  }, { throwOnError: true });

  return updated.toObject();
};

export const listPendingRecordDeletes = async ({ module: moduleFilter, recordType } = {}) => {
  const filter = { operation: 'record_delete', status: { $in: OPEN_REQUEST_STATUSES } };
  if (moduleFilter) filter.module = moduleFilter;
  if (recordType) filter.recordType = recordType;
  return ApprovalRequest.find(filter)
    .select('requestNo operation module recordType recordId recordName recordRef status requestedBy submittedAt reason')
    .sort({ submittedAt: -1 })
    .limit(500)
    .lean();
};

export const downloadApprovedExport = async ({ requestId, req, meta }) => {
  const doc = await ApprovalRequest.findById(oid(requestId, 'approval request')).select('+exportArtifact.csvContent').lean();
  if (!doc || doc.operation !== 'sensitive_export') throw httpError(404, 'Export request not found');
  if (doc.status !== 'executed' || !doc.exportArtifact?.csvContent) {
    throw httpError(409, 'Export file is not ready — request must be approved and executed first');
  }
  if (String(doc.requestedBy) !== String(req.user._id) && !isSuperAdmin(req.user)) {
    throw httpError(403, 'Forbidden — you cannot access another user\'s restricted export file');
  }
  const opMeta = resolveExportMeta(doc.payload);
  await assertActorPermission(req.user, req, opMeta.requiredPermission, doc.module, null);

  void writeAudit({
    actorId: req.user._id,
    actorRole: req.user.role,
    category: 'approval',
    action: 'approval.export_downloaded',
    module: doc.module,
    recordId: String(doc._id),
    outcome: 'success',
    status: 200,
    detail: `Downloaded approved export ${doc.exportArtifact.filename}`,
    ...(meta || {}),
  });

  return doc.exportArtifact;
};

/* ------------------------------------------------------------------ dashboard queries ------------------------- */

const PERSON = 'name email role';
// Adds team and role names to each step for display. Run only after any approver checks, which need the raw ids.
const withLevelNames = (rows) => (rows.length ? ApprovalRequest.populate(rows, [{ path: 'levels.teamId', select: 'name code', model: ApprovalTeam }, { path: 'levels.roleId', select: 'name', model: AdminRole }]) : rows);

/**
 * One request with its full step timeline, comments and what the viewer may do.
 * Visible to: Super Admin, the requester, anyone who decided or commented on a step, and the current step's approvers.
 */
export const getApprovalRequestDetail = async ({ requestId, req }) => {
  const raw = await ApprovalRequest.findById(oid(requestId, 'approval request')).lean();
  if (!raw) throw httpError(404, 'Approval request not found');
  const me = String(req.user._id);
  const superAdmin = isSuperAdmin(req.user);
  const isRequester = String(raw.requestedBy) === me;
  const touched = (raw.levels || []).some((l) => String(l.decidedBy || '') === me || (l.comments || []).some((c) => String(c.by) === me))
    || [raw.decidedBy, raw.executedBy].some((id) => String(id || '') === me);
  let canAct = false;
  if (raw.status === 'pending_approval' && !isRequester) {
    try {
      if (raw.levels?.length) await assertCurrentLevelApprover(raw, req.user, req);
      else if (isSuperAdminOnlyOp(raw.operation)) assertGenuineSuperAdminApprover(req.user);
      else await assertActorPermission(req.user, req, raw.requiredPermission, raw.module, raw.recordId);
      canAct = true;
    } catch { /* viewer is not an approver of the current step */ }
  }
  if (!superAdmin && !isRequester && !touched && !canAct) {
    // Reporting Managers may open what the Task monitor shows them (loaded lazily: the monitor imports this file).
    const { canViewInMonitor } = await import('./approvalMonitor.service.js');
    if (!(await canViewInMonitor(req, raw))) throw httpError(403, 'You do not have access to this approval request');
  }
  const open = ['pending_approval', 'approved', 'rejected', 'executed', 'needs_review'].includes(raw.status);
  const doc = await ApprovalRequest.findById(raw._id)
    .populate('requestedBy', PERSON).populate('decidedBy', PERSON).populate('executedBy', PERSON)
    .populate('history.by', PERSON)
    .populate({ path: 'levels.decidedBy', select: PERSON, model: Admin })
    .populate({ path: 'levels.comments.by', select: PERSON, model: Admin })
    .populate({ path: 'levels.history.by', select: PERSON, model: Admin })
    .populate({ path: 'levels.eligibleAdminIds', select: 'name email', model: Admin })
    .populate({ path: 'levels.teamId', select: 'name code', model: ApprovalTeam })
    .populate({ path: 'levels.roleId', select: 'name', model: AdminRole })
    .lean();
  const genuineSuper = superAdmin && req.user.isActive;
  return {
    ...doc,
    permissions: {
      canApprove: canAct,
      canReject: canAct,
      canComment: open && (superAdmin || isRequester || canAct),
      canOverride: genuineSuper && !isRequester && raw.status === 'pending_approval' && (raw.levels?.length || 0) > 0,
      canResolveReview: genuineSuper && !isRequester && raw.status === 'needs_review',
    },
  };
};

export const listMyApprovalRequests = async ({ req, status }) => {
  const filter = { requestedBy: req.user._id };
  if (status && status !== 'all') filter.status = status;
  return ApprovalRequest.find(filter)
    .sort({ createdAt: -1 })
    .limit(100)
    .populate('requestedBy', 'name email')
    .populate('decidedBy', 'name email')
    .populate('executedBy', 'name email')
    .lean()
    .then(withLevelNames);
};

export const listPendingForMyApproval = async ({ req }) => {
  const statuses = isSuperAdmin(req.user) ? ['pending_approval', 'needs_review'] : ['pending_approval'];
  const rows = await ApprovalRequest.find({ status: { $in: statuses }, requestedBy: { $ne: req.user._id } })
    .sort({ submittedAt: 1, createdAt: 1 })
    .limit(100)
    .populate('requestedBy', 'name email role')
    .lean();
  if (isSuperAdmin(req.user)) return withLevelNames(rows);
  // Delete / restore / vehicle requests stay Super-Admin-only unless a configured chain puts a team, role or
  // manager at the current step; then that step's approvers see it (the check below confirms who exactly).
  const eligible = rows.filter((r) => !isSuperAdminOnlyOp(r.operation)
    || (r.chainSnapshot?.configured === true && r.levels?.[r.currentLevel || 0] && r.levels[r.currentLevel || 0].approverType !== 'super_admin'));
  if (!isRoleAccount(req.user)) {
    const rowsForLegacy = [];
    for (const r of eligible) {
      if (r.status !== 'pending_approval') continue;
      if (!r.levels?.length) { rowsForLegacy.push(r); continue; }
      try { await assertCurrentLevelApprover(r, req.user, req); rowsForLegacy.push(r); } catch { /* not eligible for this step */ }
    }
    return withLevelNames(rowsForLegacy);
  }
  const access = req.adminPermissions || (await effectiveAccess(req.user));
  const out = [];
  for (const r of eligible) {
    if (r.status !== 'pending_approval') continue;
    if (r.levels?.length) {
      try { await assertCurrentLevelApprover(r, req.user, req); out.push(r); } catch { /* not eligible for this step */ }
      continue;
    }
    if (!canDo(access, r.requiredPermission)) continue;
    if (r.recordId) {
      const scope = await getRecordScopeContext(req, r.module);
      if (scope.scope !== 'all' && !scope.allowedIds.some((id) => String(id) === String(r.recordId))) continue;
    }
    out.push(r);
  }
  return withLevelNames(out);
};

export const listApprovalHistory = async ({ req, status, operation, module: moduleFilter }) => {
  const filter = { status: { $in: ['approved', 'rejected', 'executed', 'execution_failed', 'needs_review', 'cancelled'] } };
  if (status && status !== 'all') filter.status = status;
  if (operation && operation !== 'all') filter.operation = operation;
  if (moduleFilter && moduleFilter !== 'all') filter.module = moduleFilter;
  if (!isSuperAdmin(req.user)) {
    filter.$or = [{ requestedBy: req.user._id }, { decidedBy: req.user._id }, { executedBy: req.user._id }, { 'levels.decidedBy': req.user._id }];
  }
  return ApprovalRequest.find(filter)
    .sort({ updatedAt: -1 })
    .limit(150)
    .populate('requestedBy', 'name email role')
    .populate('decidedBy', 'name email role')
    .populate('executedBy', 'name email role')
    .lean()
    .then(withLevelNames);
};
