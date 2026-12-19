import React, {useState} from 'react';
import DeliveryPartnerRating from '../../modules/User/components/DeliveryPartnerRating';
import {parcelMoney} from './parcelApi';
import {parcelCategoryText, parcelWeightText} from './parcelJourney';
import ParcelBookingAnswers from './ParcelBookingAnswers';

// "We're arranging your pickup": how long it has waited and when it is cancelled automatically if still unassigned.
export function adminQueueText(b) {
  const q = b.adminQueue;
  if (!q?.cancelAt) return 'Our team is helping find an available delivery partner. You don’t need to book again.';
  const at = new Date(q.cancelAt), now = new Date();
  const waited = Math.max(1, Math.round((now.getTime() - new Date(q.since).getTime()) / 60000));
  // The sweep runs shortly after the deadline; until then don't quote a time that has already passed.
  if (at <= now) return `Still looking for a delivery partner (waiting ${waited} min). No partner was assigned in time, so this booking is being cancelled and any payment refunded to your Bulkimart wallet.`;
  // The wait can be up to 24 hours, so name the day when it isn't today.
  const sameDay = at.toDateString() === now.toDateString();
  const when = at.toLocaleString('en-IN', { hour: 'numeric', minute: '2-digit', ...(sameDay ? {} : { day: 'numeric', month: 'short' }) });
  return `Still looking for a delivery partner (waiting ${waited} min). If none is assigned by ${when}, we’ll cancel this booking and refund any payment to your Bulkimart wallet. ${b.boost?.allowed ? 'You can add to the fare to reach more partners, or cancel any time.' : 'You can cancel any time.'}`;
}
export const parcelCustomerStatus = status => ({
  payment_pending:'Complete your payment',payment_failed:'Payment needs attention',
  searching_for_driver:'Finding your delivery partner',needs_admin_assignment:'We’re arranging your pickup',
  driver_assigned:'Your delivery partner is assigned',driver_arriving:'Your partner is on the way',
  arrived_at_pickup:'Your partner has arrived',picked_up:'Your parcel has been collected',in_transit:'Your parcel is on the way',
  arrived_at_dropoff:'Your parcel has arrived',delivered:'Parcel delivered',cancellation_review:'Cancellation is being reviewed',
  cancelled:'Booking cancelled',delivery_failed:'Your delivery needs assistance',
}[status] || 'Parcel delivery update');
const vehicleLabel={bicycle:'Bicycle',bike:'Bike',auto:'Auto',car:'Car',van:'Van',truck:'Mini truck'};
// Contact options are present only while the delivery is under way; the server omits them otherwise.
export function ParcelPartnerCard({partner:p,active}) {
  const vehicle=[vehicleLabel[p.vehicleType],p.vehicleNo].filter(Boolean).join(' · ');
  return <section className="parcel-card parcel-partner-card" aria-label="Your delivery partner">
    <span className="parcel-partner-avatar" aria-hidden="true">{p.avatar?<img src={p.avatar} alt=""/>:(p.name||'D').trim().charAt(0).toUpperCase()}</span>
    <div className="parcel-partner-info"><small>{active?'Your delivery partner':'Delivered by'}</small><strong>{p.name}</strong>{(vehicle||p.rating>0)&&<span>{vehicle}{vehicle&&p.rating>0?' · ':''}{p.rating>0?`★ ${Number(p.rating).toFixed(1)}`:''}</span>}</div>
    {p.phone&&<a className="parcel-partner-call" href={'tel:'+p.phone} aria-label={`Call ${p.name}`}>Call</a>}
  </section>;
}
export default function ParcelCustomerStatus({booking:b,justBooked}) {
  const [ratedStars,setRatedStars]=useState(null);
  const unpaid=b.paymentMethod==='online'&&['payment_pending','payment_failed'].includes(b.status);
  const searching=!unpaid&&['searching_for_driver','needs_admin_assignment'].includes(b.status);
  return <>
    <section className={'parcel-card parcel-customer-status'+(searching?' searching':'')}>
      <div className="parcel-status-symbol" aria-hidden="true">{unpaid?'₹':b.status==='delivered'?'✓':searching?'⌕':'▣'}</div>
      <h2>{searching?'Searching for drivers nearby…':parcelCustomerStatus(b.status)}</h2>
      {searching&&<div className="parcel-search-progress" role="progressbar" aria-label="Finding a delivery partner"><span/><span/><span/></div>}
      <p>{unpaid?'Finish payment securely with Razorpay to confirm your booking.':b.status==='cancellation_review'?'Your cancellation request is awaiting admin approval. Any eligible payment refund is processed after approval.':b.status==='searching_for_driver'?'Your request is with nearby delivery partners. We’ll update you when someone accepts.':b.status==='needs_admin_assignment'?adminQueueText(b):b.status==='delivered'?'Your parcel has reached its destination.':'Follow your pickup and delivery updates here.'}</p>
      {justBooked&&!unpaid&&<p role="status" className="parcel-notice">Booking received. {b.paymentMethod==='online'?'Payment successful.':'Your pickup request is confirmed.'}</p>}
      <div className="parcel-payment-receipt"><strong>{parcelMoney(b.feePaise)}</strong><span>{b.paidByUpiQr?'Paid by UPI':b.paymentStatus==='paid'?'Paid online':b.paymentMethod==='pay_driver'?`Cash at ${b.cashCollectionPoint==='pickup'?'pickup':'delivery'}`:'Online payment'}{b.boost?.boostedPaise>0?` · includes ${parcelMoney(b.boost.boostedPaise)} you added`:''}</span></div>
      {b.pickupCode&&<p className="parcel-notice">Pickup code: <strong>{b.pickupCode}</strong>. Share only when your partner arrives.</p>}
      {b.deliveryCode&&<p className="parcel-notice">Delivery code: <strong>{b.deliveryCode}</strong>. Share only when your parcel arrives.</p>}
      {b.refund?.toWallet?<p className="parcel-notice parcel-refund-wallet" role="status"><strong>{parcelMoney(b.refund.refundedPaise)}</strong> refunded to your Bulkimart wallet. <a href="/account?section=wallet">View Bulkimart Wallet</a></p>
        :b.refund?.status==='confirmed'?<p className="parcel-notice" role="status">{parcelMoney(b.refund.refundedPaise)} refunded to your original payment method.</p>
        :b.refund?.status&&b.refund.status!=='none'?<p>Your refund is being processed.</p>
        :b.status==='cancelled'&&b.paymentMethod==='pay_driver'&&['collected_unreconciled'].includes(b.cash?.status)?<p>The cash you paid is awaiting deposit confirmation and refund review.</p>
        :b.status==='cancelled'&&b.paymentStatus==='paid'?<p>Your payment refund is awaiting review. Its status will appear here once processed.</p>:null}
      <details className="parcel-booking-reference"><summary>Booking details</summary><p>{b.reference}</p><p>{b.service?.name||'Doorstep delivery'}{b.route?.distanceMetres>0?` · ${(b.route.distanceMetres/1000).toFixed(2)} km`:''}</p></details>
    </section>
    {b.partner&&<ParcelPartnerCard partner={b.partner} active={!!b.partner.phone}/>}
    {/* Rate the rider once the parcel is delivered (one rating per parcel; the server enforces it). */}
    {b.partner&&b.status==='delivered'&&<DeliveryPartnerRating ratePath={`/api/parcel-delivery/bookings/${b._id}/rating`} riderName={b.partner.name}
      deliveryRating={{eligible:true,rating:ratedStars||b.customerRating?.rating}} onRated={setRatedStars}/>}
    <section className="parcel-card parcel-trip-addresses"><div className="parcel-trip-stops">{[['pickup',b.details.pickup],['dropoff',b.details.dropoff]].map(([kind,a])=><div key={kind} className={'parcel-stop '+kind}><span className="parcel-stop-dot" aria-hidden="true"/><div><strong>{[a.name,a.phone].filter(Boolean).join(' · ')||(kind==='pickup'?'Pickup':'Deliver to')}</strong><small>{a.address}</small></div></div>)}</div>
      {b.service?.name&&<p className="parcel-trip-goods">{[b.service.name,parcelCategoryText(b.details),parcelWeightText(b.details),b.details.packages>1?`${b.details.packages} packages`:''].filter(Boolean).join(' · ')}</p>}
      <ParcelBookingAnswers title="Your requests" fields={b.details.bookingFields} charges={b.extras}/></section>
    <section className="parcel-card parcel-pay-card"><span className="parcel-pay-icon" aria-hidden="true">₹</span><div><strong>{b.paidByUpiQr?'UPI (QR)':b.paymentMethod==='pay_driver'?'Cash':'Online'}</strong><small>Payment method</small></div><strong>{parcelMoney(b.feePaise)}</strong></section>
  </>;
}
