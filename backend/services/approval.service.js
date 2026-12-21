import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import ApprovalPolicy, { APPROVAL_OPERATIONS, RECORD_APPROVAL_OPERATIONS } from '../models/ApprovalPolicy.js';
import ApprovalRequest from '../models/ApprovalRequest.js';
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
};

const isRecordOp = (op) => RECORD_APPROVAL_OPERATIONS.includes(op);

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
  const before = { enabled: current.enabled, rules: current.rules, moduleRules: current.moduleRules };
  const updated = await ApprovalPolicy.findByIdAndUpdate(
    'current',
    {
      $set: { enabled: nextEnabled, rules: nextRules, moduleRules: nextModuleRules, note, updatedBy: actor._id, revision: (current.revision || 1) + 1 },
      $push: { history: { $each: [{ revision: current.revision || 1, changedAt: new Date(), changedBy: actor._id, note, before }], $slice: -50 } },
    },
    { upsert: true, returnDocument: 'after', runValidators: true },
  ).lean();
  invalidateApprovalPolicyCache();
  void writeAudit({
    actorId: actor._id,
    actorRole: actor.role,
    category: 'approval',
    action: 'approval.policy_updated',
    outcome: 'success',
    status: 200,
    detail: `Approval policy updated (rev ${updated.revision}): ${note}`.slice(0, 500),
    reason: note,
    before,
    after: { enabled: nextEnabled, rules: nextRules, moduleRules: nextModuleRules },
    ...(meta || {}),
  });
  return getApprovalPolicy({ fresh: true, actor });
};

export const isApprovalRequired = async (operation, amount = 0) => {
  const policy = await getApprovalPolicy();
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
const OPEN_REQUEST_STATUSES = ['submitted', 'pending_approval', 'approved', 'executing'];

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
  const scopeRecordId = ctx.recordType === 'review' ? ctx.ownerUserId : targetRecordId;
  if (isRecordOp(operation) && operation === 'record_permanent_delete' && !isSuperAdmin(req.user)) {
    throw httpError(403, 'Only a genuine Super Admin can request permanent deletion.');
  }
  await assertActorPermission(req.user, req, opMeta.requesterPermission, opMeta.module, scopeRecordId);

  // One open request per record: prevent duplicate delete/restore/permanent-delete or money requests.
  if (targetRecordId && (SINGLE_REQUEST_OPERATIONS.includes(operation) || isRecordOp(operation))) {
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
    history.push({ status: 'pending_approval', by: req.user._id, at: now, note: isRecordOp(operation) ? 'Awaiting Super Admin approval' : 'Awaiting independent approver' });
  }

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
    beforeSnapshot: ctx.beforeSnapshot,
    history,
  });

  void writeAudit({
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
  });

  if (submitNow && isRecordOp(operation)) {
    void notificationService.notifySuperAdmins?.({
      event: notificationService.NOTIFICATION_EVENT?.APPROVAL_REQUEST || 'APPROVAL_REQUEST',
      title: `${OPERATION_META[operation]?.label || operation} request (${doc.requestNo})`,
      message: `${req.user.name || 'Staff'} requested ${OPERATION_META[operation]?.label?.toLowerCase() || operation} for ${doc.recordName || doc.recordRef}. Reason: ${reason}`.slice(0, 240),
      metadata: { approvalRequestId: doc._id, requestNo: doc.requestNo, operation, module: opMeta.module, recordType: doc.recordType, recordId: targetRecordId },
      route: '/admin/approvals',
      dedupeKey: `APR_SUBMIT:${doc._id}`,
      excludeAdminId: req.user._id,
    });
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
  await assertActorPermission(req.user, req, opMeta.requesterPermission, doc.module, doc.recordType === 'review' ? null : doc.recordId);
  if (doc.recordId && (SINGLE_REQUEST_OPERATIONS.includes(doc.operation) || isRecordOp(doc.operation))) {
    const dupFilter = { _id: { $ne: doc._id }, operation: doc.operation, recordId: doc.recordId, status: { $in: OPEN_REQUEST_STATUSES } };
    if (doc.recordType) dupFilter.recordType = doc.recordType;
    const open = await ApprovalRequest.findOne(dupFilter).select('requestNo status').lean();
    if (open) throw httpError(409, `${open.requestNo} is already open for ${doc.recordName || doc.recordRef} (${open.status.replace(/_/g, ' ')}).`, { code: 'APPROVAL_ALREADY_OPEN', requestNo: open.requestNo });
  }
  if (doc.operation === 'customer_refund') await assertReturnRefundable(doc.recordId);

  const now = new Date();
  doc.reason = cleanReason;
  doc.submittedAt = now;
  doc.status = 'pending_approval';
  doc.history.push(
    { status: 'submitted', by: req.user._id, at: now, note: cleanReason },
    { status: 'pending_approval', by: req.user._id, at: now, note: isRecordOp(doc.operation) ? 'Awaiting Super Admin approval' : 'Awaiting independent approver' },
  );
  await doc.save();

  void writeAudit({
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
  });

  if (isRecordOp(doc.operation)) {
    void notificationService.notifySuperAdmins?.({
      event: notificationService.NOTIFICATION_EVENT?.APPROVAL_REQUEST || 'APPROVAL_REQUEST',
      title: `${OPERATION_META[doc.operation]?.label || doc.operation} request (${doc.requestNo})`,
      message: `${req.user.name || 'Staff'} requested ${OPERATION_META[doc.operation]?.label?.toLowerCase() || doc.operation} for ${doc.recordName || doc.recordRef}. Reason: ${cleanReason}`.slice(0, 240),
      metadata: { approvalRequestId: doc._id, requestNo: doc.requestNo, operation: doc.operation, module: doc.module, recordType: doc.recordType, recordId: doc.recordId },
      route: '/admin/approvals',
      dedupeKey: `APR_SUBMIT:${doc._id}`,
      excludeAdminId: req.user._id,
    });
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
  if (['rejected', 'draft', 'submitted', 'pending_approval', 'cancelled'].includes(existing.status)) {
    throw httpError(409, `Cannot execute request in status "${existing.status}" — approval is required first`);
  }
  if (existing.status === 'executed') {
    throw httpError(409, 'This approval request has already been executed');
  }
  if (isRecordOp(existing.operation)) assertGenuineSuperAdminApprover(req.user);
  else await assertActorPermission(req.user, req, existing.requiredPermission, existing.module, existing.recordId);

  const claimed = await ApprovalRequest.findOneAndUpdate(
    { _id: existing._id, status: { $in: ['approved', 'execution_failed'] } },
    { $set: { status: 'executing' } },
    { returnDocument: 'after' },
  );
  if (!claimed) throw httpError(409, 'Request is already executing or executed');

  try {
    const out = await runApprovedExecution({ doc: claimed, executor: req.user, meta });
    claimed.status = 'executed';
    claimed.executedBy = req.user._id;
    claimed.executedAt = new Date();
    claimed.executionError = '';
    claimed.afterSnapshot = out.afterSnapshot;
    claimed.executionResult = out.result;
    if (out.exportArtifact) claimed.exportArtifact = out.exportArtifact;
    claimed.history.push({ status: 'executed', by: req.user._id, at: new Date(), note: 'Executed successfully' });
    await claimed.save();

    void writeAudit({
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
    });

    const plain = claimed.toObject();
    if (plain.exportArtifact) delete plain.exportArtifact.csvContent;
    return plain;
  } catch (error) {
    claimed.status = 'execution_failed';
    claimed.executionError = String(error.message || 'Execution failed').slice(0, 500);
    claimed.history.push({ status: 'execution_failed', by: req.user._id, at: new Date(), note: claimed.executionError });
    await claimed.save();

    void writeAudit({
      actorId: req.user._id,
      actorRole: req.user.role,
      category: 'approval',
      action: 'approval.execution_failed',
      module: claimed.module,
      recordId: String(claimed._id),
      targetAdminId: claimed.requestedBy,
      outcome: 'failed',
      status: error.status || 500,
      detail: `${claimed.requestNo} execution failed: ${claimed.executionError}`.slice(0, 500),
      ...(meta || {}),
    });

    throw error;
  }
};

export const approveApprovalRequest = async ({ requestId, reason = '', executeNow = true, req, meta }) => {
  const existing = await ApprovalRequest.findById(oid(requestId, 'approval request')).lean();
  if (!existing) throw httpError(404, 'Approval request not found');
  if (String(existing.requestedBy) === String(req.user._id)) {
    throw httpError(403, 'Maker-Checker violation: you cannot approve your own request');
  }
  if (isRecordOp(existing.operation)) assertGenuineSuperAdminApprover(req.user);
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

  void writeAudit({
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
  });

  if (isRecordOp(updated.operation)) {
    void notificationService.notifyAdmin?.(updated.requestedBy, {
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
  const cleanReason = String(reason || '').trim().slice(0, 500);
  if (cleanReason.length < 5) throw httpError(400, 'Rejection reason (5–500 characters) is required');

  const existing = await ApprovalRequest.findById(oid(requestId, 'approval request')).lean();
  if (!existing) throw httpError(404, 'Approval request not found');
  if (String(existing.requestedBy) === String(req.user._id)) {
    throw httpError(403, 'Maker-Checker violation: you cannot reject your own request');
  }
  if (isRecordOp(existing.operation)) assertGenuineSuperAdminApprover(req.user);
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

  void writeAudit({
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
  });

  if (isRecordOp(updated.operation)) {
    void notificationService.notifyAdmin?.(updated.requestedBy, {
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

  void writeAudit({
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
  });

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

export const listMyApprovalRequests = async ({ req, status }) => {
  const filter = { requestedBy: req.user._id };
  if (status && status !== 'all') filter.status = status;
  return ApprovalRequest.find(filter)
    .sort({ createdAt: -1 })
    .limit(100)
    .populate('requestedBy', 'name email')
    .populate('decidedBy', 'name email')
    .populate('executedBy', 'name email')
    .lean();
};

export const listPendingForMyApproval = async ({ req }) => {
  const rows = await ApprovalRequest.find({ status: 'pending_approval', requestedBy: { $ne: req.user._id } })
    .sort({ submittedAt: 1, createdAt: 1 })
    .limit(100)
    .populate('requestedBy', 'name email role')
    .lean();
  if (isSuperAdmin(req.user)) return rows;
  const eligible = rows.filter((r) => !isRecordOp(r.operation));
  if (!isRoleAccount(req.user)) return eligible;
  const access = req.adminPermissions || (await effectiveAccess(req.user));
  const out = [];
  for (const r of eligible) {
    if (!canDo(access, r.requiredPermission)) continue;
    if (r.recordId) {
      const scope = await getRecordScopeContext(req, r.module);
      if (scope.scope !== 'all' && !scope.allowedIds.some((id) => String(id) === String(r.recordId))) continue;
    }
    out.push(r);
  }
  return out;
};

export const listApprovalHistory = async ({ req, status, operation, module: moduleFilter }) => {
  const filter = { status: { $in: ['approved', 'rejected', 'executed', 'execution_failed', 'cancelled'] } };
  if (status && status !== 'all') filter.status = status;
  if (operation && operation !== 'all') filter.operation = operation;
  if (moduleFilter && moduleFilter !== 'all') filter.module = moduleFilter;
  if (!isSuperAdmin(req.user)) {
    filter.$or = [{ requestedBy: req.user._id }, { decidedBy: req.user._id }, { executedBy: req.user._id }];
  }
  return ApprovalRequest.find(filter)
    .sort({ updatedAt: -1 })
    .limit(150)
    .populate('requestedBy', 'name email role')
    .populate('decidedBy', 'name email role')
    .populate('executedBy', 'name email role')
    .lean();
};
