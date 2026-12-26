import { asyncHandler } from '../middlewares/error.middleware.js';
import { httpError, ok } from '../utils/response.js';
import { parseSpreadsheet } from '../utils/excelParser.js';
import { readImageZip } from '../utils/imageZip.js';
import { uploadToCloudinary } from '../services/cloudinary.service.js';
import { mediaContext } from '../services/media.service.js';
import { recordDomainAudit } from '../services/auditDiff.service.js';
import { CATEGORY_IMAGE, categoryTemplate, planCategoryUpload, planSummary, saveCategoryPlan } from '../services/categoryBulk.service.js';

// @desc    Excel sheet for the category bulk upload
// @route   GET /api/categories/bulk/template
// @access  Private/Admin (manage_catalog)
export const downloadCategoryTemplate = asyncHandler(async (req, res) => {
  const file = await categoryTemplate();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="Bulkimart_Category_Template.xlsx"');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(file);
});

// @desc    Check a category sheet, or with `save=true` add its categories
// @route   POST /api/categories/bulk?type=ecommerce|grocery
// @access  Private/Admin (manage_catalog)
export const uploadCategorySheet = asyncHandler(async (req, res) => {
  const sheet = req.files?.excelFile?.[0], zip = req.files?.zipFile?.[0];
  if (!sheet) throw httpError(400, 'Choose the filled .xlsx or .csv category sheet.');
  const images = await readImageZip(zip, CATEGORY_IMAGE);
  let rows;
  try { rows = await parseSpreadsheet(sheet.buffer, sheet.originalname); }
  catch (error) { throw httpError(400, error.message.replace(/product sheet/g, 'category sheet')); }

  const plan = await planCategoryUpload(rows, { channel: String(req.query.type || ''), images });
  const summary = planSummary(plan);
  if (req.body?.save !== 'true') return ok(res, { ...summary, saved: false });
  if (plan.errors.length) throw httpError(400, `Nothing was added. ${plan.errors.length} ${plan.errors.length === 1 ? 'row needs' : 'rows need'} fixing.`);

  const made = await saveCategoryPlan(plan, async (name) => {
    const url = await uploadToCloudinary(images.get(name.toLowerCase()), 'categories', { ...mediaContext(req), originalName: name });
    if (!url) throw httpError(502, `Picture "${name}" could not be saved. Nothing was added.`);
    return url;
  });
  if (made.length) {
    await recordDomainAudit({
      req, module: 'catalog', action: 'catalog.category_bulk_created', recordType: 'category', recordName: sheet.originalname,
      after: { count: made.length, categories: summary.create.slice(0, 100).map((row) => `${row.section}: ${row.path}`) },
      detail: `Added ${made.length} categories from ${sheet.originalname}`,
    });
  }
  return ok(res, { ...summary, saved: true }, made.length ? `${made.length} ${made.length === 1 ? 'category' : 'categories'} added` : 'All these categories already exist');
});
