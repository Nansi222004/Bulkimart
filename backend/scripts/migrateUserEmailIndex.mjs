import 'dotenv/config';
import { pathToFileURL } from 'url';
import mongoose from 'mongoose';

export const INDEX_NAME = 'email_1_active_unique';
export const INDEX_SPEC = { email: 1 };
export const INDEX_OPTIONS = {
  unique: true,
  name: INDEX_NAME,
  partialFilterExpression: {
    email: { $type: 'string', $gt: '' },
    isDeleted: false,
  },
  background: true,
};

const stableJson = (v) => JSON.stringify(v, Object.keys(v || {}).sort());

const hasMatchingSpec = (existing) => {
  if (!existing) return false;
  return (
    Boolean(existing.unique) === true &&
    stableJson(existing.key) === stableJson(INDEX_SPEC) &&
    stableJson(existing.partialFilterExpression) === stableJson(INDEX_OPTIONS.partialFilterExpression) &&
    !existing.collation
  );
};

/**
 * Finds active users (isDeleted !== true) where `isDeleted` is missing or null.
 * A partial index on `isDeleted: false` would not cover those documents.
 */
export async function findMissingOrNullIsDeleted(collection) {
  return collection.find(
    { isDeleted: { $ne: true }, $or: [{ isDeleted: { $exists: false } }, { isDeleted: null }] },
    { projection: { _id: 1, isDeleted: 1, email: 1 } },
  ).limit(50).toArray();
}

export async function countMissingOrNullIsDeleted(collection) {
  return collection.countDocuments({
    isDeleted: { $ne: true },
    $or: [{ isDeleted: { $exists: false } }, { isDeleted: null }],
  });
}

/**
 * Finds active users whose `email` has leading/trailing whitespace or uppercase characters.
 */
export async function findNonNormalizedActiveEmails(collection) {
  return collection.aggregate([
    { $match: { isDeleted: { $ne: true }, email: { $type: 'string', $gt: '' } } },
    {
      $project: {
        email: 1,
        normalized: { $toLower: { $trim: { input: '$email' } } },
      },
    },
    { $match: { $expr: { $ne: ['$email', '$normalized'] } } },
    { $project: { _id: 1 } },
  ]).toArray();
}

/**
 * Finds duplicate active emails (case-insensitive, trimmed) without modifying any records.
 */
export async function findDuplicateActiveEmails(collection) {
  return collection.aggregate([
    {
      $match: {
        isDeleted: { $ne: true },
        email: { $type: 'string', $gt: '' },
      },
    },
    {
      $project: {
        normalizedEmail: { $toLower: { $trim: { input: '$email' } } },
        phone: 1,
        roles: 1,
        createdAt: 1,
      },
    },
    { $match: { normalizedEmail: { $gt: '' } } },
    {
      $group: {
        _id: '$normalizedEmail',
        count: { $sum: 1 },
        accounts: {
          $push: {
            _id: '$_id',
            phoneLast4: {
              $cond: [
                { $and: [{ $eq: [{ $type: '$phone' }, 'string'] }, { $gte: [{ $strLenCP: '$phone' }, 4] }] },
                { $substrCP: ['$phone', { $subtract: [{ $strLenCP: '$phone' }, 4] }, 4] },
                null,
              ],
            },
            roles: '$roles',
            createdAt: '$createdAt',
          },
        },
      },
    },
    { $match: { count: { $gt: 1 } } },
    { $sort: { _id: 1 } },
  ]).toArray();
}

/**
 * Runs the User.email partial unique index migration in dry-run (default) or apply mode.
 * Never merges, deletes, overwrites, or normalizes any user documents.
 */
export async function runUserEmailIndexMigration(db, { apply = false } = {}) {
  const collection = db.collection('users');
  const existingIndexes = await collection.indexes();
  const existingTarget = existingIndexes.find((idx) => idx.name === INDEX_NAME);
  const hasTargetIndex = Boolean(existingTarget);
  const indexConflict = Boolean(existingTarget && !hasMatchingSpec(existingTarget));
  const legacyEmailIndexes = existingIndexes
    .filter((idx) => idx.name !== INDEX_NAME && idx.key && idx.key.email === 1)
    .map((idx) => ({ name: idx.name, unique: Boolean(idx.unique), partialFilterExpression: idx.partialFilterExpression || null }));

  const [duplicates, nonNormalized, missingOrNullIsDeletedCount] = await Promise.all([
    findDuplicateActiveEmails(collection),
    findNonNormalizedActiveEmails(collection),
    countMissingOrNullIsDeleted(collection),
  ]);

  const blockers = [];
  if (indexConflict) blockers.push(`Existing index "${INDEX_NAME}" has a conflicting specification.`);
  if (duplicates.length > 0) blockers.push(`${duplicates.length} duplicate active email group(s) found.`);
  if (nonNormalized.length > 0) blockers.push(`${nonNormalized.length} active account(s) have non-normalized (mixed-case or untrimmed) emails.`);
  if (missingOrNullIsDeletedCount > 0) blockers.push(`${missingOrNullIsDeletedCount} active account(s) have missing or null isDeleted.`);

  const report = {
    mode: apply ? 'apply' : 'dry-run',
    hasTargetIndex,
    indexConflict,
    legacyEmailIndexes,
    duplicateCount: duplicates.length,
    duplicates,
    nonNormalizedEmailCount: nonNormalized.length,
    missingOrNullIsDeletedCount,
    safeToApply: blockers.length === 0,
    blockers,
    created: false,
  };

  if (!apply) return report;

  if (blockers.length > 0) {
    return { ...report, blocked: true };
  }

  if (hasTargetIndex) {
    return report;
  }

  await collection.createIndex(INDEX_SPEC, INDEX_OPTIONS);
  return {
    ...report,
    hasTargetIndex: true,
    created: true,
  };
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  const apply = process.argv.includes('--apply');
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGO_URI is required.');
    process.exit(1);
  }

  try {
    await mongoose.connect(uri);
    const result = await runUserEmailIndexMigration(mongoose.connection.db, { apply });
    console.log(JSON.stringify(result, null, 2));
    await mongoose.disconnect();
    if (result.blocked) process.exit(2);
  } catch (err) {
    console.error('Migration failed:', err.message);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  }
}
