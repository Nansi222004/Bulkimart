import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

const recycleBinItemSchema = new Schema(
  {
    recordType: { type: String, required: true, index: true },
    recordId: { type: ObjectId, required: true, index: true },
    module: { type: String, required: true, index: true },
    recordName: { type: String, default: '' },
    recordRef: { type: String, default: '' },

    status: {
      type: String,
      // 'deleting' = entry reserved before the record is soft-deleted (see recycleBinConsistency.service.js).
      enum: ['deleting', 'deleted', 'restoring', 'restored', 'permanently_deleting', 'permanently_deleted'],
      default: 'deleted',
      index: true,
    },

    deletedBy: { type: ObjectId, ref: 'Admin', default: null },
    deletedAt: { type: Date, default: Date.now, index: true },
    deleteReason: { type: String, default: '' },
    deleteRequestId: { type: ObjectId, ref: 'ApprovalRequest', default: null },
    approvedBy: { type: ObjectId, ref: 'Admin', default: null },
    approvedAt: { type: Date, default: null },
    soleSuperAdmin: { type: Boolean, default: false },

    restoredBy: { type: ObjectId, ref: 'Admin', default: null },
    restoredAt: { type: Date, default: null },
    restoreReason: { type: String, default: '' },
    restoreRequestId: { type: ObjectId, ref: 'ApprovalRequest', default: null },

    permanentlyDeletedBy: { type: ObjectId, ref: 'Admin', default: null },
    permanentlyDeletedAt: { type: Date, default: null },
    permanentDeleteReason: { type: String, default: '' },
    permanentDeleteRequestId: { type: ObjectId, ref: 'ApprovalRequest', default: null },

    /** Minimal pre-delete state needed to restore cleanly (e.g. previous status/isActive/slug). */
    snapshot: { type: Schema.Types.Mixed, default: null },

    /** Operation lease metadata so concurrent workers and recovery never collide. */
    leaseToken: { type: String, default: null, index: true },
    leaseOperation: { type: String, enum: ['soft_delete', 'restore', 'permanent_delete', null], default: null },
    leaseClaimedAt: { type: Date, default: null },
    leaseExpiresAt: { type: Date, default: null, index: true },

    /** Bounded recovery tracking so one failing item never blocks the queue. */
    recoveryAttempts: { type: Number, default: 0 },
    lastRecoveryAt: { type: Date, default: null },
    lastRecoveryError: { type: String, default: '' },
    recoveryExhausted: { type: Boolean, default: false, index: true },

    /** Deferred/retryable media cleanup after DB deletion (e.g. training video uploads). */
    pendingFileCleanup: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true },
);

recycleBinItemSchema.index({ module: 1, status: 1, deletedAt: -1 });
recycleBinItemSchema.index({ recordType: 1, recordId: 1, status: 1 });
recycleBinItemSchema.index({ status: 1, recoveryExhausted: 1, leaseExpiresAt: 1 });

const RecycleBinItem = model('RecycleBinItem', recycleBinItemSchema);
export default RecycleBinItem;
