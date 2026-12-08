/**
 * Repair FBB pickups that stay "In transit" although their stock was already counted and posted.
 *
 * Before 2026-12-08, a receipt started from FBB Products → "Count delivery" was not linked to the seller's pickup,
 * so posting it put the stock on sale but never marked the pickup received. This finds each in-transit pickup with
 * no receipt, and a posted receipt of the same seller and warehouse, made after the pickup was collected, that is
 * not linked to any pickup and counts at least one of the pickup's products. It links the two and marks the pickup
 * received at the receipt's posting time. Stock and charges are not touched (the receipt already did that).
 *
 *   node scripts/repairCountedPickups.mjs           # dry run: lists what would change
 *   node scripts/repairCountedPickups.mjs --apply   # writes
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import FbbShipment from '../models/FbbShipment.js';
import WarehouseReceipt from '../models/WarehouseReceipt.js';

const apply = process.argv.includes('--apply');
await mongoose.connect(process.env.MONGO_URI);

const stuck = await FbbShipment.find({ status: 'in_transit', $or: [{ receiptId: { $exists: false } }, { receiptId: null }] })
  .select('shipmentNo sellerId warehouseId lines pickedUpAt createdAt').sort({ pickedUpAt: 1, createdAt: 1 }).lean();
const linkedReceiptIds = new Set((await FbbShipment.find({ receiptId: { $ne: null } }).select('receiptId').lean()).map((s) => String(s.receiptId)));

let fixed = 0;
for (const s of stuck) {
  const productIds = s.lines.map((l) => l.productId);
  const receipts = await WarehouseReceipt.find({
    sellerId: s.sellerId, warehouseId: s.warehouseId, status: 'posted', 'lines.productId': { $in: productIds },
    createdAt: { $gte: s.pickedUpAt || s.createdAt },
  }).select('receiptNo postedAt postedBy createdAt').sort({ createdAt: 1 }).lean();
  const receipt = receipts.find((r) => !linkedReceiptIds.has(String(r._id)));
  if (!receipt) { console.log(`- ${s.shipmentNo}: no unlinked posted receipt found, left as is`); continue; }
  console.log(`${apply ? '✔' : '•'} ${s.shipmentNo} → receipt ${receipt.receiptNo} (posted ${receipt.postedAt?.toISOString?.() || '?'})`);
  linkedReceiptIds.add(String(receipt._id));
  if (!apply) continue;
  const res = await FbbShipment.updateOne({ _id: s._id, status: 'in_transit', $or: [{ receiptId: { $exists: false } }, { receiptId: null }] }, {
    $set: { status: 'received', receiptId: receipt._id, receivedAt: receipt.postedAt || new Date(), countingStartedAt: receipt.createdAt },
    $push: { history: { at: new Date(), status: 'received', action: 'receipt_posted', actorType: 'system', note: `Linked to ${receipt.receiptNo} by repair script` } },
  });
  fixed += res.modifiedCount;
}
console.log(`${stuck.length} in-transit pickup(s) without a receipt checked; ${apply ? `${fixed} repaired` : 'dry run, nothing written (add --apply)'}.`);
await mongoose.disconnect();
