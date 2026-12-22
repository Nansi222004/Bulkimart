// Moves parcel vehicles and rider vehicle types out of the parcel policy into their own records
// (dynamic vehicle management, services/vehicleCatalog.service.js).
//
//   node scripts/migrateVehicleCatalog.mjs            dry run: shows what would be created, changes nothing
//   node scripts/migrateVehicleCatalog.mjs --apply    does it (one transaction; the policy version does not change)
//   node scripts/migrateVehicleCatalog.mjs --rollback vehicles are edited inside the parcel settings again
//
// The same switch is available to a Super Admin in Admin → Parcel delivery → Vehicles. Safe to run twice.
import '../config/environment.js';
import mongoose from 'mongoose';
import { switchToVehicleRecords, switchBackToPolicy } from '../services/vehicleCatalog.service.js';

const apply = process.argv.includes('--apply');
const rollback = process.argv.includes('--rollback');
try {
  if (!process.env.MONGO_URI) throw new Error('Missing database configuration');
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false });
  if (rollback) {
    const out = await switchBackToPolicy({ actor: null });
    console.log(out.alreadyPolicy ? 'Vehicles were already edited inside the parcel settings. Nothing changed.' : `Rolled back: vehicles are edited inside the parcel settings again (parcel settings version ${out.policyVersion}).`);
  } else {
    const out = await switchToVehicleRecords({ actor: null, apply });
    if (out.alreadySwitched) console.log(`Already switched on (parcel settings version ${out.policyVersion}). Nothing changed.`);
    else {
      console.log(`${apply ? 'Switched on' : 'Dry run'} — parcel settings version ${out.policyVersion}, rebuilt settings identical: ${out.identical}`);
      console.log(`Vehicles (${out.vehicles.length}):`); for (const v of out.vehicles) console.log(`  ${v.code.padEnd(20)} ${v.name} [${v.status}]`);
      console.log(`Rider vehicle types (${out.riderTypes.length}):`); for (const t of out.riderTypes) console.log(`  ${t.key.padEnd(20)} ${t.name}${t.builtIn ? ' (built-in)' : ''}`);
      if (out.existingRecords) console.log(`Note: records already exist (${out.existingRecords.vehicles} vehicles, ${out.existingRecords.riderTypes} rider types).`);
      if (!apply) console.log('Nothing was changed. Run again with --apply to switch on.');
    }
  }
} catch (error) {
  console.error(`Vehicle records switch failed: ${error.message}`);
  process.exitCode = 1;
} finally { await mongoose.disconnect(); }
