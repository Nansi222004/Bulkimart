import mongoose from 'mongoose';
import FbbShipment, { PICKUP_SLOTS, PICKUP_SLOT_LABELS } from '../models/FbbShipment.js';
import Product from '../models/Product.js';
import Seller from '../models/Seller.js';
import Warehouse from '../models/Warehouse.js';
import WarehouseReceipt from '../models/WarehouseReceipt.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import { httpError } from '../utils/response.js';
import { normalizeDateInput } from '../utils/dateFormat.js';
import { normalizePhone } from '../utils/phone.js';
import { DELIVERY_METHOD } from '../constants/enums.js';
import { fbbSellableFor } from './deliveryMethod.service.js';
import { financialTransaction } from './financeSafety.service.js';
import { requirePickupService, consumePickupAllowance, restorePickupAllowance, requireActiveFbbSubscription, istDate, DAY_MS } from './fbbSubscription.service.js';
import { storeServiceFiles, removeServiceFiles, readServiceFile } from './serviceStorage.service.js';
import {
  alertAdminsPickupRequested, alertSellerPickupRequested, alertSellerPickupScheduled, alertSellerPickupCollected,
  alertSellerPickupCancelled, alertAdminsPickupCancelledBySeller, alertRiderPickupAssigned, alertRiderPickupReleased,
} from './fbbAdminAlerts.service.js';

/**
 * Stock on its way to a Bulkimart warehouse (models/FbbShipment.js).
 *
 * New shipments are Bulkimart Pickups: a seller with an active pickup subscription asks Bulkimart to collect the
 * stock; an admin schedules a rider or driver, records the collection, and the warehouse counts it with the
 * existing receipt flow. The seller never names a courier, enters tracking, or marks anything shipped.
 *
 * Nothing here changes stock or charges. Stock comes only from posting the warehouse receipt
 * (services/warehouse.service.js postReceipt), which also moves the linked shipment to `received` in the same
 * transaction. A draft receipt only links (`receiptId`) and leaves the shipment in transit.
 *
 * Bulkimart Pickup is the only inbound route and is always on. An admin can pause new pickups temporarily
 * (services/fbbPickupService.service.js); a pause never re-opens seller self-dispatch.
 */
const text = (v, max) => (v == null ? undefined : String(v).trim().slice(0, max) || undefined);
const shipmentNo = () => `SHP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${new mongoose.Types.ObjectId().toString().slice(-6).toUpperCase()}`;
const histo = (status, action, actorType, actorId, note) => ({ at: new Date(), status, action, actorType, ...(actorId ? { actorId } : {}), ...(note ? { note: String(note).slice(0, 300) } : {}) });
const OPEN_PICKUP = ['pickup_requested', 'pickup_scheduled'];
const sellerLabel = (seller) => seller?.storeDetails?.name || seller?.businessName || 'A seller';

/** Product lines of a shipment: the seller's own FBB products and variants, each once, whole quantities. */
const parseLines = async (seller, lines) => {
  if (!Array.isArray(lines) || !lines.length || lines.length > 50) throw httpError(400, 'Add 1–50 products');
  const productIds = [...new Set(lines.map((l) => String(l?.productId)))];
  if (productIds.some((id) => !mongoose.isValidObjectId(id))) throw httpError(400, 'Choose a product for every line');
  const products = new Map((await Product.find({ _id: { $in: productIds }, sellerId: seller._id, isDeleted: { $ne: true } })
    .select('name deliveryMethod variants._id variants.name').lean()).map((p) => [String(p._id), p]));
  const seen = new Set();
  return lines.map((raw) => {
    const product = products.get(String(raw.productId));
    if (!product) throw httpError(400, 'A product on this request was not found in your store');
    if (product.deliveryMethod !== DELIVERY_METHOD.FBB) throw httpError(409, `${product.name} is not a Fulfilled by Bulkimart product`);
    const variant = (product.variants || []).find((v) => String(v._id) === String(raw.variantId));
    if (!variant) throw httpError(400, `Choose the variant of ${product.name}`);
    const lineKey = `${product._id}:${variant._id}`;
    if (seen.has(lineKey)) throw httpError(400, `${product.name} (${variant.name}) appears twice; combine the quantities`);
    seen.add(lineKey);
    const qty = Number(raw.qty);
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > 100000) throw httpError(400, `Enter a whole quantity of at least 1 for ${product.name}`);
    return { productId: product._id, variantId: variant._id, productName: product.name, variantName: variant.name, qty };
  });
};

/* ------------------------------------------------------------------ old self-dispatch notice ------------------ */

/**
 * The old "I've sent stock" notice (seller's own courier). Retired permanently: FBB stock reaches the warehouse only
 * through Bulkimart Pickup. Older app versions still call this; they get a clear 410 and nothing is stored.
 * Shipments recorded before retirement (pickupMode 'seller_dispatch') stay readable and are still received normally.
 */
export const createSellerShipment = async () => {
  throw httpError(410, 'Sending stock with your own courier has been replaced by Bulkimart Pickup. Update the Bulkimart Seller app and use “Request stock pickup”.', { code: 'FBB_SELF_DISPATCH_RETIRED' });
};

/* ------------------------------------------------------------------ seller: request a pickup ------------------ */

/** The address the rider will collect from: the seller's store profile, copied at request time. */
export const pickupAddressFor = (seller, { contactName, contactPhone } = {}) => {
  const d = seller?.storeDetails || {};
  const phone = normalizePhone(d.phone) || normalizePhone(contactPhone);
  const address = {
    storeName: d.name || seller?.businessName || '', contactName: String(contactName || d.name || seller?.businessName || '').slice(0, 80), phone,
    line: String(d.address || '').trim(), city: String(d.city || '').trim(), state: String(d.state || '').trim(), pincode: String(d.pincode || '').trim(),
    ...(Number.isFinite(d.lat) && Number.isFinite(d.lng) ? { lat: d.lat, lng: d.lng } : {}),
  };
  const missing = [!address.line && 'address', !address.city && 'city', !/^\d{6}$/.test(address.pincode) && 'pincode', !address.phone && 'phone number'].filter(Boolean);
  return { address, complete: missing.length === 0, missing };
};

const number = (v) => (v === '' || v == null ? null : Number(v));
const parsePackage = (input) => {
  const boxes = number(input.boxes);
  if (!Number.isSafeInteger(boxes) || boxes < 1 || boxes > 10000) throw httpError(400, 'Enter the number of boxes or packages (1 or more)');
  const weight = number(input.totalWeightKg);
  if (!Number.isFinite(weight) || weight < 0.1 || weight > 100000) throw httpError(400, 'Enter the approximate total weight in kg');
  const dims = ['lengthCm', 'widthCm', 'heightCm'].map((k) => number(input[k]));
  const anyDim = dims.some((d) => d != null);
  if (anyDim && dims.some((d) => !Number.isFinite(d) || d < 1 || d > 1000)) throw httpError(400, 'Enter length, width and height of the largest box in cm (1–1000), or leave all three empty');
  return { boxes, totalWeightKg: Math.round(weight * 10) / 10, ...(anyDim ? { lengthCm: dims[0], widthCm: dims[1], heightCm: dims[2] } : {}) };
};

/** A pickup day: today or within the next 30 days, India time. */
const parsePickupDate = (raw, label = 'Choose the pickup date') => {
  const iso = normalizeDateInput(raw);
  if (!iso) throw httpError(400, label);
  const today = istDate();
  const last = istDate(new Date(Date.now() + 30 * DAY_MS));
  if (iso < today) throw httpError(400, 'The pickup date cannot be in the past');
  if (iso > last) throw httpError(400, 'Choose a pickup date within the next 30 days');
  return iso;
};

/**
 * Seller asks Bulkimart to collect stock. Needs an FBB-eligible seller with an active subscription with a pickup
 * left. The pickup is used and the request created in one transaction, so a failure keeps the allowance and two
 * requests at once can never use more pickups than the package has. Retrying with the same key returns the first
 * request. The invoice/challan is stored privately before the transaction and removed again if it fails.
 */
export const createPickupRequest = async ({ seller, input = {}, file, contactName, contactPhone }) => {
  await requirePickupService();
  const key = String(input.idempotencyKey || '').trim();
  if (key.length < 8 || key.length > 100) throw httpError(400, 'An idempotency key is required');
  const existing = await FbbShipment.findOne({ sellerId: seller._id, idempotencyKey: key }).lean();
  if (existing) return { shipment: existing, alreadyRecorded: true };

  if (!fbbSellableFor(seller)) throw httpError(403, 'Fulfilled by Bulkimart is not open for your store right now. Contact Bulkimart support.');
  if (!mongoose.isValidObjectId(input.warehouseId)) throw httpError(400, 'Choose the warehouse the stock should go to');
  const warehouse = await Warehouse.findOne({ _id: input.warehouseId, isActive: true }).select('name code').lean();
  if (!warehouse) throw httpError(400, 'That warehouse is not open. Choose another one.');
  const lines = await parseLines(seller, input.lines);
  const packageDetails = parsePackage(input);
  const preferredPickupDate = parsePickupDate(input.preferredPickupDate);
  if (!PICKUP_SLOTS.includes(input.preferredSlot)) throw httpError(400, 'Choose a pickup time slot');
  const invoiceNo = text(input.invoiceNo, 80);
  if (!invoiceNo) throw httpError(400, 'Enter the invoice or delivery challan number for this stock');
  if (!file?.buffer) throw httpError(400, 'Attach the invoice or delivery challan (PDF, JPG or PNG, up to 5 MB)');
  const { address, complete, missing } = pickupAddressFor(seller, { contactName, contactPhone });
  if (!complete) throw httpError(409, `Add your store ${missing.join(', ')} in your profile before requesting a pickup`, { code: 'FBB_PICKUP_ADDRESS_INCOMPLETE' });

  // The same stock asked for twice in a row (e.g. a double submit with a new form) is refused.
  const signature = lines.map((l) => `${l.productId}:${l.variantId}:${l.qty}`).sort().join('|');
  const recent = await FbbShipment.find({ sellerId: seller._id, warehouseId: warehouse._id, status: { $in: OPEN_PICKUP }, createdAt: { $gt: new Date(Date.now() - 30 * 60 * 1000) } })
    .select('shipmentNo lines').lean();
  const duplicate = recent.find((s) => s.lines.map((l) => `${l.productId}:${l.variantId}:${l.qty}`).sort().join('|') === signature);
  if (duplicate) throw httpError(409, `You already requested a pickup of this stock (${duplicate.shipmentNo}). Cancel it first if you want to change it.`, { code: 'FBB_PICKUP_DUPLICATE' });

  const [stored] = await storeServiceFiles([file], 'fbb_pickup_invoice');
  let shipment;
  try {
    shipment = await financialTransaction(async (session) => {
      await requireActiveFbbSubscription(seller, { session });
      const consumed = await consumePickupAllowance({ sellerId: seller._id, session });
      // The weight limit is the one of the package the pickup was taken from (current, or the next one).
      const limit = consumed.planSnapshot?.maxWeightKgPerPickup;
      if (limit && packageDetails.totalWeightKg > limit) throw httpError(400, `Your package allows up to ${limit} kg per pickup. Split the stock into more than one pickup.`, { code: 'FBB_PICKUP_TOO_HEAVY' });
      const [doc] = await FbbShipment.create([{
        shipmentNo: shipmentNo(), sellerId: seller._id, warehouseId: warehouse._id, idempotencyKey: key, status: 'pickup_requested', pickupMode: 'bulkimart_pickup',
        lines, invoiceNo, note: text(input.note, 300), subscriptionId: consumed._id, allowanceConsumed: true, pickupAddress: address, packageDetails,
        preferredPickupDate, preferredSlot: input.preferredSlot,
        invoiceDocument: { fileId: stored.fileId, name: stored.name, format: stored.format, sizeBytes: stored.sizeBytes, sha256: stored.sha256, uploadedAt: stored.uploadedAt },
        history: [histo('pickup_requested', 'requested', 'seller', seller._id)],
      }], { session });
      return doc.toObject();
    });
  } catch (error) {
    await removeServiceFiles([stored]).catch(() => {});
    if (error?.code === 11000) {
      const again = await FbbShipment.findOne({ sellerId: seller._id, idempotencyKey: key }).lean();
      if (again) return { shipment: again, alreadyRecorded: true };
    }
    throw error;
  }
  void alertAdminsPickupRequested(shipment, { sellerName: sellerLabel(seller), warehouseName: warehouse.name });
  void alertSellerPickupRequested(shipment);
  return { shipment, alreadyRecorded: false };
};

/* ------------------------------------------------------------------ cancellation ------------------------------ */

/**
 * Cancel a pickup before it is collected (seller: their own; admin: any). The status change is conditional, so a
 * pickup is cancelled once and its pickup is given back once, in the same transaction. Nothing is given back after
 * collection. If a rider was assigned, they are told the job is off.
 */
export const cancelPickup = async ({ shipmentId, actorType, actorId, sellerId, reason }) => {
  if (!mongoose.isValidObjectId(shipmentId)) throw httpError(400, 'Invalid pickup');
  const why = String(reason ?? '').trim().slice(0, 300);
  if (actorType === 'admin' && why.length < 5) throw httpError(400, 'Give a reason (5–300 characters)');
  const now = new Date();
  const updated = await financialTransaction(async (session) => {
    const current = await FbbShipment.findOne({ _id: shipmentId, ...(sellerId ? { sellerId } : {}) }).session(session).lean();
    if (!current) throw httpError(404, 'Pickup not found');
    if (current.pickupMode !== 'bulkimart_pickup') throw httpError(409, 'This is not a Bulkimart pickup');
    if (!OPEN_PICKUP.includes(current.status)) throw httpError(409, current.status === 'cancelled' ? 'This pickup is already cancelled' : 'This pickup was already collected and can no longer be cancelled');
    const restore = Boolean(current.allowanceConsumed && !current.allowanceRestoredAt && current.subscriptionId);
    const doc = await FbbShipment.findOneAndUpdate({ _id: shipmentId, status: current.status, allowanceRestoredAt: current.allowanceRestoredAt ?? { $exists: false } }, {
      $set: { status: 'cancelled', cancelledAt: now, cancellation: { actorType, actorId, reason: why || undefined, at: now }, ...(restore ? { allowanceRestoredAt: now } : {}) },
      $push: { history: histo('cancelled', 'cancelled', actorType, actorId, why) },
    }, { session, returnDocument: 'after' }).lean();
    if (!doc) throw httpError(409, 'This pickup changed just now. Refresh and try again.');
    if (restore) await restorePickupAllowance({ subscriptionId: current.subscriptionId, session });
    return { doc, previous: current, restored: restore };
  });
  void alertSellerPickupCancelled(updated.doc, { byAdmin: actorType === 'admin', restored: updated.restored });
  if (actorType === 'seller') {
    const seller = await Seller.findById(updated.doc.sellerId).select('businessName storeDetails.name').lean();
    void alertAdminsPickupCancelledBySeller(updated.doc, { sellerName: sellerLabel(seller) });
  }
  if (updated.previous.pickupDispatch?.partnerId) void alertRiderPickupReleased(String(updated.previous.pickupDispatch.partnerId), updated.doc);
  return { shipment: updated.doc, allowanceRestored: updated.restored };
};

/** Seller withdraws a shipment: a pickup before collection, or an old self-dispatch notice before it is counted. */
export const cancelSellerShipment = async ({ seller, shipmentId, reason }) => {
  if (!mongoose.isValidObjectId(shipmentId)) throw httpError(400, 'Invalid shipment');
  const current = await FbbShipment.findOne({ _id: shipmentId, sellerId: seller._id }).select('pickupMode').lean();
  if (!current) throw httpError(404, 'Shipment not found');
  if (current.pickupMode === 'bulkimart_pickup') return (await cancelPickup({ shipmentId, actorType: 'seller', actorId: seller._id, sellerId: seller._id, reason })).shipment;
  const updated = await FbbShipment.findOneAndUpdate({ _id: shipmentId, sellerId: seller._id, status: 'in_transit', receiptId: { $exists: false } },
    { $set: { status: 'cancelled', cancelledAt: new Date() }, $push: { history: histo('cancelled', 'cancelled', 'seller', seller._id) } }, { returnDocument: 'after' }).lean();
  if (!updated) throw httpError(409, 'This shipment was already counted by the warehouse or cancelled');
  return updated;
};

/* ------------------------------------------------------------------ admin: schedule & collect ----------------- */

/** Approved Bulkimart riders an admin can send to collect stock (none are invented). */
export const ridersForPickup = async () => {
  const rows = await DeliveryPartner.find({ status: 'approved' }).select('userId vehicleType vehicleNo isAvailable zones').populate('userId', 'name phone isActive').limit(500).lean();
  return rows.filter((r) => r.userId && r.userId.isActive !== false)
    .map((r) => ({ _id: r._id, name: r.userId.name || 'Rider', phone: r.userId.phone || '', vehicleType: r.vehicleType || null, vehicleNo: r.vehicleNo || null, online: Boolean(r.isAvailable) }))
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
};

/** "Rider Ravi", "Driver Ravi" or "Courier DTDC, AWB 123" — used in history notes. */
export const dispatchLabel = (d) => (d?.method === 'courier' ? `Courier ${d.courierName}, AWB ${d.awbNumber}` : `${d?.method === 'rider' ? 'Rider' : 'Driver'} ${d?.driverName}`);

const parseDispatch = async (input = {}, { shipmentId } = {}) => {
  const method = input.method;
  if (!['rider', 'manual', 'courier'].includes(method)) throw httpError(400, 'Choose who collects it: a Bulkimart rider, a driver you arranged or a courier you booked');
  const pickupDate = parsePickupDate(input.pickupDate, 'Choose the pickup date');
  if (!PICKUP_SLOTS.includes(input.slot)) throw httpError(400, 'Choose the pickup time slot');
  const notes = text(input.notes, 300);
  if (method === 'rider') {
    if (!mongoose.isValidObjectId(input.partnerId)) throw httpError(400, 'Choose the rider');
    const partner = await DeliveryPartner.findOne({ _id: input.partnerId, status: 'approved' }).select('userId vehicleNo').populate('userId', 'name phone isActive').lean();
    if (!partner || !partner.userId || partner.userId.isActive === false) throw httpError(400, 'That rider is not active. Choose another rider.');
    return { method, partnerId: partner._id, driverName: partner.userId.name || 'Rider', driverPhone: partner.userId.phone || '', vehicleNo: partner.vehicleNo || undefined, pickupDate, slot: input.slot, notes };
  }
  if (method === 'courier') {
    const courierName = String(input.courierName ?? '').trim();
    if (courierName.length < 2 || courierName.length > 80) throw httpError(400, 'Enter the courier company name');
    const awbNumber = String(input.awbNumber ?? '').replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z0-9-]{4,40}$/.test(awbNumber)) throw httpError(400, 'Enter the AWB / tracking number (4–40 letters or digits)');
    // The same AWB on another live pickup is almost always a typo; refuse it so the seller never tracks the wrong parcel.
    const clash = await FbbShipment.findOne({ _id: { $ne: shipmentId }, 'pickupDispatch.method': 'courier', 'pickupDispatch.awbNumber': awbNumber, status: { $ne: 'cancelled' } }).select('shipmentNo').lean();
    if (clash) throw httpError(409, `AWB ${awbNumber} is already used on pickup ${clash.shipmentNo}. Check the number.`, { code: 'FBB_PICKUP_AWB_IN_USE' });
    return { method, courierName, awbNumber, pickupDate, slot: input.slot, notes };
  }
  const driverName = String(input.driverName ?? '').trim();
  if (driverName.length < 2 || driverName.length > 80) throw httpError(400, 'Enter the driver’s name');
  const driverPhone = normalizePhone(input.driverPhone);
  if (!driverPhone) throw httpError(400, 'Enter the driver’s 10-digit mobile number');
  return { method, driverName, driverPhone, vehicleNo: text(input.vehicleNo, 20), pickupDate, slot: input.slot, notes };
};

/** Schedule a requested pickup, or change the schedule / rider of a scheduled one. */
export const schedulePickup = async ({ shipmentId, input, adminId }) => {
  if (!mongoose.isValidObjectId(shipmentId)) throw httpError(400, 'Invalid pickup');
  const current = await FbbShipment.findById(shipmentId).lean();
  if (!current || current.pickupMode !== 'bulkimart_pickup') throw httpError(404, 'Pickup not found');
  if (!OPEN_PICKUP.includes(current.status)) throw httpError(409, 'Only a requested or scheduled pickup can be scheduled');
  const dispatch = await parseDispatch(input, { shipmentId: current._id });
  const rescheduled = current.status === 'pickup_scheduled';
  const now = new Date();
  const updated = await FbbShipment.findOneAndUpdate({ _id: shipmentId, status: current.status, updatedAt: current.updatedAt }, {
    $set: { status: 'pickup_scheduled', scheduledAt: now, pickupDispatch: { ...dispatch, assignedBy: adminId, assignedAt: now } },
    $push: { history: histo('pickup_scheduled', rescheduled ? 'rescheduled' : 'scheduled', 'admin', adminId,
      `${dispatchLabel(dispatch)}, ${dispatch.pickupDate} ${PICKUP_SLOT_LABELS[dispatch.slot]}${dispatch.notes ? ` — ${dispatch.notes}` : ''}`) },
  }, { returnDocument: 'after' }).lean();
  if (!updated) throw httpError(409, 'This pickup changed just now. Refresh and try again.');
  void alertSellerPickupScheduled(updated, { changed: rescheduled });
  const before = current.pickupDispatch?.partnerId ? String(current.pickupDispatch.partnerId) : null;
  const after = dispatch.partnerId ? String(dispatch.partnerId) : null;
  if (before && before !== after) void alertRiderPickupReleased(before, updated);
  if (after) void alertRiderPickupAssigned(after, updated, { changed: before === after });
  return updated;
};

/** The rider or driver has the stock: it is now in transit to the warehouse. The pickup is used for good. */
export const markPickupCollected = async ({ shipmentId, adminId, note }) => {
  if (!mongoose.isValidObjectId(shipmentId)) throw httpError(400, 'Invalid pickup');
  const now = new Date();
  const updated = await FbbShipment.findOneAndUpdate({ _id: shipmentId, pickupMode: 'bulkimart_pickup', status: 'pickup_scheduled' }, {
    $set: { status: 'in_transit', pickedUpAt: now, pickedUpBy: adminId },
    $push: { history: histo('in_transit', 'collected', 'admin', adminId, text(note, 300)) },
  }, { returnDocument: 'after' }).lean();
  if (!updated) {
    const current = await FbbShipment.findById(shipmentId).select('status pickupMode').lean();
    if (!current || current.pickupMode !== 'bulkimart_pickup') throw httpError(404, 'Pickup not found');
    throw httpError(409, current.status === 'pickup_requested' ? 'Schedule the pickup before marking it collected' : 'Only a scheduled pickup can be marked collected');
  }
  void alertSellerPickupCollected(updated);
  return updated;
};

/* ------------------------------------------------------------------ reads ------------------------------------- */

const ADMIN_SELECT = '-idempotencyKey -invoiceDocument.fileId -invoiceDocument.sha256';
const SELLER_SELECT = '-idempotencyKey -invoiceDocument.fileId -invoiceDocument.sha256 -pickupDispatch.assignedBy -pickedUpBy -cancellation.actorId -history.actorId';

export const sellerShipments = (sellerId) => FbbShipment.find({ sellerId }).sort({ createdAt: -1 }).limit(30)
  .populate('warehouseId', 'name code').populate('receiptId', 'receiptNo status postedAt').select(SELLER_SELECT).lean();

// `scope` is the caller's record-scope constraint (recordAccess.service.js buildScopedMongoFilter); {} means all records.
const withScope = (filter, scope) => (scope && Object.keys(scope).length ? { $and: [filter, scope] } : filter);

export const listShipmentsAdmin = ({ status, scope } = {}) => FbbShipment.find(withScope(status ? { status } : {}, scope)).sort({ createdAt: -1 }).limit(100)
  .populate('sellerId', 'businessName storeDetails.name').populate('warehouseId', 'name code').populate('receiptId', 'receiptNo status').select(ADMIN_SELECT).lean();

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Admin pickup requests, newest first, with filters by status and a search by pickup number or seller name. */
export const listPickupsAdmin = async ({ status, q, page = 1, limit = 30, scope } = {}) => {
  const filter = { pickupMode: 'bulkimart_pickup', ...(['pickup_requested', 'pickup_scheduled', 'in_transit', 'received', 'cancelled'].includes(status) ? { status } : {}) };
  const search = String(q || '').trim().slice(0, 60);
  if (search) {
    const match = new RegExp(escapeRegex(search), 'i');
    const sellers = await Seller.find({ $or: [{ businessName: match }, { 'storeDetails.name': match }] }).select('_id').limit(200).lean();
    filter.$or = [{ shipmentNo: match }, { sellerId: { $in: sellers.map((s) => s._id) } }];
  }
  // Staff limited to assigned records see only those pickups, in the list and in the status counts alike.
  const where = withScope(filter, scope);
  const [rows, total, counts] = await Promise.all([
    FbbShipment.find(where).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)
      .populate('sellerId', 'businessName storeDetails.name storeDetails.phone').populate('warehouseId', 'name code')
      .populate('subscriptionId', 'subscriptionNo planSnapshot.name').populate('receiptId', 'receiptNo status').select(ADMIN_SELECT).lean(),
    FbbShipment.countDocuments(where),
    FbbShipment.aggregate([{ $match: withScope({ pickupMode: 'bulkimart_pickup' }, scope) }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  return { rows, total, page, limit, counts: Object.fromEntries(counts.map((c) => [c._id, c.n])) };
};

export const getPickupAdmin = async (shipmentId) => {
  if (!mongoose.isValidObjectId(shipmentId)) throw httpError(400, 'Invalid pickup');
  const doc = await FbbShipment.findById(shipmentId).populate('sellerId', 'businessName storeDetails.name storeDetails.phone').populate('warehouseId', 'name code address phone')
    .populate('subscriptionId', 'subscriptionNo planSnapshot status startsAt expiresAt pickupsUsed pickupsIncluded')
    .populate('receiptId', 'receiptNo status postedAt lines').select(ADMIN_SELECT).lean();
  if (!doc) throw httpError(404, 'Pickup not found');
  return doc;
};

/** The invoice / challan file of a pickup: the owning seller or an admin. */
export const pickupInvoice = async ({ shipmentId, sellerId }) => {
  if (!mongoose.isValidObjectId(shipmentId)) throw httpError(400, 'Invalid pickup');
  const doc = await FbbShipment.findOne({ _id: shipmentId, ...(sellerId ? { sellerId } : {}) }).select('invoiceDocument shipmentNo').lean();
  if (!doc?.invoiceDocument?.fileId) throw httpError(404, 'No invoice or challan was attached');
  return { buffer: await readServiceFile(doc.invoiceDocument), document: doc.invoiceDocument, shipmentNo: doc.shipmentNo };
};

/* ------------------------------------------------------------------ warehouse receipt link --------------------- */

/**
 * "Count this delivery": link the draft receipt to the in-transit shipment of the same seller. The shipment stays
 * in transit — a draft is not received stock. Safe to repeat for the same receipt.
 */
/**
 * The pickup a receipt most likely counts, when the admin did not start it from "Count this delivery" (for example
 * from Products → Count delivery): same seller and warehouse, still on the way, not linked to another receipt, and
 * carrying at least one of the receipt's products. The oldest such pickup is used. Without this the pickup stayed
 * "In transit" for ever after its stock was counted.
 */
export const findShipmentForReceipt = async (receipt) => {
  const productIds = [...new Set((receipt.lines || []).map((l) => String(l.productId)))];
  if (!productIds.length) return null;
  const candidate = await FbbShipment.findOne({
    sellerId: receipt.sellerId, warehouseId: receipt.warehouseId, status: 'in_transit',
    $or: [{ receiptId: { $exists: false } }, { receiptId: null }], 'lines.productId': { $in: productIds },
  }).sort({ pickedUpAt: 1, createdAt: 1 }).select('_id').lean();
  return candidate?._id || null;
};

export const linkShipmentToReceipt = async ({ shipmentId, receipt }) => {
  if (!shipmentId) shipmentId = await findShipmentForReceipt(receipt);
  if (!shipmentId || !mongoose.isValidObjectId(shipmentId)) return null;
  return FbbShipment.findOneAndUpdate({ _id: shipmentId, sellerId: receipt.sellerId, status: 'in_transit', $or: [{ receiptId: { $exists: false } }, { receiptId: null }] },
    { $set: { receiptId: receipt._id, countingStartedAt: new Date() }, $push: { history: histo('in_transit', 'counting_started', 'admin', receipt.createdBy, receipt.receiptNo) } },
    { returnDocument: 'after' }).lean();
};

/** The receipt was posted (inside postReceipt's transaction): only now is the linked shipment received. */
export const markShipmentReceivedForReceipt = (receipt, session) => FbbShipment.updateOne({ receiptId: receipt._id, status: 'in_transit' },
  { $set: { status: 'received', receivedAt: new Date() }, $push: { history: histo('received', 'receipt_posted', 'admin', receipt.postedBy, receipt.receiptNo) } }, { session });

/** The draft receipt was cancelled: the goods are not counted yet, so the shipment is back in transit and can be counted again. */
export const unlinkShipmentFromReceipt = async (receiptId) => {
  const receipt = await WarehouseReceipt.findById(receiptId).select('status').lean();
  if (receipt?.status === 'posted') return { matchedCount: 0 };
  return FbbShipment.updateOne({ receiptId, status: { $in: ['in_transit', 'received'] } },
    { $set: { status: 'in_transit' }, $unset: { receiptId: 1, receivedAt: 1, countingStartedAt: 1 }, $push: { history: histo('in_transit', 'counting_cancelled', 'admin', null) } });
};

export { PICKUP_SLOTS, PICKUP_SLOT_LABELS };
