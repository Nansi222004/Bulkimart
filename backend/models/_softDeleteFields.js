import mongoose from 'mongoose';

/**
 * Standard soft-delete fields shared across all admin-deletable models (Phase 2).
 */
export const softDeleteFields = () => ({
  isDeleted: { type: Boolean, default: false, index: true },
  deletedAt: { type: Date, default: null },
  deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  deleteReason: { type: String, default: '' },
  deleteRequestId: { type: mongoose.Schema.Types.ObjectId, ref: 'ApprovalRequest', default: null },
});

/**
 * Metadata-only fields for models that already declare `isDeleted` (e.g. Product).
 */
export const softDeleteMetadataFields = () => ({
  deletedAt: { type: Date, default: null },
  deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  deleteReason: { type: String, default: '' },
  deleteRequestId: { type: mongoose.Schema.Types.ObjectId, ref: 'ApprovalRequest', default: null },
});
