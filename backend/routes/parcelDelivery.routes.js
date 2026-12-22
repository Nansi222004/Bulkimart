import express from 'express';
import mongoose from 'mongoose';
import rateLimit from 'express-rate-limit';
import { protect, requireAdmin, requireCustomerSession } from '../middlewares/auth.middleware.js';
import { asyncHandler as wrap } from '../middlewares/error.middleware.js';
import Partner from '../models/DeliveryPartner.js';
import { productionParcel, requireParcel, failParcel, parcelPermission } from '../services/parcelPolicy.service.js';
import * as c from '../controllers/parcelDelivery.controller.js';
import * as vc from '../controllers/vehicleCatalog.controller.js';
import * as bt from '../controllers/parcelBookingTypes.controller.js';
import { uploadCatalogFile } from '../middlewares/upload.middleware.js';
const privacy=(_req,res,next)=>{res.set('Cache-Control','private, no-store');next();};
const mutation=(req,_res,next)=>{if(req.method!=='GET' && productionParcel()) failParcel('Production parcel mutations are release-blocked',503);next();};
// A POST with no body at all (the rider app's "UPI QR" button sends none) is an empty object, not an error;
// a body that is present but not a JSON object is still refused.
const body=(req,_res,next)=>{if(req.method==='POST' && !req.is('multipart/form-data')){const empty=req.body===undefined && !req.headers['content-length'] && !req.headers['transfer-encoding'];if(empty) req.body={};else if(!req.body || Array.isArray(req.body) || typeof req.body!=='object') failParcel('Object request body required');}next();};
const mode=value=>(req,_res,next)=>{req.parcelMode=value;next();};
const permission=key=>(req,_res,next)=>{parcelPermission(req,key);next();};
const feature=key=>(_req,_res,next)=>{requireParcel(key);next();};
const limiter=()=>rateLimit({windowMs:60000,limit:100,standardHeaders:true,legacyHeaders:false});
const errors=(err,_req,_res,next)=>{if(err.name==='VersionError' || err.code===11000){err.status=409;err.message='State changed; refresh and retry using the same request key';}next(err);};
const setup=r=>{r.use(privacy,limiter(),mutation,body);r.param('id',(req,_res,next,id)=>{if(!mongoose.isValidObjectId(id)) failParcel('Invalid booking ID');next();});};
export const customerParcelRouter=express.Router(); setup(customerParcelRouter);
customerParcelRouter.get('/capabilities',c.capabilities);
customerParcelRouter.get('/catalogue',wrap(c.catalogue));
customerParcelRouter.use(protect,requireCustomerSession,(req,_res,next)=>{if(req.tokenRole==='delivery') failParcel('Customer portal session required',403);next();},mode('customer'));
customerParcelRouter.post('/quotes',wrap(c.quote));
// A photo or PDF for a "file" booking question (stored privately on our server; the booking sends back its reference).
customerParcelRouter.post('/field-files',uploadCatalogFile,wrap(c.uploadFieldFile));
customerParcelRouter.post('/bookings',wrap(c.book));
customerParcelRouter.get('/bookings',wrap(c.list));
customerParcelRouter.get('/bookings/:id',wrap(c.detail));
customerParcelRouter.post('/bookings/:id/cancellation',wrap(c.cancel));
customerParcelRouter.post('/bookings/:id/boost',wrap(c.boost));
customerParcelRouter.post('/bookings/:id/rating',wrap(c.rate));
// Waiting, parking and cancellation charges: decide a parking charge, see and pay what is owed from earlier parcels.
customerParcelRouter.post('/bookings/:id/charges/:chargeId',wrap(c.decideCharge));
customerParcelRouter.get('/dues',wrap(c.dues));
customerParcelRouter.post('/dues/pay',wrap(c.payDues));
customerParcelRouter.post('/bookings/:id/payment',wrap(c.pay));
customerParcelRouter.post('/payments/verify',wrap(c.verify));
customerParcelRouter.post('/bookings/:id/payment-status',wrap(c.paymentStatus));
customerParcelRouter.use(errors);
export const driverParcelRouter=express.Router(); setup(driverParcelRouter);
driverParcelRouter.use(protect,feature('fulfilment'),wrap(async(req,_res,next)=>{
  if(req.userType!=='user' || req.tokenRole && req.tokenRole!=='delivery' || !req.user.roles?.includes('delivery')) failParcel('Delivery session required',403);
  const p=await Partner.findOne({userId:req.user._id,status:'approved'}); if(!p) failParcel('Approved driver required',403);
  req.parcelPartner=p; next();
}),mode('driver'));
driverParcelRouter.get('/bookings',wrap(c.list)); driverParcelRouter.get('/bookings/:id',wrap(c.detail));
driverParcelRouter.post('/bookings/:id/offer',wrap(c.respond)); driverParcelRouter.post('/bookings/:id/location',wrap(c.riderLocation)); driverParcelRouter.post('/bookings/:id/actions',wrap(c.driverAction));
driverParcelRouter.post('/bookings/:id/upi-qr',wrap(c.upiQr)); driverParcelRouter.get('/bookings/:id/upi-qr',wrap(c.upiQrStatus));
driverParcelRouter.use(errors);
export const adminParcelRouter=express.Router(); setup(adminParcelRouter);
adminParcelRouter.use(protect,requireAdmin,permission('manage_orders'),mode('admin'));
adminParcelRouter.get('/bookings',wrap(c.list)); adminParcelRouter.get('/bookings/:id',wrap(c.detail));
adminParcelRouter.get('/bookings/:id/candidates',wrap(c.candidates)); adminParcelRouter.post('/bookings/:id/assign',wrap(c.assign));
adminParcelRouter.post('/bookings/:id/actions',wrap(c.adminAction));
// Riders' parcel cancellations: strikes to confirm or waive, suspensions to lift.
adminParcelRouter.get('/rider-cancellations',wrap(c.riderCancellations));
adminParcelRouter.post('/riders/:partnerId/cancellations',wrap(c.decideRiderCancellation));
// Strict checks for a suspicious rider: pickup + delivery codes and a delivery photo on every parcel.
adminParcelRouter.get('/riders/:partnerId/strict-checks',wrap(c.riderStrictChecks));
adminParcelRouter.post('/riders/:partnerId/strict-checks',wrap(c.setRiderStrict));
adminParcelRouter.get('/policy',permission('manage_finance'),wrap(c.policies)); adminParcelRouter.post('/policy',permission('manage_finance'),wrap(c.savePolicy));
// Dynamic vehicle management: vehicle categories and rider vehicle types as records, with versions, approval and Recycle Bin.
const fin=permission('manage_finance');
adminParcelRouter.get('/policy/history',fin,wrap(vc.history)); adminParcelRouter.get('/policy/history/:version',fin,wrap(vc.historyVersion)); adminParcelRouter.post('/policy/history/:version/restore',fin,wrap(vc.restorePolicyVersion));
adminParcelRouter.get('/vehicle-catalog',fin,wrap(vc.state));
adminParcelRouter.post('/vehicle-catalog/switch',fin,wrap(vc.switchOn)); adminParcelRouter.post('/vehicle-catalog/switch-back',fin,wrap(vc.switchOff));
adminParcelRouter.post('/vehicle-catalog/compliance-blocking',fin,wrap(vc.blocking));
adminParcelRouter.post('/vehicle-catalog/:kind',fin,wrap(vc.create)); adminParcelRouter.post('/vehicle-catalog/:kind/order',fin,wrap(vc.reorder));
adminParcelRouter.put('/vehicle-catalog/:kind/:code',fin,wrap(vc.update)); adminParcelRouter.delete('/vehicle-catalog/:kind/:code',fin,wrap(vc.remove));
adminParcelRouter.post('/vehicle-catalog/:kind/:code/archive',fin,wrap(vc.archive));
adminParcelRouter.get('/vehicle-catalog/:kind/:code/versions',fin,wrap(vc.versions));
adminParcelRouter.get('/vehicle-catalog/:kind/:code/versions/:version',fin,wrap(vc.preview));
adminParcelRouter.post('/vehicle-catalog/:kind/:code/versions/:version/restore',fin,wrap(vc.restoreVersion));
// Booking types (Send Parcel, Home Shifting …) and the service name, on the same parcel flow (docs/BOOKING_TYPES_FLOW.md).
adminParcelRouter.get('/booking-types',fin,wrap(bt.state));
adminParcelRouter.post('/booking-types/service',fin,wrap(bt.service));
adminParcelRouter.post('/booking-types/order',fin,wrap(bt.reorder));
adminParcelRouter.post('/booking-types',fin,wrap(bt.create));
adminParcelRouter.put('/booking-types/:code',fin,wrap(bt.update)); adminParcelRouter.delete('/booking-types/:code',fin,wrap(bt.remove));
adminParcelRouter.post('/booking-types/:code/status',fin,wrap(bt.status));
adminParcelRouter.get('/booking-types/:code/versions',fin,wrap(bt.versions));
adminParcelRouter.post('/booking-types/:code/versions/:version/restore',fin,wrap(bt.restoreVersion));
adminParcelRouter.post('/bookings/:id/refund',permission('manage_finance'),wrap(c.refund));
adminParcelRouter.post('/bookings/:id/recover-payment',permission('manage_finance'),wrap(c.recover));
adminParcelRouter.use(errors);
