import mongoose from 'mongoose';
import ReviewLogin from './ReviewLogin.js';
import { httpError } from '../utils/response.js';

/**
 * App store reviewers must always be able to sign in, or the store rejects the app. The accounts in
 * ReviewLogin therefore cannot be deleted, blocked, suspended, moved to the Recycle Bin, lose their
 * role or change their number. This sits on the models, so every admin screen, API and job is covered.
 * ownerField is the field holding the user id: '_id' on User, 'userId' on Seller and DeliveryPartner.
 */
const ROLE = { user: 'buyer', seller: 'seller', delivery: 'delivery' };
const refuse = () => { throw httpError(409, 'This account is protected and cannot be deleted, blocked or changed this way.', { code: 'ACCOUNT_PROTECTED' }); };

const lockedRows = async (filter, session) => (mongoose.connection.readyState === 1
  ? ReviewLogin.find({ isActive: true, ...filter }).select('userId app').session(session || null).lean()
  : []);

const PLAIN_FIELDS = ['isActive', 'isDeleted', 'status', 'phone', 'roles', 'userId'];

/** What an update would change, as { set, unset, pull } limited to the fields that can lock someone out. */
const readUpdate = (update) => {
  const stages = Array.isArray(update) ? update : [update || {}];
  const out = { set: {}, unset: [], pullsRole: false };
  for (const stage of stages) {
    const set = { ...stage, ...(stage.$set || {}) };
    for (const field of PLAIN_FIELDS) if (set[field] !== undefined) out.set[field] = set[field];
    out.unset.push(...(Array.isArray(stage.$unset) ? stage.$unset : Object.keys(stage.$unset || {})).filter((f) => PLAIN_FIELDS.includes(f)));
    if (stage.$pull?.roles || stage.$pullAll?.roles || stage.$pop?.roles) out.pullsRole = true;
  }
  return out;
};

const isHarmful = ({ set, unset, pullsRole }, isUser) => Boolean(
  pullsRole || unset.length || set.isDeleted === true || set.isActive === false || set.phone !== undefined || set.roles !== undefined || set.userId !== undefined
  || (!isUser && set.status !== undefined && set.status !== 'approved'));

export default function reviewAccountLock(schema, { ownerField }) {
  const isUser = ownerField === '_id';

  const guardQuery = async (query, harmless) => {
    const session = query.getOptions().session;
    const rows = await lockedRows({}, session);
    if (!rows.length) return;
    const hit = await query.model.find({ $and: [query.getFilter(), { [ownerField]: { $in: rows.map((r) => r.userId) } }] })
      .setOptions({ session }).select(isUser ? '_id phone' : ownerField).lean();
    if (hit.some((doc) => !harmless?.(doc, rows.filter((r) => String(r.userId) === String(doc[ownerField]))))) refuse();
  };

  schema.pre(['deleteOne', 'deleteMany', 'findOneAndDelete', 'findOneAndReplace', 'replaceOne'], { query: true, document: false }, async function guardDelete() {
    await guardQuery(this);
  });

  schema.pre(['updateOne', 'updateMany', 'findOneAndUpdate'], { query: true, document: false }, async function guardUpdate() {
    const change = readUpdate(this.getUpdate());
    if (!isHarmful(change, isUser)) return;
    await guardQuery(this, (doc, rows) => {
      const { set, unset, pullsRole } = change;
      // Writing the same number, or a role list that keeps the needed role, is not a problem.
      const samePhone = set.phone === undefined || !isUser || set.phone === doc.phone;
      const keepsRole = set.roles === undefined || rows.every((r) => [].concat(set.roles).includes(ROLE[r.app]));
      const sameOwner = set.userId === undefined || String(set.userId) === String(doc.userId);
      const statusOk = isUser || set.status === undefined || set.status === 'approved';
      return !pullsRole && !unset.length && set.isDeleted !== true && set.isActive !== false && samePhone && keepsRole && sameOwner && statusOk;
    });
  });

  schema.pre('deleteOne', { document: true, query: false }, async function guardDocumentDelete() {
    if ((await lockedRows({ userId: this[ownerField] }, this.$session())).length) refuse();
  });

  schema.pre('save', async function guardSave() {
    if (this.isNew || !PLAIN_FIELDS.some((field) => schema.path(field) && this.isModified(field))) return;
    const lost = (this.isModified('isDeleted') && this.isDeleted) || (this.isModified('isActive') && this.isActive === false)
      || (isUser && (this.isModified('phone') || this.isModified('roles'))) || (!isUser && ((this.isModified('status') && this.status !== 'approved') || this.isModified('userId')));
    if (!lost) return;
    const rows = await lockedRows({ userId: this[ownerField] }, this.$session());
    const onlyRoles = isUser && this.isModified('roles') && !this.isModified('phone') && !this.isDeleted && this.isActive !== false;
    if (rows.length && !(onlyRoles && rows.every((r) => this.roles.includes(ROLE[r.app])))) refuse();
  });
}
