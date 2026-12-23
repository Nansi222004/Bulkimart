// Creates the indexes the parcel models declare. Those models set autoIndex:false (indexes are never built
// automatically), and until now no script created them, so live parceldeliveries had only _id_ (found 2026-12-23).
//
//   node scripts/prepareParcelIndexes.mjs            dry run: lists present / missing indexes, changes nothing
//   node scripts/prepareParcelIndexes.mjs --apply    creates the missing ones
//
// Additive only: it never drops or rewrites an index and never changes a record. Unique indexes are checked for
// duplicate keys first; if any exist it stops without creating anything. Safe to run again (idempotent).
import '../config/environment.js';
import mongoose from 'mongoose';
import ParcelDelivery from '../models/ParcelDelivery.js';
import ParcelQuote from '../models/ParcelQuote.js';

const apply = process.argv.includes('--apply');
if (!process.env.MONGO_URI) { console.error('MONGO_URI is not configured.'); process.exit(1); }
const sameKey = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const deadline = setTimeout(() => { console.error('Timed out. Nothing further was attempted.'); process.exit(1); }, 120000);

try {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 15000 });
  const plan = [];
  for (const Model of [ParcelDelivery, ParcelQuote]) {
    const coll = Model.collection;
    const existing = await coll.indexes().catch((e) => (e.codeName === 'NamespaceNotFound' ? [] : Promise.reject(e)));
    for (const [key, options] of Model.schema.indexes()) {
      const found = existing.find((ix) => sameKey(ix.key, key));
      plan.push({ coll, name: coll.collectionName, key, options, found });
    }
    const declared = Model.schema.indexes().map(([key]) => key);
    for (const ix of existing) {
      if (ix.name !== '_id_' && !declared.some((key) => sameKey(key, ix.key))) console.log(`note: ${coll.collectionName} has an index the model no longer declares: ${ix.name} (left as is)`);
    }
  }

  // Unique indexes: refuse if existing records already break uniqueness.
  for (const p of plan.filter((x) => !x.found && x.options?.unique)) {
    const field = Object.keys(p.key)[0];
    const dup = await p.coll.aggregate([{ $match: { [field]: { $exists: true } } }, { $group: { _id: `$${field}`, n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }, { $limit: 1 }]).next();
    if (dup) throw new Error(`Duplicate ${p.name}.${field} values exist, so its unique index cannot be created. Nothing was changed.`);
  }

  for (const p of plan) {
    const label = `${p.name} ${JSON.stringify(p.key)}${p.options?.unique ? ' unique' : ''}`;
    if (p.found) { console.log(`present   ${label}  (${p.found.name})`); continue; }
    if (!apply) { console.log(`MISSING   ${label}  -> would create`); continue; }
    const t = Date.now();
    const name = await p.coll.createIndex(p.key, { ...p.options, background: true });
    console.log(`created   ${label}  (${name}, ${Date.now() - t} ms)`);
  }
  if (!apply && plan.some((p) => !p.found)) console.log('\nDry run only. Re-run with --apply to create the missing indexes.');
} catch (error) {
  console.error(error.message?.startsWith('Duplicate') ? error.message : `Index preparation stopped: ${error.message}. No records were changed.`);
  process.exitCode = 1;
} finally { clearTimeout(deadline); await mongoose.disconnect(); }
