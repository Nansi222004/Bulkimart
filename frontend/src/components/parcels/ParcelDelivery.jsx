import React,{useContext,useEffect,useRef,useState} from 'react';
import { useFeedback } from '../../components/feedback/FeedbackProvider';
import {CustomerSessionContext} from '../../utils/customerSession';
import { parcelRequest as request,parcelMoney as money,parcelHeaders } from './parcelApi';
import { apiUrl } from '../../utils/api';
import { boundedFetch } from '../../utils/portalRequests';
import { openRazorpayCheckout } from '../../utils/razorpayCheckout';
import './parcels.css';
import { parcelBookingEnabled, parcelBookingReady } from './parcelAvailability';
import ParcelLocationPicker from './ParcelLocationPicker';
import ParcelBookingFlow, { ParcelSheet, ParcelVehicleIcon, parcelRupees } from './ParcelBookingFlow';
import { bookAgainDraft } from './parcelJourney';
import { loadParcelCatalogue, savedParcelCatalogue, parcelServiceName } from './parcelCatalogue';
import { Share2, Headset } from 'lucide-react';
import ParcelCustomerCharges from './ParcelCustomerCharges';
import { formatDateTime } from '../../utils/dateFormat';
export const PARCEL_CANCEL_REASONS = ['Driver was not allocated', 'Changed my mind', 'My reason is not listed'];
const statusChip = s => s === 'delivered' ? ['done', 'Completed'] : s === 'cancelled' ? ['cancelled', 'Cancelled'] : s === 'cancellation_review' ? ['review', 'Cancellation requested'] : ['active', parcelCustomerStatus(s)];
const parcelDate = d => d ? formatDateTime(d) : '';
/** One booking in Orders: vehicle, time, fare, both stops, status and Book Again. */
export function ParcelOrderCard({ booking: b, onOpen, onBookAgain }) {
  const [tone, label] = statusChip(b.status);
  const stop = (kind, a) => a && <div className={'parcel-stop ' + kind}><span className="parcel-stop-dot" aria-hidden="true"/><div><strong>{[a.name, a.phone].filter(Boolean).join(' · ')}</strong><small>{a.address}</small></div></div>;
  return <article className="parcel-order-card">
    <button type="button" className="parcel-order-head" onClick={onOpen} aria-label={`Open ${b.reference}`}><ParcelVehicleIcon icon={b.service?.icon} size={30}/><span><strong>{b.service?.name || 'Parcel delivery'}</strong><small>{parcelDate(b.createdAt)}</small></span><strong className="parcel-order-fare">{parcelRupees(b.feePaise)} ›</strong></button>
    <div className="parcel-trip-stops">{stop('pickup', b.details?.pickup)}{stop('dropoff', b.details?.dropoff)}</div>
    <div className="parcel-order-foot"><span className={'parcel-status-chip ' + tone}>{label}</span>{onBookAgain && b.details?.pickup && b.details?.dropoff && <button type="button" className="parcel-primary parcel-book-again" onClick={onBookAgain}>Book Again</button>}</div>
  </article>;
}
import ParcelMap, { latestRiderPoint } from './ParcelMap';
import ParcelCustomerStatus,{parcelCustomerStatus} from './ParcelCustomerStatus';
import {socket} from '../../utils/socket';
export function ParcelCustomerEntry() {
  const session=useContext(CustomerSessionContext);
  return session?.verified?<ParcelDelivery/>:<section className="parcel-workspace customer-service-page"><section className="parcel-card customer-service-state">{parcelServiceName()==='Parcel'?<><h2>Sign in to send a parcel</h2><p>Sign in to book a parcel or view your private delivery history.</p></>:<><h2>Sign in to book {parcelServiceName()}</h2><p>Sign in to book or view your private booking history.</p></>}<a className="customer-service-action" href="/account" onClick={()=>{try{sessionStorage.setItem('bulkimart:parcel-return',window.location.pathname);}catch{}}}>Sign in to Bulkimart</a></section></section>;
}
export function ParcelDiscovery({driver=false}) {
  const [enabled,setEnabled]=useState(false);
  useEffect(()=>{const c=new AbortController();request('customer','/capabilities',{signal:c.signal}).then(b=>{if(!c.signal.aborted)setEnabled(b.data?.[driver?'fulfilment':'catalogue']===true && !b.data.productionBlocked);}).catch(()=>{});return()=>c.abort();},[driver]);
  return enabled?<a className="parcel-discovery" href={driver?'/delivery/parcels':'/parcel-delivery'}>{driver?'Parcel Deliveries':'Send a Parcel'}<span>{driver?'Offers and assigned parcel tasks':'Book a pickup and delivery for your own parcel'}</span></a>:null;
}
export function ParcelAddress({prefix,title,addresses,onLocationChange}) {
  const [value,setValue]=useState({address:'',name:'',phone:'',pincode:'',lat:'',lng:''}),[savedId,setSavedId]=useState('');
  const update=next=>{setValue(next);onLocationChange?.();};
  return <fieldset><legend>{title}</legend>{addresses.length>0&&<label>Saved address<select value={savedId} onChange={e=>{
    setSavedId(e.target.value);const a=addresses.find(x=>x._id===e.target.value);
    update(a?{address:[a.line1,a.line2,a.city,a.state].filter(Boolean).join(', '),name:a.name||'',phone:a.phone||'',pincode:a.pincode||'',lat:a.lat??'',lng:a.lng??''}:{address:'',name:'',phone:'',pincode:'',lat:'',lng:''});
  }}><option value="">Enter a new address</option>{addresses.map(a=><option key={a._id} value={a._id}>{a.label||a.name}: {a.line1}</option>)}</select></label>}
    <ParcelLocationPicker key={savedId} value={value} onChange={update} initialQuery={value.address}/>
    {['address','name','phone','pincode'].map(k=><label key={k}>{({address:'Street address, city and state',name:'Contact name',phone:'Contact phone',pincode:'Pincode'})[k]}<input required name={prefix+'.'+k} value={value[k]} type={k==='phone'?'tel':'text'} inputMode={k==='pincode'?'numeric':undefined} pattern={k==='pincode'?'[0-9]{6}':undefined} maxLength={k==='address'?500:k==='name'?100:k==='pincode'?6:20} onChange={e=>update({...value,[k]:e.target.value})}/></label>)}
    <input type="hidden" name={prefix+'.lat'} value={value.lat}/><input type="hidden" name={prefix+'.lng'} value={value.lng}/>
    <small>Search the location or use your current location, then add the house number and contact details.</small>
  </fieldset>;
}
export default function ParcelDelivery() {
  const dialog = useFeedback();
  const session = useContext(CustomerSessionContext);
  const [justBooked, setJustBooked] = useState(false);
  const [checkoutActive,setCheckoutActive]=useState(false);
  const [path,setPath]=useState(window.location.pathname),[bookingType,setBookingType]=useState(()=>new URLSearchParams(window.location.search).get('type')||''),[flags,setFlags]=useState({}),[policy,setPolicy]=useState(null),[addresses,setAddresses]=useState([]),[booking,setBooking]=useState(null),[rows,setRows]=useState([]),[page,setPage]=useState(1),[meta,setMeta]=useState({}),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[revision,refresh]=useState(0);
  const lock=useRef(false),paymentKey=useRef(crypto.randomUUID());
  const [cancelOpen,setCancelOpen]=useState(false),[cancelChoice,setCancelChoice]=useState(''),[cancelComment,setCancelComment]=useState(''),[cancelResult,setCancelResult]=useState('');
  const routePath=path.replace(/\/$/,'');
  const track=/^\/parcel-delivery\/track\/([a-f\d]{24})$/i.exec(routePath)?.[1],history=routePath==='/parcel-delivery/history';
  const invalid=!track&&!history&&!['/parcel-delivery','/parcel-delivery/book'].includes(routePath);
  const readKey=routePath+':'+(history?page:1);
  const [readError,setReadError]=useState(''),[loadedKey,setLoadedKey]=useState(''),[addressRev,setAddressRev]=useState(0);
  const nav=p=>{window.history.pushState(null,'',p);setPath(p);};
  const trackingBusy=useRef(false);trackingBusy.current=busy||checkoutActive;
  // Tracking and history stay live: every parcel update, a 10s poll, and whenever the app returns to the foreground or reconnects.
  useEffect(()=>{
    if(!track&&!history)return;
    const update=()=>{if(!trackingBusy.current&&document.visibilityState!=='hidden')refresh(x=>x+1);};
    const notification=n=>{if(n?.event==='PARCEL_UPDATED'&&(history||String(n.metadata?.parcelDeliveryId)===track))update();};
    const visible=()=>{if(document.visibilityState==='visible')update();};
    socket.on('notification_new',notification);socket.on('connect',update);
    document.addEventListener?.('visibilitychange',visible);window.addEventListener('focus',update);window.addEventListener('online',update);
    const timer=setInterval(update,10000);
    return()=>{clearInterval(timer);socket.off('notification_new',notification);socket.off('connect',update);document.removeEventListener?.('visibilitychange',visible);window.removeEventListener('focus',update);window.removeEventListener('online',update);};
  },[track,history]);
  // The rider's live position, pushed by the server as the rider moves (between the 10 s refreshes).
  const [riderLive,setRiderLive]=useState(null);
  useEffect(()=>{
    setRiderLive(null);
    if(!track)return undefined;
    const move=p=>{if(String(p?.parcelDeliveryId)===track&&Number.isFinite(p.lat)&&Number.isFinite(p.lng))setRiderLive({lat:p.lat,lng:p.lng,updatedAt:p.at});};
    socket.on('parcel_location_update',move);
    return()=>socket.off('parcel_location_update',move);
  },[track]);
  useEffect(()=>{const f=()=>setPath(window.location.pathname);window.addEventListener('popstate',f);window.addEventListener('app:locationchange',f);return()=>{window.removeEventListener('popstate',f);window.removeEventListener('app:locationchange',f);};},[]);
  useEffect(()=>{
    // A background refresh of an already-loaded tracking or history page keeps the content on screen.
    const c=new AbortController();
    // Booking: the vehicles and rules saved from the last visit show at once; a fresh copy follows.
    const saved=!track&&!history?savedParcelCatalogue(bookingType):null;
    setLoading(track||history?loadedKey!==readKey:!saved);setReadError('');setError('');
    if(invalid){setLoading(false);return()=>c.abort();}
    async function load(){
      if(track||history){
        const b=await request('customer',track?'/bookings/'+track:'/bookings?page='+page,{signal:c.signal});
        if(c.signal.aborted)return;
        if(track){
          if(!b.data) {setBooking(null);}
          else if(!b.data.details?.pickup||!b.data.details?.dropoff||!b.data.cash||!b.data.refund||!Array.isArray(b.data.history)) throw new Error('Invalid tracking response');
          else setBooking(b.data);
        } else {
          if(!Array.isArray(b.data)||!b.meta)throw new Error('Invalid history response');
          setRows(b.data);setMeta(b.meta);
        }
      } else {
        if(saved){setFlags(saved.flags);setPolicy(saved.policy);}
        // Both requests at once, shared with the Services page's load; prices and checks stay server-side.
        try{
          const fresh=await loadParcelCatalogue(bookingType);
          if(c.signal.aborted)return;
          setFlags(fresh.flags);setPolicy(fresh.policy);
        }catch(e){if(!saved)throw e;/* offline: keep the saved copy; quotes still ask the server */}
      }
      setLoadedKey(readKey);
    }
    load().catch(e=>{if(!c.signal.aborted)setReadError(e.message);}).finally(()=>{if(!c.signal.aborted)setLoading(false);});
    return()=>c.abort();
  },[readKey,invalid,revision,bookingType]);
  useEffect(()=>{const c=new AbortController();boundedFetch(apiUrl('/api/users/addresses'),{headers:parcelHeaders('customer'),signal:c.signal}).then(r=>r.json()).then(b=>{if(!c.signal.aborted)setAddresses(Array.isArray(b.data)?b.data:[]);}).catch(()=>{});return()=>c.abort();},[addressRev]);
  // ?type=<code>: the booking type chosen on the Services page (Home Shifting …); blank = Send Parcel.
  const chooseBookingType=code=>{const u=new URL(window.location.href);if(code)u.searchParams.set('type',code);else u.searchParams.delete('type');u.searchParams.delete('vehicle');window.history.replaceState(window.history.state,'',u.pathname+u.search);setBookingType(code||'');};
  const run=async fn=>{if(lock.current)return;lock.current=true;setBusy(true);setError('');setNotice('');try{await fn();}catch(e){setError(e.message);}finally{setBusy(false);lock.current=false;}};
  // Fare boost. Cash bookings add it to the cash due; online bookings pay it from the Bulkimart
  // wallet, and if the balance is short the shortfall can be added with Razorpay first. One request
  // key per tap, so a retry after the top-up never boosts twice.
  const boostFare=async(b,amountPaise)=>{
    const wallet=b.boost?.funding==='wallet';
    if(!await dialog.ask({title:`Add ${money(amountPaise)} to the fare?`,message:`Your new fare will be ${money(b.feePaise+amountPaise)}${wallet?'. The extra amount is paid from your Bulkimart wallet.':', paid in cash.'}`,confirmLabel:'Add to fare'}))return;
    run(async()=>{
      const body=JSON.stringify({amountPaise,version:b.version,key:crypto.randomUUID()});
      const send=()=>request('customer',`/bookings/${b._id}/boost`,{method:'POST',body});
      try{await send();}
      catch(e){
        if(e.meta?.code!=='WALLET_BALANCE_SHORT')throw e;
        const rupees=Math.max(1,Math.ceil(e.meta.shortPaise/100));
        if(!await dialog.ask({title:`Add ₹${rupees} to your wallet?`,message:`${e.message} Pay ₹${rupees} with Razorpay now to add it to your Bulkimart wallet.`,confirmLabel:'Add money'}))return;
        const headers={...parcelHeaders('customer'),'Content-Type':'application/json'};
        const r=await boundedFetch(apiUrl('/api/wallet/topup/initiate'),{method:'POST',headers,body:JSON.stringify({amount:rupees})});
        const topup=await r.json().catch(()=>({}));
        if(!r.ok||!topup.success)throw new Error(topup.message||'Could not start the wallet payment. Your fare was not changed.');
        const result=await openRazorpayCheckout(topup.data,headers);
        if(!(result.ok&&result.verified))throw new Error(result.message||'The wallet payment was not completed. Your fare was not changed.');
        await send();
      }
      setNotice(`${money(amountPaise)} added. Nearby delivery partners have been notified of the new fare.`);
      refresh(x=>x+1);
    });
  };
  const payOnline=b=>run(async()=>{
    setCheckoutActive(true);
    try {
      const c=await request('customer',`/bookings/${b._id}/payment`,{method:'POST',headers:{'Idempotency-Key':paymentKey.current},body:JSON.stringify({policyVersion:b.policyVersion,acceptTerms:true})});
      // Checkout is opening: a later try is a new attempt (the server refuses the key of one that failed).
      // A request that never got this far keeps its key, so retrying it cannot start a second payment.
      paymentKey.current=crypto.randomUUID();
      const result=await openRazorpayCheckout(c.data,parcelHeaders('customer'));
      if(result.ok){setJustBooked(b._id);setBooking(previous=>previous?._id===b._id?{...previous,paymentStatus:'paid',status:result.bookingStatus||'searching_for_driver'}:previous);}
      setNotice(result.ok?'Payment successful. We’re arranging your pickup.':result.cancelled?'Payment was not completed. You can continue when you’re ready.':result.message);refresh(x=>x+1);
    } finally {setCheckoutActive(false);}
  });
  const action=(suffix,data)=>run(async()=>{await request('customer',`/bookings/${track}/${suffix}`,{method:'POST',body:JSON.stringify(data)});refresh(x=>x+1);});
  // Cancel Trip: before a partner accepts this cancels at once; afterwards our team reviews it.
  const submitCancel=()=>run(async()=>{
    const comment=cancelComment.trim();
    const reason=cancelChoice==='My reason is not listed'?(comment||cancelChoice):cancelChoice+(comment?': '+comment:'');
    // After the partner reached the pickup point a cancellation charge applies: the sender agrees to the
    // amount first, and the server re-checks it (it can have grown by a waiting minute meanwhile).
    const send=acceptChargePaise=>request('customer',`/bookings/${track}/cancellation`,{method:'POST',body:JSON.stringify({version:booking.version,reason:reason.slice(0,500),...(acceptChargePaise?{acceptChargePaise}:{})})});
    let r;
    try{r=await send(booking.charges?.cancelCharge?.totalPaise);}
    catch(e){
      if(e.meta?.code!=='PARCEL_CANCEL_CHARGE')throw e;
      const parts=[e.meta.dryRunPaise>0&&`${money(e.meta.dryRunPaise)} cancellation fee`,e.meta.waitingPaise>0&&`${money(e.meta.waitingPaise)} waiting charge`].filter(Boolean).join(' + ');
      if(!await dialog.ask({title:`Cancel for ${money(e.meta.chargePaise)}?`,message:`Your delivery partner has already reached the pickup point, so a charge applies${parts?` (${parts})`:''}. ${booking.paymentMethod==='online'?'It is kept from your refund.':'It is taken from your Bulkimart wallet, or added to your next booking.'}`,confirmLabel:'Cancel and pay',cancelLabel:'Keep booking'}))return;
      r=await send(e.meta.chargePaise);
    }
    setCancelOpen(false);setCancelChoice('');setCancelComment('');
    if(r.data)setBooking(previous=>previous?._id===r.data._id?{...previous,...r.data}:previous);
    setCancelResult(r.data?.status==='cancelled'?'cancelled':'review');refresh(x=>x+1);
  });
  const decideCharge=(item,decision)=>run(async()=>{
    if(decision==='decline'&&!await dialog.ask({title:'Decline this parking charge?',message:`Our team will check the receipt for the ${money(item.amountPaise)} parking charge and decide.`,confirmLabel:'Decline'}))return;
    const r=await request('customer',`/bookings/${track}/charges/${item.id}`,{method:'POST',body:JSON.stringify({version:booking.version,decision})});
    if(r.data)setBooking(previous=>previous?._id===r.data._id?{...previous,...r.data}:previous);
    setNotice(decision==='approve'?'Parking charge approved.':'Parking charge sent to our team to check.');refresh(x=>x+1);
  });
  const bookAgain=b=>{bookAgainDraft(sessionStorage,session?.profile?._id,b);nav('/parcel-delivery/book');};
  const shareTrip=b=>{const url=window.location.origin+'/parcel-delivery/track/'+b._id,text=`Parcel ${b.reference}: ${parcelCustomerStatus(b.status)}`;
    if(navigator.share)navigator.share({title:'Parcel trip',text,url}).catch(()=>{});
    else navigator.clipboard?.writeText(url).then(()=>setNotice('Trip link copied.'),()=>{});};
  const retryRead=<button disabled={loading} onClick={()=>refresh(x=>x+1)}>Retry</button>;
  // The title bar above already names the page (Delivery History / Track Parcel / Send a Parcel) and the Services
  // header has My parcels, so no repeated heading or New booking / Delivery history buttons here.
  const shell=content=><section className="parcel-workspace customer-service-page">{content}</section>;
  if(checkoutActive)return <section className="parcel-workspace customer-service-page"><section className="parcel-card parcel-checkout-screen" role="status" aria-live="polite"><div className="parcel-payment-spinner" aria-hidden="true"/><h2>Complete your payment</h2><strong>{money(booking?.feePaise)}</strong><p>Opening secure Razorpay checkout…</p><small>Your booking will be confirmed after payment is verified. Keep this page open.</small></section></section>;
  if(invalid)return shell(<section className="parcel-card"><h2>Invalid parcel link</h2><p>The tracking identifier or parcel page is invalid. Open a delivery from your history.</p></section>);
  if(loading)return shell(<p role="status">{track?'Loading parcel tracking…':history?'Loading parcel history…':'Loading parcel delivery…'}</p>);
  if(loadedKey!==readKey&&!readError)return shell(<p role="status">Loading parcel delivery…</p>);
  if(readError)return shell(<section className="parcel-card"><h2>{track?'Unable to load parcel tracking':history?'Unable to load parcel history':'Unable to load parcel delivery'}</h2><p role="alert" className="parcel-error">{readError}</p>{retryRead}{history&&loadedKey===readKey&&rows.length>0&&<><p>Previously loaded deliveries. Refresh failed; statuses may be outdated.</p>{rows.map(b=><button type="button" className="parcel-row" key={b._id} onClick={()=>nav('/parcel-delivery/track/'+b._id)}><span className="parcel-row-text">{b.reference} · {parcelCustomerStatus(b.status)} · {money(b.feePaise)}</span><span className="parcel-row-arrow" aria-hidden="true">→</span></button>)}</>}</section>);
  if(track&&(loadedKey!==readKey||!booking))return shell(<section className="parcel-card"><h2>Parcel tracking unavailable</h2><p>This booking is unavailable or could not be found for your account.</p>{retryRead}</section>);
  return <section className="parcel-workspace customer-service-page">{!track&&!history&&!parcelBookingReady(flags,policy)&&<nav className="parcel-nav parcel-nav-booking" aria-label="Parcel navigation"><button type="button" className="parcel-nav-btn" onClick={()=>nav('/parcel-delivery/history')}>Delivery history</button></nav>}
    {/* No "Live · updated" line or Refresh button: statuses still update live, and pulling down refreshes the page. */}
    {error&&<p role="alert" className="parcel-error">{error}</p>}{notice&&<p role="status">{notice}</p>}{loading?<p role="status">Loading parcel delivery…</p>:!track&&!history&&!parcelBookingReady(flags,policy)?<section className="parcel-card customer-service-state"><h2>Parcel booking is currently unavailable</h2><p role="status">We’re not accepting new parcel deliveries right now. Please check back later.</p><p>You can still view and track your existing deliveries from Delivery history.</p><button onClick={()=>refresh(x=>x+1)}>Check availability</button><a className="customer-service-action" href="/grocery-home">Back to shopping</a></section>:track&&booking?<>
      {/* Short trip number as the title (same "#XXXXXX" the delivery partner and support see); the full
          booking ID stays on its own line so it can wrap on a phone instead of squeezing the Share button. */}
      <header className="parcel-trip-header"><div className="parcel-trip-title"><h2>Trip #{String(booking.reference||booking._id||'').slice(-6).toUpperCase()}</h2><small className="parcel-trip-id">Booking ID {booking.reference}</small></div><button type="button" className="parcel-outline-button parcel-trip-share" onClick={()=>shareTrip(booking)}><Share2 size={16} aria-hidden="true"/>Share</button></header>
      <ParcelMap pickup={booking.details.pickup} dropoff={booking.details.dropoff} route={booking.route} rider={booking.partner?.phone?latestRiderPoint(riderLive,booking.partner.location):null} vehicleIcon={booking.details?.vehicle?.icon} riderVehicleType={booking.partner?.vehicleType} riderImageUrl={booking.partner?.vehicleImageUrl} riderVehicleIcon={booking.partner?.vehicleIcon}/><ParcelCustomerStatus booking={booking} justBooked={justBooked===track}/>
      <ParcelCustomerCharges charges={booking.charges} busy={busy} onDecide={decideCharge}/>
      {booking.paymentMethod==='online'&&['payment_pending','payment_failed'].includes(booking.status)&&<section className="parcel-card"><p>{busy?"Opening secure Razorpay checkout…":"Complete your payment securely with Razorpay."}</p><button disabled={busy} onClick={()=>payOnline(booking)}>{busy?"Payment in progress…":"Pay "+money(booking.feePaise)+" online"}</button><button disabled={busy} onClick={()=>action('payment-status',{})}>Check payment status</button></section>}
      {booking.boost?.allowed&&<section className="parcel-card parcel-boost" aria-label="Add to the fare"><h3>No partner yet? Add to the fare</h3><p>A higher fare is sent to nearby delivery partners straight away, so someone accepts sooner.{booking.boost.boostedPaise>0?` You’ve added ${money(booking.boost.boostedPaise)} so far.`:''}</p><div className="parcel-boost-options">{booking.boost.options.map(a=><button type="button" key={a} disabled={busy} onClick={()=>boostFare(booking,a)}>+{money(a)}</button>)}</div>{booking.boost.funding==='wallet'&&<small>Paid from your Bulkimart wallet. If your balance is low, you can add money with Razorpay.</small>}</section>}
      {['picked_up','in_transit','arrived_at_dropoff'].includes(booking.status)&&!booking.canCancel&&<p className="parcel-card parcel-cancel-closed">Your parcel has been picked up, so this booking can no longer be cancelled.</p>}
      <section className="parcel-card parcel-support-card"><Headset size={20} aria-hidden="true"/><strong>Facing issues?</strong><a href="/support">Contact Support</a></section>
      {booking.canCancel&&<button type="button" className="parcel-cancel-trip" disabled={busy} onClick={()=>setCancelOpen(true)}>Cancel Trip</button>}
      {cancelOpen&&<ParcelSheet label="Cancel trip" onClose={()=>!busy&&setCancelOpen(false)} footer={<div className="parcel-sheet-actions"><button type="button" className="parcel-outline-button" disabled={busy} onClick={()=>setCancelOpen(false)}>Go Back</button><button type="button" className="parcel-primary" disabled={busy||!cancelChoice||(cancelChoice==='My reason is not listed'&&!cancelComment.trim())} onClick={submitCancel}>{busy?'Please wait…':'Submit'}</button></div>}>
        <h2 className="parcel-sheet-title">Please choose a reason for cancellation</h2>
        {error&&<p role="alert" className="parcel-error">{error}</p>}
        <fieldset className="parcel-cancel-reasons"><legend className="parcel-visually-hidden">Reason</legend>{PARCEL_CANCEL_REASONS.map(r=><label key={r} className="parcel-check"><input type="radio" name="cancelReason" value={r} checked={cancelChoice===r} onChange={()=>setCancelChoice(r)}/>{r}</label>)}</fieldset>
        <label className="parcel-visually-hidden" htmlFor="parcel-cancel-comment">Additional comment</label><textarea id="parcel-cancel-comment" maxLength={400} value={cancelComment} placeholder="You can add additional comment to help us improve" onChange={e=>setCancelComment(e.target.value)}/>
        <small>{booking.charges?.cancelCharge?`Your delivery partner has already reached the pickup point, so a cancellation charge of about ${money(booking.charges.cancelCharge.totalPaise)} applies${booking.charges.cancelCharge.waitingPaise>0?' (including waiting time)':''}. The booking is cancelled straight away.`:booking.partner||!['payment_pending','payment_failed','searching_for_driver','needs_admin_assignment'].includes(booking.status)?'A delivery partner has accepted, so our team reviews this request.':'No partner has accepted yet, so your booking is cancelled straight away. Any amount you paid goes back to your Bulkimart wallet.'}</small>
      </ParcelSheet>}
      {cancelResult&&<div className="parcel-sheet-overlay parcel-result-overlay"><section className="parcel-result-dialog" role="alertdialog" aria-modal="true" aria-labelledby="parcel-cancel-result"><span className="parcel-result-icon" aria-hidden="true">✕</span><h2 id="parcel-cancel-result">{cancelResult==='cancelled'?'Booking cancelled':'Cancellation requested'}</h2><p>{cancelResult==='cancelled'?`Your booking with ${booking.reference} has been cancelled.${booking.refund?.toWallet?' The amount you paid is back in your Bulkimart wallet.':''}`:'Our team will review your request. We’ll update you here.'}</p><button type="button" className="parcel-primary" onClick={()=>{setCancelResult('');if(cancelResult==='cancelled')nav('/parcel-delivery/history');}}>Okay</button></section></div>}
    </>:history?<section className="parcel-card"><h2>Your parcel deliveries</h2>{!rows.length?<div className="parcel-empty-state"><div className="parcel-empty-icon" aria-hidden="true"><svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg></div><p className="parcel-empty-title">No parcel bookings yet.</p><p className="parcel-empty-subtitle">When you book a parcel pickup or delivery, its status and tracking will appear here.</p><button type="button" className="parcel-btn-book-now" onClick={()=>nav('/parcel-delivery/book')}>Book a parcel →</button></div>:<>{rows.map(b=><ParcelOrderCard key={b._id} booking={b} onOpen={()=>nav(`/parcel-delivery/track/${b._id}`)} onBookAgain={['delivered','cancelled'].includes(b.status)?()=>bookAgain(b):undefined}/>)}{meta.pages>1&&<nav className="customer-service-pagination" aria-label="Pagination"><button type="button" disabled={page<=1} onClick={()=>setPage(x=>x-1)}>Previous</button><span> Page {page} </span><button type="button" disabled={page>=meta.pages} onClick={()=>setPage(x=>x+1)}>Next</button></nav>}</>}</section>:<>
      <ParcelBookingFlow key={'type:'+(policy?.bookingType?.code||'')} onChooseBookingType={chooseBookingType} policy={policy} flags={flags} addresses={addresses} initialVehicle={new URLSearchParams(window.location.search).get('vehicle')||''} onInitialVehicleUsed={()=>{const u=new URL(window.location.href);u.searchParams.delete('vehicle');window.history.replaceState(window.history.state,'',u.pathname+u.search);}} onAddressSaved={()=>setAddressRev(n=>n+1)}onOpenHistory={()=>nav('/parcel-delivery/history')} onOpenTrip={id=>nav('/parcel-delivery/track/'+id)} profile={session?.profile} onBooked={b=>{setBooking(b);setJustBooked(b.paymentMethod==='online'?false:b._id);nav('/parcel-delivery/track/'+b._id);if(b.paymentMethod==='online')void payOnline(b);}}/>
    </>}
  </section>;
}
