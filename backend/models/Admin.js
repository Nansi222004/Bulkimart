import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const adminSchema = new mongoose.Schema(
  {
    name:        { type: String, required: true, default: "Super Admin" },
    email:       { type: String, required: true, unique: true, lowercase: true },
    password:    { type: String, required: true },
    role:        { type: String, enum: ["superAdmin", "admin", "moderator"], default: "admin" },
    permissions: [String], // e.g. ['manage_sellers','manage_orders','view_reports']
    pushTokens: { type: [{ token: String, platform: { type: String, enum: ['web', 'app'] }, active: { type: Boolean, default: true }, deviceId: String, lastUsedAt: Date, sessionRoles: { type: [String], default: undefined } }], default: [], select: false },
    avatar:      String,
    lastLogin:   Date,
    isActive:    { type: Boolean, default: true },
    /**
     * RBAC Phase 0. Every admin token carries the epoch it was issued under; raising it ends all of this
     * account's sessions at once (access revoked, "End all sessions"). Absent = 0, the epoch of every token
     * issued before this existed, so nobody is signed out by the change itself.
     */
    sessionEpoch: { type: Number, default: 0 },
    /**
     * Legacy Admin migration (temporary). Every account starts on today's access ("legacy"); the owner reviews
     * each one (Access & Security → Account review) and, in Phase 1, approves its new role. Absent = pending.
     */
    accessMigration: {
      status: { type: String, enum: ['pending', 'reviewed', 'migrated'], default: undefined },
      note: { type: String, maxlength: 500 },
      reviewedAt: Date,
      reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
      // Phase 1: what the account held before it moved to a role, kept so the move can be undone exactly.
      legacyRole: String,
      legacyPermissions: { type: [String], default: undefined },
      migratedAt: Date,
      migratedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
    },
    /**
     * RBAC Phase 1. Absent / 'legacy' = today's access (unchanged until the Super Admin moves the account to a role).
     * 'rbac' = every admin API is checked against the account's role and its unexpired extra permissions. For these
     * accounts `permissions` holds only the old permission tags derived from those grants (see adminRbac.service.js),
     * so existing checks such as manage_finance keep working; it is never edited by hand.
     */
    accessModel: { type: String, enum: ['legacy', 'rbac'], default: undefined },
    rbac: {
      departmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminDepartment' },
      roleId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminRole' },
      reportsTo: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
      extraGrants: {
        type: [{
          permission: { type: String, required: true }, // 'reports.export'
          expiresAt: { type: Date, required: true },
          grantedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
          grantedAt: { type: Date, default: Date.now },
          note: { type: String, maxlength: 200 },
        }],
        default: undefined,
      },
      // RBAC Phase 2: optional staff-level record scope overrides and unmasked sensitive-field grants
      recordScopes: { type: Map, of: { type: String, enum: ['all', 'department', 'assigned', 'created_by', 'none'] }, default: undefined },
      unmaskedFields: { type: [String], default: undefined },
    },
    employeeId: { type: String, trim: true, maxlength: 40 },
    mobile: { type: String, trim: true, maxlength: 15 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
    // Set-password link (invite or reset). Only the SHA-256 of the token is stored; the token itself is only in the email.
    passwordSetup: {
      type: { tokenHash: String, purpose: { type: String, enum: ['invite', 'reset'] }, expiresAt: Date, sentAt: Date },
      default: undefined,
      select: false,
    },
    passwordSetAt: Date,
    disabled: { at: Date, by: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' }, reason: { type: String, maxlength: 300 } },
    // RBAC Phase 4: basic login alert tracking (no device fingerprinting)
    consecutiveFailedLogins: { type: Number, default: 0 },
    lastFailedLoginAt: Date,
    lastFailedAlertAt: Date,
    knownDevices: { type: [String], default: [] },
  },
  { timestamps: true }
);

// Set-password links are looked up by the token's hash.
adminSchema.index({ 'passwordSetup.tokenHash': 1 }, { sparse: true });

// Match admin entered password to hashed password in database
adminSchema.methods.matchPassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

// Encrypt password using bcrypt pre-save hook
adminSchema.pre("save", async function () {
  if (!this.isModified("password")) return;
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

const Admin = mongoose.model("Admin", adminSchema);
export default Admin;
