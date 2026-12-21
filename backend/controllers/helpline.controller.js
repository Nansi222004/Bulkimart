import { asyncHandler } from "../middlewares/error.middleware.js";
import { ok, httpError } from "../utils/response.js";
import {
  getActiveHelplineSetting,
  getHelplineSettingForAdmin,
  saveHelplineSettingFromAdmin,
} from "../services/helpline.service.js";
import { diffAuditFields, recordDomainAudit } from "../services/auditDiff.service.js";

/**
 * @desc    Get active platform helpline & emergency settings (Public for Rider/Seller/Customer apps)
 * @route   GET /api/helpline
 * @access  Public
 */
export const getPublicHelpline = asyncHandler(async (req, res) => {
  const data = await getActiveHelplineSetting();
  return ok(res, data);
});

/**
 * @desc    Get helpline settings and version history (For Admin panel)
 * @route   GET /api/admin/helpline-setting
 * @access  Private/Admin
 */
export const getAdminHelpline = asyncHandler(async (req, res) => {
  const data = await getHelplineSettingForAdmin();
  return ok(res, data);
});

/**
 * @desc    Update platform helpline & SOS settings (Admin)
 * @route   POST /api/admin/helpline-setting
 * @access  Private/Admin
 */
export const updateAdminHelpline = asyncHandler(async (req, res) => {
  const {
    sosEmergencyNumber,
    bulkimartHelplineNumber,
    sellerHelplineNumber,
    riderHelplineNumber,
    description,
  } = req.body || {};

  try {
    const beforeHelpline = await getHelplineSettingForAdmin().catch(() => null);
    const updated = await saveHelplineSettingFromAdmin({
      sosEmergencyNumber,
      bulkimartHelplineNumber,
      sellerHelplineNumber,
      riderHelplineNumber,
      description,
      adminUserId: req.admin?._id || req.user?._id,
    });
    const diff = diffAuditFields(beforeHelpline, updated, ['sosEmergencyNumber', 'bulkimartHelplineNumber', 'sellerHelplineNumber', 'riderHelplineNumber']);
    await recordDomainAudit({
      req, module: 'settings', action: 'settings.helpline_updated', recordType: 'helpline_setting',
      recordId: updated?._id || 'current', recordName: 'Helpline & SOS Settings',
      before: diff.before, after: diff.after, detail: 'Updated platform helpline & SOS settings',
    });
    return ok(res, updated, "Helpline settings updated successfully");
  } catch (err) {
    throw httpError(400, err.message || "Failed to update helpline settings");
  }
});
