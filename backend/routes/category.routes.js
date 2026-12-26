import express from 'express';
import {
  getCategories,
  getCategoryTree,
  getCategoryTreeAdmin,
  getGroceryCategories,
  getSelectableCategories,
  getCategoryStats,
  getCategoryById,
  createCategory,
  copyCategory,
  updateCategory,
  deleteCategory
} from '../controllers/category.controller.js';
import { protect, requireAdmin } from '../middlewares/auth.middleware.js';
import { uploadBulkFiles, uploadFields } from '../middlewares/upload.middleware.js';
import { downloadCategoryTemplate, uploadCategorySheet } from '../controllers/categoryBulk.controller.js';
import { requireCatalogPermission } from '../middlewares/catalogPermission.middleware.js';

const router = express.Router();

// Public routes
router.get('/', getCategories);
router.get('/tree', getCategoryTree);
// admin Categories screens: also inactive categories
router.get('/admin/tree', protect, requireAdmin, getCategoryTreeAdmin);
router.get('/grocery', getGroceryCategories);
// leaves only, with full paths — used by the vendor product form
router.get('/selectable', getSelectableCategories);
// per-section counts for the Shop All / Quick badges
router.get('/stats', getCategoryStats);
router.get('/:id', getCategoryById);

// many categories at once from an Excel sheet (checked first, saved with save=true)
router.get('/bulk/template', protect, requireAdmin, requireCatalogPermission, downloadCategoryTemplate);
router.post('/bulk', protect, requireAdmin, requireCatalogPermission, uploadBulkFiles, uploadCategorySheet);

// Admin-only category modifications
router.post('/', protect, requireAdmin, requireCatalogPermission, uploadFields([
  { name: 'image', maxCount: 1 },
  { name: 'icon', maxCount: 1 }
]), createCategory);

// the same category (and everything below it) in the other section
router.post('/:id/copy', protect, requireAdmin, requireCatalogPermission, copyCategory);

router.put('/:id', protect, requireAdmin, requireCatalogPermission, uploadFields([
  { name: 'image', maxCount: 1 },
  { name: 'icon', maxCount: 1 }
]), updateCategory);

router.delete('/:id', protect, requireAdmin, requireCatalogPermission, deleteCategory);

export default router;
