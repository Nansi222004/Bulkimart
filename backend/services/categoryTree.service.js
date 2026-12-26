import Category from '../models/Category.js';
import CategoryAttribute from '../models/CategoryAttribute.js';
import { CHANNEL } from '../constants/enums.js';
import { httpError } from '../utils/response.js';

/** Header → Main → Sub → Product type. A branch may stop at any level; products are filed on its last one. */
export const MAX_CATEGORY_LEVELS = 4;

const live = { isDeleted: { $ne: true } };
const uniq = (ids) => [...new Set(ids.filter(Boolean).map(String))];

/** Each category id → [itself, its parent, … its header], nearest first. */
export async function categoryAncestors(categoryIds, session = null) {
  const parentOf = new Map();
  let pending = uniq(categoryIds);
  while (pending.length) {
    const rows = await Category.find({ _id: { $in: pending } }).select('parent').session(session).lean();
    for (const id of pending) parentOf.set(id, null);
    for (const row of rows) parentOf.set(String(row._id), row.parent ? String(row.parent) : null);
    pending = uniq(rows.map((row) => row.parent)).filter((id) => !parentOf.has(id));
  }
  return new Map(uniq(categoryIds).map((id) => {
    const chain = [];
    for (let at = id; at && !chain.includes(at); at = parentOf.get(at)) chain.push(at);
    return [id, chain];
  }));
}

/** These categories and everything below them. */
export async function categoryDescendants(categoryIds) {
  const all = new Set(uniq(categoryIds));
  let level = [...all];
  while (level.length) {
    const rows = await Category.find({ parent: { $in: level } }).select('_id').lean();
    level = rows.map((row) => String(row._id)).filter((id) => !all.has(id));
    level.forEach((id) => all.add(id));
  }
  return [...all];
}

/** How many levels a category and its (not deleted) children take up: 1 for a category without children. */
async function branchHeight(categoryId) {
  let height = 0;
  const seen = new Set();
  for (let level = [String(categoryId)]; level.length; height += 1) {
    level.forEach((id) => seen.add(id));
    const rows = await Category.find({ parent: { $in: level }, ...live }).select('_id').lean();
    level = rows.map((row) => String(row._id)).filter((id) => !seen.has(id));
  }
  return height;
}

/** Refuses a parent that would make the tree deeper than allowed, or put a category inside itself. */
export async function assertCategoryPlacement(parentId, categoryId = null) {
  const chain = (await categoryAncestors([parentId])).get(String(parentId));
  if (categoryId && chain.includes(String(categoryId))) throw httpError(400, 'A category cannot be placed inside itself or one of its own subcategories');
  const height = categoryId ? await branchHeight(categoryId) : 1;
  if (chain.length + height > MAX_CATEGORY_LEVELS) {
    throw httpError(400, `Categories can be at most ${MAX_CATEGORY_LEVELS} levels deep. Choose a parent higher up.`);
  }
}

export const slugify = (str) => String(str).toLowerCase().trim().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * Build a unique slug from the FULL PATH, not just the leaf name.
 * "Rice" can legitimately exist under both Cooking Essentials and Fresh, but
 * Category.slug is a unique index — deriving from the name alone made the second
 * one fail with a raw E11000 error. A numeric suffix breaks any remaining tie.
 */
export const buildUniqueSlug = async (name, parentId, ignoreId = null, channel = null) => {
  let base = slugify(name);

  if (parentId) {
    // Children inherit the parent's slug, which already carries the channel.
    const parent = await Category.findById(parentId, 'slug');
    if (parent?.slug) base = `${parent.slug}--${base}`;
  } else if (channel) {
    // Level 1 must carry the channel, otherwise a Quick category reusing a
    // Shop All name would collide with it — the same name legitimately exists
    // in both sections (e.g. "Personal Care").
    base = `${channel}--${base}`;
  }

  let slug = base;
  let n = 2;
  // eslint-disable-next-line no-await-in-loop
  while (await Category.exists({ slug, isDeleted: { $ne: true }, ...(ignoreId ? { _id: { $ne: ignoreId } } : {}) })) {
    slug = `${base}-${n}`;
    n += 1;
  }
  return slug;
};

export const COPIED = ['name', 'image', 'icon', 'description', 'sortOrder', 'isActive', 'isPopular', 'showOnHome', 'showInNav',
  'backgroundColor', 'textColor', 'activeTabColor', 'requireProductApproval', 'defaultGstRate'];
export const FIELD_COPIED = ['attribute', 'required', 'isVariant', 'isFilter', 'showOnDetail', 'group', 'sortOrder', 'allowedOptions', 'defaultValue', 'isActive'];
export const pickSet = (row, keys) => Object.fromEntries(keys.filter((k) => row[k] !== undefined && row[k] !== null).map((k) => [k, row[k]]));
const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/**
 * Put a category in the other storefront too (Shop All ↔ Quick). Each storefront has its own categories, so this
 * makes a copy there: its parents are found by name, or copied when missing, with their settings (picture, GST
 * default, approval) and Category Fields (Size, Colour …). One that is already there is reused and left as it is.
 * The copies are independent afterwards. `withChildren` also copies everything below the category.
 */
export async function copyCategoryToOtherChannel(categoryId, { withChildren = false } = {}) {
  const source = await Category.findOne({ _id: categoryId, ...live }).lean();
  if (!source) throw httpError(404, 'Category not found');
  const channel = source.type === CHANNEL.GROCERY ? CHANNEL.ECOM : CHANNEL.GROCERY;
  const chainIds = (await categoryAncestors([source._id])).get(String(source._id)).reverse();
  const rows = await Category.find({ _id: { $in: chainIds } }).lean();
  const chain = chainIds.map((id) => rows.find((row) => String(row._id) === id)).filter(Boolean);
  if (chain.some((row) => row.isSystem)) throw httpError(400, 'Storefront tabs such as Smart Buy and Hot Deals cannot be copied');

  const created = [];
  let reused = 0;
  const copyOne = async (row, parentId) => {
    const siblings = await Category.find({ type: channel, parent: parentId, isSystem: { $ne: true }, ...live }).select('name').lean();
    const existing = siblings.find((s) => sameName(s.name, row.name));
    if (existing) { reused += 1; return existing._id; }
    const copy = await Category.create({ ...pickSet(row, COPIED), type: channel, parent: parentId, slug: await buildUniqueSlug(row.name, parentId, null, channel) });
    const fields = await CategoryAttribute.find({ category: row._id }).lean();
    if (fields.length) await CategoryAttribute.insertMany(fields.map((f) => ({ ...pickSet(f, FIELD_COPIED), category: copy._id })));
    created.push(copy);
    return copy._id;
  };

  let parentId = null;
  for (const row of chain) parentId = await copyOne(row, parentId);
  const copyChildren = async (fromId, toId) => {
    for (const child of await Category.find({ parent: fromId, ...live }).sort({ sortOrder: 1, name: 1 }).lean()) {
      await copyChildren(child._id, await copyOne(child, toId));
    }
  };
  if (withChildren) await copyChildren(source._id, parentId);
  return { channel, categoryId: parentId, created, reused };
}
