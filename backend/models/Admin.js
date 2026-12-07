import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const adminSchema = new mongoose.Schema(
  {
    name:        { type: String, required: true, default: "Super Admin" },
    email:       { type: String, required: true, unique: true, lowercase: true },
    password:    { type: String, required: true },
    role:        { type: String, enum: ["superAdmin", "admin", "moderator"], default: "admin" },
    permissions: [String], // e.g. ['manage_sellers','manage_orders','view_reports']
    pushTokens: { type: [{ token: String, platform: { type: String, enum: ['web', 'app'] }, active: { type: Boolean, default: true }, deviceId: String, lastUsedAt: Date, sessionRoles: [String] }], default: [], select: false },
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
    },
  },
  { timestamps: true }
);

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
