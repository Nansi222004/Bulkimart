import mongoose from 'mongoose';

/**
 * RBAC Phase 4 — Basic Admin Account Security & Session Settings (singleton '_id: current').
 * Covers only essential settings: idle timeout, max session lifetime, and login alert thresholds.
 * Explicitly excludes enterprise features (TOTP, 2FA, IP allowlists, CIDR, device fingerprinting).
 */
const { Schema, model } = mongoose;

const adminSecurityConfigSchema = new Schema({
  _id: { type: String, default: 'current' },
  idleTimeoutMinutes: { type: Number, default: 480, min: 0, max: 43200 }, // 0 = off, default 8h
  maxLifetimeHours: { type: Number, default: 720, min: 1, max: 8760 },   // default 30d
  loginAlertsEnabled: { type: Boolean, default: true },
  failedLoginThreshold: { type: Number, default: 3, min: 2, max: 20 },
  alertCooldownMinutes: { type: Number, default: 15, min: 1, max: 1440 },
  alertOnNewDevice: { type: Boolean, default: true },
  alertOnPasswordReset: { type: Boolean, default: true },
  alertOnPasswordChange: { type: Boolean, default: true },
  alertOnAccountDisable: { type: Boolean, default: true },
  revision: { type: Number, default: 1 },
  note: { type: String, maxlength: 500, default: '' },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
}, { timestamps: true });

export default model('AdminSecurityConfig', adminSecurityConfigSchema);
