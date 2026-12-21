import 'dotenv/config';
import { MongoClient } from 'mongodb';

/**
 * Safe, dry-run-by-default migration to replace legacy global unique indexes on
 * Category.slug, Coupon.code, Service.slug, and User.phone with partial unique
 * indexes scoped to `{ isDeleted: false }`.
 *
 * Usage:
 *   node backend/seed/migrateSoftDeletePartialIndexes.js           # dry run
 *   node backend/seed/migrateSoftDeletePartialIndexes.js --apply   # apply changes
 */

const TARGETS = [
  { collection: 'categories', field: 'slug', legacyIndex: 'slug_1', nextIndex: 'slug_1_active_unique' },
  { collection: 'coupons', field: 'code', legacyIndex: 'code_1', nextIndex: 'code_1_active_unique' },
  { collection: 'services', field: 'slug', legacyIndex: 'slug_1', nextIndex: 'slug_1_active_unique' },
  { collection: 'users', field: 'phone', legacyIndex: 'phone_1', nextIndex: 'phone_1_active_unique' },
];

const uri = process.env.MONGO_URI;
if (!uri) throw new Error('MONGO_URI is required; no database connection was attempted.');

const apply = process.argv.includes('--apply');
const client = new MongoClient(uri);

try {
  await client.connect();
  const db = client.db();
  console.log(`Connected. Mode: ${apply ? 'APPLY' : 'DRY RUN'}`);

  for (const t of TARGETS) {
    const col = db.collection(t.collection);
    const indexes = await col.listIndexes().toArray();
    const hasLegacy = indexes.some((i) => i.name === t.legacyIndex);
    const hasNext = indexes.some((i) => i.name === t.nextIndex);
    const missingIsDeleted = await col.countDocuments({ isDeleted: { $exists: false } });

    const dups = await col.aggregate([
      { $match: { isDeleted: { $ne: true }, [t.field]: { $type: 'string', $gt: '' } } },
      { $group: { _id: `$${t.field}`, n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
      { $limit: 5 },
    ]).toArray();

    console.log(
      `[${t.collection}.${t.field}] legacy=${hasLegacy ? 'present' : 'absent'}, `
      + `partial=${hasNext ? 'present' : 'absent'}, missingIsDeleted=${missingIsDeleted}, activeDuplicates=${dups.length}`,
    );

    if (dups.length > 0) {
      throw new Error(`Migration stopped on ${t.collection}.${t.field}: duplicate active values exist.`);
    }

    if (apply) {
      if (missingIsDeleted > 0) {
        await col.updateMany({ isDeleted: { $exists: false } }, { $set: { isDeleted: false } });
      }
      if (!hasNext) {
        await col.createIndex(
          { [t.field]: 1 },
          { unique: true, name: t.nextIndex, partialFilterExpression: { isDeleted: false } },
        );
      }
      if (hasLegacy) {
        await col.dropIndex(t.legacyIndex);
      }
      console.log(`[${t.collection}.${t.field}] migrated to ${t.nextIndex}.`);
    }
  }
} finally {
  await client.close();
}
