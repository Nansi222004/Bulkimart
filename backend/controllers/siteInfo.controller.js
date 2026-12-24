import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok } from '../utils/response.js';
import { diffAuditFields, recordDomainAudit } from '../services/auditDiff.service.js';
import { getPublicSiteInfo, getSiteInfoForAdmin, saveSiteInfo, SITE_INFO_FIELDS } from '../services/siteInfo.service.js';

// GET /api/site-info — public: website footer, Contact page, app links.
export const publicSiteInfo = asyncHandler(async (_req, res) => ok(res, await getPublicSiteInfo()));

// GET /api/admin/site-info
export const adminSiteInfo = asyncHandler(async (_req, res) => ok(res, await getSiteInfoForAdmin()));

// PUT /api/admin/site-info
export const updateSiteInfo = asyncHandler(async (req, res) => {
  const before = await getSiteInfoForAdmin();
  const after = await saveSiteInfo(req.body, req.user._id);
  const diff = diffAuditFields(before, after, SITE_INFO_FIELDS);
  await recordDomainAudit({
    req, module: 'content', action: 'content.site_info_updated', recordType: 'site_info', recordId: 'site',
    recordName: 'Website details', before: diff.before, after: diff.after, detail: 'Updated website footer and contact details',
  });
  return ok(res, after, 'Website details saved');
});
