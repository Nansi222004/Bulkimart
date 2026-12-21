import mongoose from 'mongoose';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, paginated, httpError } from '../utils/response.js';
import { isRecordOperationRequired, countActiveSuperAdmins, SOLE_SUPER_ADMIN_NOTE, auditSoleSuperAdminOutcome } from '../services/recordDeleteApproval.service.js';
import { reconcileRecycleBinItem, TRANSITIONAL_STATUSES } from '../services/recycleBinConsistency.service.js';
import { isSuperAdmin } from '../constants/adminPermissions.js';
import { createApprovalRequest } from '../services/approval.service.js';
import { requestMeta } from '../services/adminSecurity.service.js';
import { recordDomainAudit } from '../services/auditDiff.service.js';
import {
  MODULE_FOR_TYPE,
  assertAdminModuleAccess,
  assertDirectPermanentDeleteAllowed,
  checkPermanentDeleteDependencies,
  executePermanentDeleteRecord,
  executeRestoreRecord,
  listRecycleBinItems,
} from '../services/recycleBin.service.js';
import RecycleBinItem from '../models/RecycleBinItem.js';

export const listRecycleBin = asyncHandler(async (req, res) => {
  const { module, status = 'deleted', search, from, to, page, limit } = req.query;
  const result = await listRecycleBinItems({ req, module, status, search, from, to, page, limit });
  return paginated(res, result.rows, { page: result.page, limit: result.limit, total: result.total });
});

export const restoreFromRecycleBin = asyncHandler(async (req, res) => {
  const { recordType, recordId } = req.params;
  const moduleKey = MODULE_FOR_TYPE[recordType];
  if (!moduleKey) throw httpError(400, `Unsupported record type: ${recordType}`);

  await assertAdminModuleAccess(req.user, moduleKey, 'edit');
  const reason = String(req.body?.reason || '').trim().slice(0, 500);

  const approvalRequired = await isRecordOperationRequired('record_restore', moduleKey);
  // Same rule as delete: the only active Super Admin has no second approver, so a request they raise could never
  // be decided. They restore directly with a reason, and the audit entry says so.
  const soleSuperAdmin = approvalRequired && isSuperAdmin(req.user) && Boolean(req.user?.isActive)
    && (await countActiveSuperAdmins()) <= 1;
  if (soleSuperAdmin && reason.length < 5) {
    throw httpError(400, 'Restore approval is enabled for this module — provide a reason (5–500 characters).');
  }
  if (approvalRequired && !soleSuperAdmin) {
    if (reason.length < 5) {
      throw httpError(400, 'Restore approval is enabled for this module — provide a reason (5–500 characters).');
    }
    const submitted = await createApprovalRequest({
      input: {
        operation: 'record_restore',
        recordType,
        recordId,
        reason,
        submit: true,
      },
      req,
      meta: requestMeta(req),
    });
    return res.status(202).json({
      success: true,
      approvalRequired: true,
      message: 'Restore request submitted for Super Admin approval.',
      data: submitted,
    });
  }

  const out = await executeRestoreRecord({
    recordType,
    recordId,
    actorId: req.user._id,
    actorRole: req.user.role,
    reason: soleSuperAdmin ? `${SOLE_SUPER_ADMIN_NOTE}: ${reason}` : reason,
    req,
  });
  return ok(res, out, 'Record restored from Recycle Bin');
});

export const permanentDeleteFromRecycleBin = asyncHandler(async (req, res) => {
  const { recordType, recordId } = req.params;
  const moduleKey = MODULE_FOR_TYPE[recordType];
  if (!moduleKey) throw httpError(400, `Unsupported record type: ${recordType}`);

  if (!mongoose.isValidObjectId(recordId)) throw httpError(400, 'Invalid record id');
  let binItem = await RecycleBinItem.findOne({ recordType, recordId, status: 'deleted' }).lean();
  if (!binItem) {
    // An entry left mid-operation by an interrupted request is settled from the record's real state first.
    const stuck = await RecycleBinItem.findOne({ recordType, recordId, status: { $in: TRANSITIONAL_STATUSES } }).sort({ updatedAt: -1 }).lean();
    const settled = stuck ? await reconcileRecycleBinItem(stuck) : null;
    if (settled === 'deleted') binItem = await RecycleBinItem.findOne({ recordType, recordId, status: 'deleted' }).lean();
    else if (settled === 'permanently_deleted') throw httpError(409, 'This record has already been permanently deleted.', { code: 'RECYCLE_BIN_ALREADY_PROCESSED' });
    else if (stuck && !settled) throw httpError(409, 'Another operation on this record is still in progress. Try again in a moment.', { code: 'RECYCLE_BIN_LOCKED' });
  }
  if (!binItem) {
    const latest = await RecycleBinItem.findOne({ recordType, recordId }).sort({ updatedAt: -1, _id: -1 }).lean();
    if (latest?.status === 'permanently_deleted' || latest?.status === 'restored') {
      throw httpError(409, `This record has already been ${latest.status.replace(/_/g, ' ')}.`, { code: 'RECYCLE_BIN_ALREADY_PROCESSED' });
    }
    throw httpError(404, 'Deleted record not found in Recycle Bin');
  }

  let gate;
  try {
    await checkPermanentDeleteDependencies(recordType, recordId);

    gate = await assertDirectPermanentDeleteAllowed({
      moduleKey,
      recordType,
      recordId,
      req,
      recordName: binItem.recordName,
    });
  } catch (err) {
    await recordDomainAudit({
      req,
      source: 'approval',
      category: 'approval',
      action: 'record.permanent_delete_failed',
      module: moduleKey,
      recordType,
      recordId: String(recordId),
      recordName: binItem.recordName || String(recordId),
      outcome: 'failed',
      status: err?.status || 500,
      reason: String(req.body?.reason || '').trim().slice(0, 500) || undefined,
      errorMessage: err?.message || 'Permanent delete failed',
      detail: `Failed to permanently delete ${recordType} (${binItem.recordName || recordId}): ${err?.message || 'Permanent delete failed'}`,
    });
    throw err;
  }

  const sole = gate.mode === 'sole_super_admin';
  const soleAudit = {
    req, action: 'record.permanent_delete_sole_super_admin', module: moduleKey, recordType, recordId,
    recordName: binItem.recordName, reason: gate.reason, label: `Permanent delete of ${recordType}`,
  };
  let out;
  try {
    out = await executePermanentDeleteRecord({
      recordType,
      recordId,
      actorId: req.user._id,
      actorRole: req.user.role,
      reason: gate.reason || req.body?.reason || '',
      req,
    });
  } catch (err) {
    // Only a sole-Super-Admin action needs its own entry here; it must say "failed", never "success".
    if (sole) await auditSoleSuperAdminOutcome({ ...soleAudit, error: err });
    throw err;
  }
  if (sole) await auditSoleSuperAdminOutcome(soleAudit);
  return ok(res, out, 'Record permanently deleted');
});
