/**
 * Vehicle and driver compliance for parcel delivery.
 *
 * What a vehicle category needs is configured by the admin (Admin → Parcel delivery → Settings → Vehicles and
 * Compliance) and frozen with every booking. On top of that, a LEGAL FLOOR is enforced here in code and cannot be
 * switched off from the admin panel: a rider on any motor vehicle must have a driving licence that has not
 * expired, an approved registration certificate whose registration status is "valid" (Motor Vehicles Act 1988,
 * s.39 and s.3) and approved, unexpired third-party insurance (s.146). Permit (s.66), fitness (s.56), PUC and
 * any other document are required per vehicle category, because the Act's exemptions (for example s.66(3) for
 * goods vehicles up to 3,000 kg GVW) and State rules make them differ by vehicle and service. Those rules must be
 * legally reviewed by the business; this code only enforces what is configured.
 *
 * Checks run in the backend when the customer sees which vehicles are available, when a booking is offered to
 * riders, when a rider accepts, and when an admin assigns a rider. A failed check gives a clear reason code.
 *
 * Rollout (owner decision 2026-12-19): WARN ONLY. Every check runs and its reason is shown to admins and riders, but
 * nothing is blocked while COMPLIANCE_BLOCKS_WORK below is false. Turning blocking on is a code change, on purpose
 * not an admin-panel switch. The checks cover parcel bookings and shop orders alike (shop orders need the legal floor).
 */
import RiderDocument from '../models/RiderDocument.js';
import { httpError } from '../utils/response.js';
import { licenceExpired, setBikeLicenceOptional } from './riderEligibility.service.js';
import { parcelVehicleStatus, riderVehicleType, isMotorRiderVehicle, riderVehicleNeedsLicence, riderVehicleTakesShopOrder, setRiderVehicleConfig, cachedRiderVehicleConfig } from '../utils/riderVehicles.js';

const DAY = 24 * 60 * 60 * 1000;
const fail = (message, status = 400) => { throw httpError(status, message); };

/** Built-in rider vehicles that are not motor vehicles (no licence, registration or insurance needed). */
export const NON_MOTOR_RIDER_VEHICLES = ['bicycle'];
/** Whether this rider vehicle is a motor vehicle: bicycle no; an admin-added type per its "motor vehicle" switch. */
export const isMotorVehicle = (type, config) => Boolean(type) && !NON_MOTOR_RIDER_VEHICLES.includes(type) && isMotorRiderVehicle(type, config);
/**
 * Whether a rider with this vehicle must hold a driving licence. Bicycles never; bikes unless the admin has turned
 * "Driving licence required for bikes" off (config.compliance.bikeLicenceRequired === false); auto, car, van and
 * mini truck always; an admin-added type per its licence switch (on by default). RC (and insurance) stay required
 * for every motor vehicle.
 */
export const licenceRequiredFor = (type, config) => isMotorVehicle(type, config) && !(type === 'bike' && config?.compliance?.bikeLicenceRequired === false) && riderVehicleNeedsLicence(type, config);
/**
 * Loads the parcel settings the synchronous rider checks need: the bike-licence switch (riderEligibility.licenceExpired)
 * and the rider vehicle types (utils/riderVehicles.js).
 */
export async function refreshRiderLicenceRule(config) {
  let c = config;
  if (c === undefined) {
    const { default: ParcelPolicy } = await import('../models/ParcelPolicy.js');
    c = (await ParcelPolicy.findById('parcel').select('config.compliance config.riderVehicleTypes config.vehicles').lean())?.config || null;
  }
  setBikeLicenceOptional(c?.compliance?.bikeLicenceRequired === false);
  setRiderVehicleConfig(c);
}

/**
 * Built-in document types. Codes are fixed (the apps and the legal floor refer to them); the admin can add more.
 * `legalFloor` types are always required for motor vehicles, whatever the vehicle settings say.
 */
export const BUILT_IN_DOCUMENT_TYPES = Object.freeze([
  { code: 'rc', name: 'Registration certificate (RC)', description: 'Vehicle registration. Motor Vehicles Act 1988, s.39.', requiresNumber: true, requiresExpiry: true, vehicleBound: true, legalFloor: true, builtIn: true },
  { code: 'insurance', name: 'Vehicle insurance (third-party)', description: 'Third-party insurance. Motor Vehicles Act 1988, s.146.', requiresNumber: true, requiresExpiry: true, vehicleBound: true, legalFloor: true, builtIn: true },
  { code: 'permit', name: 'Permit', description: 'Transport / goods permit where required. Motor Vehicles Act 1988, s.66 (exemptions apply, e.g. goods vehicles up to 3,000 kg GVW).', requiresNumber: true, requiresExpiry: true, vehicleBound: true, builtIn: true },
  { code: 'fitness', name: 'Fitness certificate', description: 'For transport vehicles. Motor Vehicles Act 1988, s.56.', requiresNumber: true, requiresExpiry: true, vehicleBound: true, builtIn: true },
  { code: 'puc', name: 'Pollution under control (PUC)', description: 'PUC certificate, where applicable (Central Motor Vehicles Rules, 1989).', requiresNumber: true, requiresExpiry: true, vehicleBound: true, builtIn: true },
  { code: 'licence', name: 'Driving licence classes', description: 'The vehicle classes on the driving licence (Motor Vehicles Act 1988, s.3 and s.10). Checked against the licence photo.', requiresNumber: false, requiresExpiry: false, vehicleBound: false, builtIn: true },
]);
export const DEFAULT_LICENCE_CLASSES = Object.freeze([
  { code: 'MCWOG', name: 'Motorcycle without gear' },
  { code: 'MCWG', name: 'Motorcycle with gear' },
  { code: 'LMV', name: 'Light motor vehicle (non-transport)' },
  { code: 'LMV-TR', name: 'Light motor vehicle (transport)' },
  { code: 'E-RICKSHAW', name: 'E-rickshaw / e-cart' },
  { code: 'TRANS', name: 'Transport vehicle (goods)' },
  { code: 'HGMV', name: 'Heavy goods motor vehicle' },
]);
export const LEGAL_FLOOR_CODES = BUILT_IN_DOCUMENT_TYPES.filter(t => t.legalFloor).map(t => t.code);
export const DEFAULT_EXPIRY_ALERT_DAYS = 15;

const text = (v, label, max) => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) fail(`${label} is required (maximum ${max} characters)`);
  return v.trim();
};

/**
 * Validates the admin's compliance settings (part of the parcel policy, so every change is versioned with who
 * made it). Built-in types are always present and cannot be changed or removed; only extra types are stored.
 */
export function validateComplianceConfig(input) {
  const x = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const builtIn = new Set(BUILT_IN_DOCUMENT_TYPES.map(t => t.code));
  const raw = Array.isArray(x.documentTypes) ? x.documentTypes.filter(t => !builtIn.has(String(t?.code || '').trim().toLowerCase())) : [];
  if (raw.length > 20) fail('Add at most 20 extra document types');
  const codes = new Set();
  const documentTypes = raw.map((t, i) => {
    const label = `Document type ${i + 1}`;
    if (!t || typeof t !== 'object') fail(`Invalid ${label.toLowerCase()}`);
    const code = text(t.code, `${label} code`, 40).toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(code)) fail(`${label} code may use only letters, numbers, - and _`);
    if (codes.has(code)) fail(`Document code ${code} is used twice`);
    codes.add(code);
    return { code, name: text(t.name, `${label} name`, 80), description: typeof t.description === 'string' ? t.description.trim().slice(0, 300) : '',
      requiresNumber: t.requiresNumber !== false, requiresExpiry: t.requiresExpiry === true, vehicleBound: t.vehicleBound !== false };
  });
  const rawClasses = Array.isArray(x.licenceClasses) && x.licenceClasses.length ? x.licenceClasses : DEFAULT_LICENCE_CLASSES;
  if (rawClasses.length > 30) fail('Add at most 30 licence classes');
  const classCodes = new Set();
  const licenceClasses = rawClasses.map((c, i) => {
    const code = text(c?.code, `Licence class ${i + 1} code`, 20).toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{0,19}$/.test(code)) fail(`Licence class ${i + 1} code may use only letters, numbers, - and _`);
    if (classCodes.has(code)) fail(`Licence class ${code} is listed twice`);
    classCodes.add(code);
    return { code, name: text(c.name, `Licence class ${code} name`, 80) };
  });
  const alert = x.expiryAlertDays;
  const expiryAlertDays = alert === undefined || alert === null || alert === '' ? DEFAULT_EXPIRY_ALERT_DAYS : Number(alert);
  if (!Number.isInteger(expiryAlertDays) || expiryAlertDays < 1 || expiryAlertDays > 90) fail('Expiry reminder must be 1 to 90 days before');
  // On unless the admin turns it off. Off: bike riders register and work without a driving licence (RC still needed).
  const bikeLicenceRequired = x.bikeLicenceRequired !== false;
  // Block riders whose documents are missing, rejected or expired (off = warn only, the owner's 2026-12-19 choice).
  // Changed only by a Super Admin through its own endpoint (and approval), never through the settings form.
  const blockWork = x.blockWork === true;
  return { documentTypes, licenceClasses, expiryAlertDays, bikeLicenceRequired, ...(blockWork ? { blockWork } : {}) };
}

/** All document types under a (frozen or current) policy config: built-in ones first, then the admin's. */
export const complianceDocumentTypes = config => [...BUILT_IN_DOCUMENT_TYPES, ...(config?.compliance?.documentTypes || [])];
export const complianceLicenceClasses = config => config?.compliance?.licenceClasses?.length ? config.compliance.licenceClasses : DEFAULT_LICENCE_CLASSES;
export const documentTypeFor = (config, code) => complianceDocumentTypes(config).find(t => t.code === code);

/**
 * Checks a vehicle category's compliance fields against the policy (called from validateParcelPolicy).
 * Legal-floor documents are dropped from the stored list: they are always required for motor vehicles anyway.
 */
export function validateVehicleCompliance(v, compliance, label) {
  const known = new Set([...BUILT_IN_DOCUMENT_TYPES, ...compliance.documentTypes].map(t => t.code));
  const requiredDocuments = [...new Set(Array.isArray(v.requiredDocuments) ? v.requiredDocuments.map(String) : [])];
  const unknown = requiredDocuments.find(c => !known.has(c));
  if (unknown) fail(`${label}: unknown document type ${unknown}`);
  const classes = new Set(compliance.licenceClasses.map(c => c.code));
  const licenceClasses = [...new Set(Array.isArray(v.licenceClasses) ? v.licenceClasses.map(c => String(c).toUpperCase()) : [])];
  const badClass = licenceClasses.find(c => !classes.has(c));
  if (badClass) fail(`${label}: unknown licence class ${badClass}`);
  return { requiredDocuments: requiredDocuments.filter(c => !LEGAL_FLOOR_CODES.includes(c) && c !== 'licence'), licenceClasses };
}

/**
 * Whether document checks block work. Default false = warn only (owner decision 2026-12-19). Since 2026-12-21 it is
 * the parcel setting `compliance.blockWork`, switched by a Super Admin (Admin → Parcel delivery → Vehicles →
 * Rules), read from the config this process caches (refreshed on every save and each sweeper minute).
 * Tests can force it with setComplianceBlocksForTests.
 */
export const COMPLIANCE_BLOCKS_WORK = false;
let testOverride = null;
export const setComplianceBlocksForTests = value => { testOverride = value === null ? null : Boolean(value); };
export const complianceEnforced = () => testOverride ?? (cachedRiderVehicleConfig()?.compliance?.blockWork === true || COMPLIANCE_BLOCKS_WORK);

/** A document is valid through its expiry date and counts as expired from the next day (as the licence does). */
export const documentExpired = (expiryDate, now = new Date()) => {
  if (!expiryDate) return false;
  const t = new Date(expiryDate).getTime();
  return Number.isFinite(t) && t + DAY <= now.getTime();
};
const sameVehicleNo = (a, b) => String(a || '').replace(/[^A-Z0-9]/gi, '').toUpperCase() === String(b || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();

/**
 * The documents a rider needs to carry a booking or vehicle category. `vehicle` is a policy vehicle or a booking's
 * vehicle snapshot (or null for the single "Doorstep delivery" service).
 */
export function requiredDocumentCodes(vehicle, riderVehicleType, config) {
  const codes = new Set(isMotorVehicle(riderVehicleType, config) ? LEGAL_FLOOR_CODES : []);
  // The rider's own vehicle type can ask for documents and licence classes too (Rider vehicle types settings).
  const own = riderVehicleType ? riderVehicleTypeRules(riderVehicleType, config) : null;
  for (const c of [...(own?.requiredDocuments || []), ...(vehicle?.requiredDocuments || [])]) codes.add(c);
  if (((vehicle?.licenceClasses || []).length || (own?.licenceClasses || []).length) && licenceRequiredFor(riderVehicleType, config)) codes.add('licence');
  return [...codes];
}
const riderVehicleTypeRules = (type, config) => riderVehicleType(type, config);

/**
 * Why a rider may not carry this vehicle category, or null. Pure: pass the rider's documents.
 * Reason codes: licence_missing, licence_expired, document_missing:<code>, document_pending:<code>,
 * document_rejected:<code>, document_expired:<code>, document_vehicle_mismatch:<code>, registration_invalid,
 * licence_class, payload_exceeded.
 */
export function complianceIneligibility(args) { return complianceProblems(args)[0] || null; }

/** Every compliance problem (reason codes as above), in the order a rider should fix them. Empty = compliant. */
export function complianceProblems({ partner, vehicle, config, docs = [], weightKg, now = new Date() }) {
  const type = partner?.vehicleType, out = [];
  if (licenceRequiredFor(type, config)) {
    // Older registrations stored only the licence photo; either the number or the photo counts as "on file".
    if (!partner.drivingLicense?.no && !partner.drivingLicense?.url) out.push('licence_missing');
    else if (licenceExpired(partner, now)) out.push('licence_expired');
  }
  const byCode = new Map(docs.map(d => [d.code, d]));
  for (const code of requiredDocumentCodes(vehicle, type, config)) {
    const t = documentTypeFor(config, code) || { code, vehicleBound: true };
    const d = byCode.get(code), a = d?.approved;
    if (!a) { out.push(`${d?.submission?.status === 'pending' ? 'document_pending' : d?.submission?.status === 'rejected' ? 'document_rejected' : 'document_missing'}:${code}`); continue; }
    if (documentExpired(a.expiryDate, now)) { out.push(`document_expired:${code}`); continue; }
    if (t.vehicleBound && (!sameVehicleNo(a.vehicleNo, partner.vehicleNo) || (a.vehicleType && a.vehicleType !== type))) { out.push(`document_vehicle_mismatch:${code}`); continue; }
    if (code === 'rc' && a.meta?.registrationStatus !== 'valid') out.push('registration_invalid');
    if (code === 'rc' && Number(a.meta?.payloadKg) > 0 && Number(weightKg) > Number(a.meta.payloadKg)) out.push('payload_exceeded');
    if (code === 'licence') {
      // Each list that asks for classes (the booking's vehicle, the rider's vehicle type) needs one of its classes.
      const held = a.meta?.classes || [], own = riderVehicleTypeRules(type, config)?.licenceClasses || [];
      if ([vehicle?.licenceClasses || [], own].some(list => list.length && !list.some(c => held.includes(c)))) out.push('licence_class');
    }
  }
  return out;
}

/** Documents for many riders at once: Map partnerId → documents. */
export async function riderDocumentsByPartner(partnerIds, session) {
  if (!partnerIds.length) return new Map();
  const q = RiderDocument.find({ partnerId: { $in: partnerIds } }).select('partnerId code submission.status approved').lean();
  const rows = await (session ? q.session(session) : q);
  const map = new Map();
  for (const r of rows) { const k = String(r.partnerId); if (!map.has(k)) map.set(k, []); map.get(k).push(r); }
  return map;
}

/**
 * The compliance reason for one rider and parcel booking, or null. Callers decide whether it blocks
 * (complianceEnforced) or is only shown as a warning.
 */
export async function parcelComplianceReason(partner, booking, session, { docs, now = new Date() } = {}) {
  const list = docs || (await riderDocumentsByPartner([partner._id], session)).get(String(partner._id)) || [];
  return complianceIneligibility({ partner, vehicle: booking.details?.vehicle, config: booking.pricing?.policy, docs: list, weightKg: booking.details?.weightKg, now });
}

/**
 * The compliance reason for a rider on a shop order (vehicle = null: the legal floor for their own vehicle)
 * or a parcel vehicle snapshot, or null.
 */
export async function riderComplianceReason(partner, { vehicle = null, config = null, weightKg, docs, session, now = new Date() } = {}) {
  const list = docs || (await riderDocumentsByPartner([partner._id], session)).get(String(partner._id)) || [];
  return complianceIneligibility({ partner, vehicle, config, docs: list, weightKg, now });
}
/** The reason only when checks block work (see COMPLIANCE_BLOCKS_WORK); null while warn-only. */
export async function riderComplianceBlock(partner, opts = {}) {
  return complianceEnforced() ? riderComplianceReason(partner, opts) : null;
}
/**
 * Warnings for admin lists and assignment screens: Map partnerId → { reasons, message, blocks }.
 * Riders without problems are left out. `vehicle` and `config` as for complianceProblems.
 */
export async function riderComplianceWarnings(partners, { vehicle = null, config = null, weightKg, session } = {}) {
  const docs = await riderDocumentsByPartner(partners.map(p => p._id), session);
  const out = new Map();
  for (const p of partners) {
    const reasons = complianceProblems({ partner: p, vehicle, config, docs: docs.get(String(p._id)) || [], weightKg });
    if (reasons.length) out.set(String(p._id), { reasons, message: reasons.map(r => complianceReasonText(r, config)).join(' '), blocks: complianceEnforced() });
  }
  return out;
}

/** Plain-language text for a reason code (admins and riders). */
export function complianceReasonText(reason, config) {
  if (!reason) return '';
  const [kind, code] = String(reason).split(':');
  const name = code ? (documentTypeFor(config, code)?.name || code) : '';
  return ({
    licence_missing: 'No driving licence on file. A licence is required for motor vehicles.',
    licence_expired: 'The driving licence has expired.',
    document_missing: `${name} has not been uploaded.`,
    document_pending: `${name} is waiting for admin review.`,
    document_rejected: `${name} was rejected. A new copy is needed.`,
    document_expired: `${name} has expired. Upload the renewed document.`,
    document_vehicle_mismatch: `${name} is for a different vehicle than the one registered. Upload the document for the current vehicle.`,
    registration_invalid: 'The vehicle registration is not valid (suspended, cancelled or not verified).',
    licence_class: 'The driving licence does not include a vehicle class this vehicle needs.',
    payload_exceeded: 'The goods are heavier than the payload on the vehicle registration.',
  })[kind] || '';
}

const docDTO = (d, config, now = new Date()) => {
  const t = documentTypeFor(config, d.code);
  const a = d.approved;
  return {
    _id: d._id, code: d.code, name: t?.name || d.code,
    submission: d.submission ? { number: d.submission.number, fileUrl: d.submission.fileUrl, expiryDate: d.submission.expiryDate, vehicleNo: d.submission.vehicleNo, meta: d.submission.meta, status: d.submission.status, rejectionReason: d.submission.rejectionReason, submittedAt: d.submission.submittedAt } : undefined,
    approved: a ? { number: a.number, fileUrl: a.fileUrl, expiryDate: a.expiryDate, vehicleNo: a.vehicleNo, meta: a.meta, approvedAt: a.approvedAt, approvedByName: a.approvedByName, expired: documentExpired(a.expiryDate, now) } : undefined,
    history: d.history, updatedAt: d.updatedAt,
  };
};

/**
 * What a rider needs for the vehicle categories their vehicle can carry, their documents, and whether each active
 * category is open to them right now. Used by the rider app and the admin's rider view.
 */
export function riderComplianceView(partner, docs, config, now = new Date()) {
  const vehicles = (config?.vehicles || []).filter(v => parcelVehicleStatus(v) === 'active' && (v.riderVehicleTypes || []).includes(partner.vehicleType));
  const needed = new Set(requiredDocumentCodes(null, partner.vehicleType, config));
  for (const v of vehicles) for (const c of requiredDocumentCodes(v, partner.vehicleType, config)) needed.add(c);
  const types = complianceDocumentTypes(config);
  const row = (id, name, v) => {
    const problems = complianceProblems({ partner, vehicle: v, config, docs, now });
    return { id, name, eligible: !problems.length, ...(problems.length ? { reason: problems[0], problems: problems.map(r => ({ reason: r, message: complianceReasonText(r, config) })), message: complianceReasonText(problems[0], config) } : {}),
      requiredDocuments: requiredDocumentCodes(v, partner.vehicleType, config), licenceClasses: v?.licenceClasses || [] };
  };
  return {
    // false = warn only: problems are shown but no work is held back (COMPLIANCE_BLOCKS_WORK).
    enforced: complianceEnforced(),
    vehicleType: partner.vehicleType, vehicleNo: partner.vehicleNo,
    vehicleLabel: riderVehicleType(partner.vehicleType, config)?.name || partner.vehicleType, vehicleMotor: isMotorVehicle(partner.vehicleType, config),
    licence: { required: licenceRequiredFor(partner.vehicleType, config), no: partner.drivingLicense?.no, expiryDate: partner.drivingLicense?.expiryDate, onFile: Boolean(partner.drivingLicense?.no || partner.drivingLicense?.url), expired: licenceExpired(partner, now) },
    licenceClasses: complianceLicenceClasses(config),
    documentTypes: types.map(t => ({ ...t, required: needed.has(t.code), legalFloor: Boolean(t.legalFloor) && isMotorVehicle(partner.vehicleType, config) })),
    documents: docs.map(d => docDTO(d, config, now)),
    // What the rider can carry: shop orders (the legal floor) unless their vehicle is parcels-only, then each parcel vehicle.
    vehicles: [
      ...(riderVehicleTakesShopOrder(partner.vehicleType, 'grocery', config) || riderVehicleTakesShopOrder(partner.vehicleType, 'ecommerce', config) ? [row('shop', 'Shop orders', null)] : []),
      ...vehicles.map(v => row(v.id, v.name, v)),
    ],
  };
}
export { docDTO as riderDocumentDTO };

const parseDate = (v, label) => {
  if (v === undefined || v === null || v === '') return undefined;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) fail(`${label} is not a valid date`);
  return d;
};

/** A rider uploads (or renews) a document. The previous approval stays in force until this one is reviewed. */
export async function submitRiderDocument(partner, input, fileUrl, config, actor) {
  const t = documentTypeFor(config, String(input.code || ''));
  if (!t) fail('Choose a valid document type');
  if (t.vehicleBound && !partner.vehicleNo) fail('Add your vehicle number first');
  const number = typeof input.number === 'string' ? input.number.trim().toUpperCase().slice(0, 40) : '';
  if (t.requiresNumber && !number) fail(`Enter the ${t.name} number`);
  const expiryDate = parseDate(input.expiryDate, 'Expiry date');
  if (t.requiresExpiry && !expiryDate) fail(`Enter the ${t.name} expiry date`);
  if (expiryDate && documentExpired(expiryDate)) fail('That document has already expired');
  const meta = {};
  if (t.code === 'licence') {
    const allowed = new Set(complianceLicenceClasses(config).map(c => c.code));
    const classes = [...new Set((Array.isArray(input.classes) ? input.classes : String(input.classes || '').split(',')).map(c => String(c).trim().toUpperCase()).filter(Boolean))];
    if (!classes.length) fail('Choose the vehicle classes on your licence');
    if (classes.some(c => !allowed.has(c))) fail('Choose licence classes from the list');
    meta.classes = classes;
  }
  if (t.code === 'rc' && input.payloadKg !== undefined && input.payloadKg !== '') {
    const kg = Number(input.payloadKg);
    if (!Number.isFinite(kg) || kg <= 0 || kg > 100000) fail('Enter a valid payload in kg');
    meta.payloadKg = kg;
  }
  const existing = await RiderDocument.findOne({ partnerId: partner._id, code: t.code });
  const url = fileUrl || (existing?.submission?.status !== 'rejected' ? existing?.submission?.fileUrl : undefined);
  if (!url && t.code !== 'licence') fail(`Upload a photo or PDF of the ${t.name}`);
  const doc = existing || new RiderDocument({ partnerId: partner._id, code: t.code, history: [] });
  doc.submission = { number, fileUrl: url || partner.drivingLicense?.url, expiryDate, vehicleNo: t.vehicleBound ? partner.vehicleNo : undefined, vehicleType: t.vehicleBound ? partner.vehicleType : undefined, meta, status: 'pending', submittedAt: new Date() };
  doc.history.push({ action: 'submitted', at: new Date(), by: actor?.id, byType: 'rider', changes: { number, expiryDate, ...(meta.classes ? { classes: meta.classes } : {}) } });
  await doc.save();
  return doc;
}

/**
 * Admin review: approve (optionally correcting the expiry date or payload, and for an RC recording the registration
 * status), reject with a reason, change the registration status of an approved RC, or revoke an approval.
 */
export async function reviewRiderDocument(docId, input, admin) {
  const doc = await RiderDocument.findById(docId);
  if (!doc) fail('Document not found', 404);
  const action = input.action, note = typeof input.reason === 'string' ? input.reason.trim().slice(0, 500) : '';
  const by = { at: new Date(), by: admin._id, byType: 'admin', byName: admin.name || admin.email };
  if (action === 'approve') {
    if (!doc.submission?.submittedAt) fail('Nothing to approve');
    if (doc.submission.status === 'approved' && doc.approved) fail('Already approved', 409);
    const expiryDate = parseDate(input.expiryDate, 'Expiry date') || doc.submission.expiryDate;
    if (expiryDate && documentExpired(expiryDate)) fail('This document has expired; reject it and ask for the renewed one');
    const meta = { ...(doc.submission.meta?.toObject?.() || doc.submission.meta || {}) };
    if (doc.code === 'rc') {
      if (!['valid', 'suspended', 'cancelled'].includes(input.registrationStatus)) fail('Record the registration status you found (valid, suspended or cancelled)');
      meta.registrationStatus = input.registrationStatus;
      if (input.payloadKg !== undefined && input.payloadKg !== '' && input.payloadKg !== null) {
        const kg = Number(input.payloadKg); if (!Number.isFinite(kg) || kg <= 0 || kg > 100000) fail('Enter a valid payload in kg'); meta.payloadKg = kg;
      }
    }
    if (doc.code === 'licence' && Array.isArray(input.classes)) meta.classes = [...new Set(input.classes.map(c => String(c).toUpperCase()))];
    doc.submission.status = 'approved'; doc.submission.rejectionReason = undefined; doc.submission.expiryDate = expiryDate; doc.submission.meta = meta;
    const s = doc.submission;
    doc.approved = { number: s.number, fileUrl: s.fileUrl, expiryDate, vehicleNo: s.vehicleNo, vehicleType: s.vehicleType, meta, approvedAt: by.at, approvedBy: admin._id, approvedByName: by.byName };
    doc.alerts = {};
    doc.history.push({ ...by, action: 'approved', note, changes: { expiryDate, ...(meta.registrationStatus ? { registrationStatus: meta.registrationStatus } : {}), ...(meta.payloadKg ? { payloadKg: meta.payloadKg } : {}), ...(meta.classes ? { classes: meta.classes } : {}) } });
  } else if (action === 'reject') {
    if (!note) fail('Give the rider a reason');
    if (doc.submission?.status !== 'pending') fail('Only a document waiting for review can be rejected; revoke an approved one instead', 409);
    doc.submission.status = 'rejected'; doc.submission.rejectionReason = note;
    doc.history.push({ ...by, action: 'rejected', note });
  } else if (action === 'registration_status') {
    if (doc.code !== 'rc' || !doc.approved) fail('Only an approved RC has a registration status');
    if (!['valid', 'suspended', 'cancelled'].includes(input.registrationStatus)) fail('Choose valid, suspended or cancelled');
    if (!note) fail('Add a note on where you checked the registration');
    const from = doc.approved.meta?.registrationStatus;
    doc.approved.meta = { ...(doc.approved.meta?.toObject?.() || doc.approved.meta || {}), registrationStatus: input.registrationStatus };
    doc.history.push({ ...by, action: 'registration_status', note, changes: { from, to: input.registrationStatus } });
  } else if (action === 'revoke') {
    if (!doc.approved) fail('Nothing approved to revoke');
    if (!note) fail('Give a reason for revoking');
    // Withdraw only the copy in force. The submission is marked rejected only when it IS that copy; a renewal the
    // rider uploaded since (still pending, or rejected earlier) keeps its own status, reason and file.
    const withdrawn = doc.approved;
    const renewalPending = doc.submission?.status === 'pending';
    doc.approved = undefined;
    if (doc.submission?.status === 'approved') { doc.submission.status = 'rejected'; doc.submission.rejectionReason = note; }
    doc.history.push({ ...by, action: 'revoked', note, changes: { number: withdrawn.number, fileUrl: withdrawn.fileUrl, expiryDate: withdrawn.expiryDate, approvedAt: withdrawn.approvedAt, ...(renewalPending ? { renewalPending: true } : {}) } });
  } else fail('Unknown review action');
  doc.markModified('approved'); doc.markModified('submission');
  await doc.save();
  return doc;
}

let lastExpirySweep = 0;
let expirySweepRunning = false;
/** Most documents one run notifies; anything left over is picked up by the next hourly run. */
export const EXPIRY_SWEEP_MAX_PER_RUN = 5000;
const EXPIRY_SWEEP_BATCH = 500;

/**
 * The documents that still owe a reminder: due within the horizon and not yet alerted for their current expiry date
 * (expiring ones for the "expires soon" notice, expired ones for the "expired" notice). Documents already alerted are
 * left out by the query itself, so they never use up a run's allowance.
 */
export function pendingExpiryAlertQuery(now, horizon) {
  const expiredBy = new Date(now.getTime() - DAY); // documentExpired: valid through the expiry day
  return {
    'approved.expiryDate': { $lte: horizon },
    $or: [
      { 'approved.expiryDate': { $lte: expiredBy }, $expr: { $ne: ['$alerts.expiredFor', '$approved.expiryDate'] } },
      { 'approved.expiryDate': { $gt: expiredBy }, $expr: { $ne: ['$alerts.expiringFor', '$approved.expiryDate'] } },
    ],
  };
}

/**
 * Once an hour at most: remind riders before an approved document expires (the admin's reminder days) and tell
 * riders and admins when one has expired. Each reminder goes once per expiry date. Only documents still owing a
 * reminder are read, earliest expiry first, in batches; a run stops at EXPIRY_SWEEP_MAX_PER_RUN and the next run
 * carries on with the rest.
 */
export async function sweepRiderDocumentExpiryOnce({ config, notifyRider, notifyAllAdmins, now = new Date(), force = false, maxPerRun = EXPIRY_SWEEP_MAX_PER_RUN } = {}) {
  if (!force && now.getTime() - lastExpirySweep < 60 * 60 * 1000) return { skipped: true };
  if (expirySweepRunning) return { skipped: true };
  lastExpirySweep = now.getTime();
  expirySweepRunning = true;
  try {
    return await runExpirySweep({ config, notifyRider, notifyAllAdmins, now, maxPerRun });
  } finally { expirySweepRunning = false; }
}

async function runExpirySweep({ config, notifyRider, notifyAllAdmins, now, maxPerRun }) {
  const days = config?.compliance?.expiryAlertDays || DEFAULT_EXPIRY_ALERT_DAYS;
  const horizon = new Date(now.getTime() + days * DAY);
  const query = pendingExpiryAlertQuery(now, horizon);
  let expiring = 0, expired = 0, seen = 0, failed = 0;
  // Keyset paging on (expiry date, _id): a document whose save failed is not read again in this run.
  let after = null;
  while (seen < maxPerRun) {
    const page = after ? { $and: [query, { $or: [{ 'approved.expiryDate': { $gt: after.exp } }, { 'approved.expiryDate': after.exp, _id: { $gt: after.id } }] }] } : query;
    const rows = await RiderDocument.find(page).sort({ 'approved.expiryDate': 1, _id: 1 }).limit(Math.min(EXPIRY_SWEEP_BATCH, maxPerRun - seen));
    if (!rows.length) break;
    seen += rows.length;
    after = { exp: rows[rows.length - 1].approved.expiryDate, id: rows[rows.length - 1]._id };
    for (const d of rows) {
      const r = await alertOneDocument(d, { config, notifyRider, notifyAllAdmins, now });
      if (r === 'expired') expired++; else if (r === 'expiring') expiring++; else if (r === 'failed') failed++;
    }
    if (rows.length < EXPIRY_SWEEP_BATCH) break;
  }
  return { expiring, expired, ...(failed ? { failed } : {}) };
}

async function alertOneDocument(d, { config, notifyRider, notifyAllAdmins, now }) {
  const exp = d.approved.expiryDate, name = documentTypeFor(config, d.code)?.name || d.code;
  const sentFor = key => d.alerts?.[key] && new Date(d.alerts[key]).getTime() === new Date(exp).getTime();
  const when = new Date(exp).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
  if (documentExpired(exp, now)) {
    if (sentFor('expiredFor')) return null;
    await notifyRider?.(d.partnerId, { event: 'RIDER_DOCUMENT', title: `${name} expired`, message: `Your ${name} expired on ${when}. Upload the renewed document in Vehicle documents.`, metadata: { documentCode: d.code }, route: '/delivery/vehicle-documents', dedupeKey: `RIDER_DOCUMENT:expired:${d._id}:${exp.toISOString()}` }).catch(() => {});
    await notifyAllAdmins?.({ event: 'RIDER_DOCUMENT', title: 'Rider document expired', message: `A rider's ${name} expired on ${when}.`, metadata: { partnerId: String(d.partnerId), documentCode: d.code }, dedupeKey: `RIDER_DOCUMENT:expired:admin:${d._id}:${exp.toISOString()}` }).catch(() => {});
    d.alerts = { ...(d.alerts?.toObject?.() || d.alerts || {}), expiredFor: exp };
    d.history.push({ action: 'expired_alert', at: now, byType: 'system' });
  } else {
    if (sentFor('expiringFor')) return null;
    await notifyRider?.(d.partnerId, { event: 'RIDER_DOCUMENT', title: `${name} expires soon`, message: `Your ${name} expires on ${when}. Upload the renewed document before then.`, metadata: { documentCode: d.code }, route: '/delivery/vehicle-documents', dedupeKey: `RIDER_DOCUMENT:expiring:${d._id}:${exp.toISOString()}` }).catch(() => {});
    d.alerts = { ...(d.alerts?.toObject?.() || d.alerts || {}), expiringFor: exp };
    d.history.push({ action: 'expiring_alert', at: now, byType: 'system' });
  }
  const kind = documentExpired(exp, now) ? 'expired' : 'expiring';
  try { await d.save(); return kind; } catch { return 'failed'; } // retried next run; the dedupe keys stop a repeat notice
}

/** The sweeper's entry point (orderSweeper.service.js, every minute): runs the expiry check at most hourly. */
export async function sweepRiderDocumentExpiry(now = new Date()) {
  if (now.getTime() - lastExpirySweep < 60 * 60 * 1000) return { skipped: true };
  const [{ default: ParcelPolicy }, { notifyRider, notifyAllAdmins }] = await Promise.all([import('../models/ParcelPolicy.js'), import('./notification.service.js')]);
  const config = (await ParcelPolicy.findById('parcel').select('config').lean())?.config || null;
  return sweepRiderDocumentExpiryOnce({ config, notifyRider, notifyAllAdmins, now });
}
