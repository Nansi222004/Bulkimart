import ExcelJS from 'exceljs';
import mongoose from 'mongoose';
import Category from '../models/Category.js';
import CategoryAttribute from '../models/CategoryAttribute.js';
import Product from '../models/Product.js';
import { CHANNEL } from '../constants/enums.js';
import { httpError } from '../utils/response.js';
import { COPIED, FIELD_COPIED, MAX_CATEGORY_LEVELS, pickSet, slugify } from './categoryTree.service.js';

/**
 * Bulk upload of categories (owner request 2026-12-26). One sheet row is one path: Header › Main › Sub › Product Type.
 * Missing levels are made, ones that already exist (same name, same place) are reused and never changed, so the same
 * sheet can be uploaded again. Nothing is saved while any row has a problem, and everything is saved together.
 */
const LEVELS = ['Header Category', 'Main Category', 'Sub Category', 'Product Type'];
const COLUMNS = ['Section', ...LEVELS, 'Image File Name', 'Description'];
const SECTIONS = { [CHANNEL.ECOM]: 'Shop All', [CHANNEL.GROCERY]: 'Quick' };
const MAX_ROWS = 1000;
const MAX_NAME = 80;
const MAX_IMAGE = 5 * 1024 * 1024;
export const CATEGORY_IMAGE = /\.(jpe?g|png|webp)$/i;
// What the "Add Header Category" form starts with.
const HEADER_DEFAULTS = { backgroundColor: '#FF1E1E', textColor: '#111111', activeTabColor: '#111111', showInNav: true };

const live = { isDeleted: { $ne: true }, type: { $in: [CHANNEL.ECOM, CHANNEL.GROCERY] } };
const text = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const key = (names) => names.map((name) => name.toLowerCase()).join('\u0000');
const sectionsOf = (value, fallback) => {
  const name = text(value).toLowerCase();
  if (!name) return [fallback];
  if (['shop all', 'ecommerce'].includes(name)) return [CHANNEL.ECOM];
  if (['quick', 'grocery'].includes(name)) return [CHANNEL.GROCERY];
  return name === 'both' ? [CHANNEL.ECOM, CHANNEL.GROCERY] : null;
};

/** Every existing category by section and path of names. */
const loadTree = async () => {
  const rows = await Category.find(live).sort({ sortOrder: 1, name: 1 }).lean();
  const children = new Map();
  for (const row of rows) { const up = String(row.parent || ''); children.set(up, [...(children.get(up) || []), row]); }
  const byPath = { [CHANNEL.ECOM]: new Map(), [CHANNEL.GROCERY]: new Map() };
  const walk = (up, names) => (children.get(up) || []).forEach((row) => {
    if (!byPath[row.type] || names.length >= MAX_CATEGORY_LEVELS) return;
    const path = [...names, text(row.name)];
    // Two with the same name in one place: the first is used, as in "Add to the other section".
    if (!byPath[row.type].has(key(path))) byPath[row.type].set(key(path), { row, path });
    walk(String(row._id), path);
  });
  walk('', []);
  return { rows, children, byPath };
};

/** Reads the rows and works out what would be made. Saves nothing. */
export async function planCategoryUpload(sheetRows, { channel, images = new Map() }) {
  if (!SECTIONS[channel]) throw httpError(400, 'Choose Shop All or Quick.');
  if (!sheetRows.length) throw httpError(400, 'The sheet has no categories. Fill in the template and upload it again.');
  if (!('Header Category' in sheetRows[0])) throw httpError(400, 'The Header Category column is missing. Download the latest template.');
  if (sheetRows.length > MAX_ROWS) throw httpError(400, `Upload at most ${MAX_ROWS} rows at a time. This sheet has ${sheetRows.length}.`);

  const tree = await loadTree();
  const errors = [], create = [], planned = { [CHANNEL.ECOM]: new Map(), [CHANNEL.GROCERY]: new Map() };
  const existing = new Set();
  for (const [index, sheetRow] of sheetRows.entries()) {
    const row = sheetRow.__rowNumber || index + 2, issues = [];
    const names = LEVELS.map((column) => text(sheetRow[column]));
    const depth = names.findIndex((name) => !name) === -1 ? names.length : names.findIndex((name) => !name);
    const image = text(sheetRow['Image File Name']), description = text(sheetRow.Description);
    const sections = sectionsOf(sheetRow.Section, channel);
    if (!sections) issues.push(`Section must be Shop All, Quick or Both, not "${text(sheetRow.Section)}"`);
    if (!depth) issues.push('Header Category is empty');
    else if (names.slice(depth).some(Boolean)) issues.push(`${LEVELS[depth]} is empty, but a level after it is filled`);
    for (const name of names) if (name.length > MAX_NAME) issues.push(`"${name.slice(0, 30)}…" is longer than ${MAX_NAME} characters`);
    if (image) {
      const file = images.get(image.toLowerCase());
      if (!CATEGORY_IMAGE.test(image)) issues.push(`Image "${image}" must be a JPG, PNG or WEBP file name`);
      else if (!file) issues.push(`Image "${image}" is not in the ZIP`);
      else if (file.length > MAX_IMAGE) issues.push(`Image "${image}" is larger than 5 MB`);
    }
    if (!issues.length && sections.some((section) => tree.byPath[section].get(key(names.slice(0, 1)))?.row.isSystem)) issues.push(`"${names[0]}" is a storefront tab. Categories cannot be added to it here`);
    if (issues.length) { errors.push({ row, reason: issues.join('. ') }); continue; }

    for (const section of sections) {
      for (let level = 1; level <= depth; level += 1) {
        const path = names.slice(0, level), at = key(path);
        const found = tree.byPath[section].get(at);
        if (found) { existing.add(section + at); continue; }
        let node = planned[section].get(at);
        if (!node) {
          node = { section, path, level, row, both: sections.length > 1 };
          planned[section].set(at, node); create.push(node);
        }
        // Picture and description belong to the last name of the row.
        if (level === depth) { node.image ||= image; node.description ||= description; }
      }
    }
  }

  // Categories that sellers list products on today and that would get categories below them.
  const opened = new Map();
  for (const node of create) {
    const parent = node.level > 1 && tree.byPath[node.section].get(key(node.path.slice(0, -1)));
    if (parent && !tree.children.has(String(parent.row._id))) opened.set(String(parent.row._id), parent);
  }
  const warnings = [];
  if (opened.size) {
    const ids = [...opened.keys()].map((id) => new mongoose.Types.ObjectId(id));
    const products = await Product.find({ isDeleted: { $ne: true }, $or: [{ category: { $in: ids } }, { subCategory: { $in: ids } }] }).select('category subCategory').lean();
    for (const [id, { row, path }] of opened) {
      const count = products.filter((p) => String(p.subCategory || p.category) === id).length;
      if (count) warnings.push(`${SECTIONS[row.type]}: "${path.join(' › ')}" has ${count} ${count === 1 ? 'product' : 'products'}. New products will have to use one of the categories below it.`);
    }
  }
  return { tree, errors, create, warnings, existing: existing.size, rows: sheetRows.length };
}

/** Saves a plan without errors, all of it or nothing. `storeImage(fileName)` returns the picture's address. */
export async function saveCategoryPlan({ tree, create }, storeImage) {
  const slugs = new Set(tree.rows.map((row) => row.slug).filter(Boolean));
  const next = new Map(); // parent → last sort number used
  const made = { [CHANNEL.ECOM]: new Map(), [CHANNEL.GROCERY]: new Map() };
  const pictures = new Map();
  for (const name of new Set(create.map((node) => node.image).filter(Boolean))) pictures.set(name, await storeImage(name));

  const other = { [CHANNEL.ECOM]: CHANNEL.GROCERY, [CHANNEL.GROCERY]: CHANNEL.ECOM };
  const copiesOf = new Map();
  const docs = [...create].sort((a, b) => a.level - b.level).map((node) => {
    const at = key(node.path), up = key(node.path.slice(0, -1));
    const parent = node.level > 1 ? made[node.section].get(up) || tree.byPath[node.section].get(up).row : null;
    const parentKey = parent ? String(parent._id) : `root:${node.section}`;
    if (!next.has(parentKey)) {
      const siblings = parent ? tree.children.get(parentKey) || [] : (tree.children.get('') || []).filter((row) => row.type === node.section);
      next.set(parentKey, Math.max(siblings.length, ...siblings.map((row) => row.sortOrder || 0)));
    }
    next.set(parentKey, next.get(parentKey) + 1);
    // Same rule as buildUniqueSlug: the whole path, then a number for a tie.
    const base = `${parent?.slug || node.section}--${slugify(node.path.at(-1))}`;
    let slug = base;
    for (let n = 2; slugs.has(slug); n += 1) slug = `${base}-${n}`;
    slugs.add(slug);
    // "Both": one that exists only in the other section comes over with its picture, settings and Category Fields.
    const twin = node.both ? tree.byPath[other[node.section]].get(at)?.row : null;
    const doc = {
      ...(twin ? pickSet(twin, COPIED) : node.level === 1 ? HEADER_DEFAULTS : {}),
      _id: new mongoose.Types.ObjectId(), name: node.path.at(-1), type: node.section, parent: parent?._id || null, slug, sortOrder: next.get(parentKey),
      ...(node.image ? { image: pictures.get(node.image) } : {}), ...(node.description ? { description: node.description } : {}),
    };
    if (twin) copiesOf.set(String(twin._id), doc._id);
    made[node.section].set(at, doc);
    return doc;
  });
  if (!docs.length) return [];

  const fields = copiesOf.size ? await CategoryAttribute.find({ category: { $in: [...copiesOf.keys()] } }).lean() : [];
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await Category.insertMany(docs, { session });
      if (fields.length) await CategoryAttribute.insertMany(fields.map((f) => ({ ...pickSet(f, FIELD_COPIED), category: copiesOf.get(String(f.category)) })), { session });
    });
  } catch (error) {
    if (error?.code === 11000) throw httpError(409, 'The categories changed while you were uploading. Nothing was saved. Check the file again.');
    throw error;
  } finally { await session.endSession(); }
  return docs;
}

/** The empty sheet, how to fill it, and the categories that exist today (to copy the exact names from). */
export async function categoryTemplate() {
  const book = new ExcelJS.Workbook();
  const table = (name, headers, widths, rows) => {
    const sheet = book.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = headers.map((header, i) => ({ header, width: widths[i] }));
    sheet.getRow(1).eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F3D73' } };
      cell.alignment = { vertical: 'middle' };
    });
    rows.forEach((row) => sheet.addRow(row));
    return sheet;
  };
  const widths = [14, 24, 24, 24, 24, 26, 40];
  const sheet = table('Categories', COLUMNS, widths, []);
  for (let row = 2; row <= MAX_ROWS + 1; row += 1) {
    sheet.getCell(row, 1).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Shop All,Quick,Both"'], showErrorMessage: true, errorTitle: 'Section', error: 'Choose Shop All, Quick or Both.' };
  }
  const help = table('How to fill', COLUMNS, widths, [
    ['Shop All', 'Fashion', 'Men', 'Top Wear', 'Shirt', 'shirt.jpg', 'Formal and casual shirts'],
    ['Shop All', 'Fashion', 'Men', 'Top Wear', 'T-Shirt', '', ''],
    ['Both', 'Home', 'Kitchen', '', '', 'kitchen.png', ''],
  ]);
  help.addRow([]);
  for (const line of [
    'These are examples. Write your own categories in the first sheet, "Categories".',
    'One row is one path. Leave the last columns empty when you need fewer levels.',
    'Header, Main and Sub categories that do not exist yet are made for you. Ones that exist are used as they are.',
    'Section: Shop All, Quick or Both. Empty means the section you have open in admin.',
    'Image File Name: the name of a picture inside the ZIP you upload with this sheet. It is for the last category in the row.',
    `At most ${MAX_ROWS} rows in one upload.`,
  ]) help.addRow([line]);
  const { byPath } = await loadTree();
  table('Existing categories', ['Section', ...LEVELS], widths, Object.entries(byPath).flatMap(([section, paths]) =>
    [...paths.values()].filter(({ row, path }) => !row.isSystem && path.length).map(({ path }) => [SECTIONS[section], ...path])));
  return Buffer.from(await book.xlsx.writeBuffer());
}

export const planSummary = ({ errors, create, warnings, existing, rows }) => ({
  rows, existing, warnings, errors,
  create: create.map(({ section, path, level, image }) => ({ section: SECTIONS[section], path: path.join(' › '), level, image: image || '' })),
});
