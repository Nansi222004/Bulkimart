// The Services tab on the mobile website — the same screen as the customer app's Services tab
// (mobile-user/src/components/services/ServicesHub.jsx): a Parcel | Legal Services toggle at the top and the
// selected service below. Colours come from the admin's storefront theme (CSS variables), never a fixed palette.
import React, { useCallback, useEffect, useState } from 'react';
import { ChevronRight, ClipboardList, History, MapPin, Package, Scale, Search } from 'lucide-react';
import { serviceIcon, serviceImageSrc } from './serviceIcons';
import { apiUrl } from '../../utils/api';
import { boundedFetch } from '../../utils/portalRequests';
import { parcelMoney, parcelRequest } from '../parcels/parcelApi';
import { parcelBookingEnabled } from '../parcels/parcelAvailability';
import { loadParcelCatalogue, savedParcelCatalogue, parcelServiceName, parcelServiceShortName, PARCEL_CATALOGUE_EVENT } from '../parcels/parcelCatalogue';
import { bookingTypeEmoji } from '../parcels/bookingTypeIcons';
import { parcelCustomerStatus } from '../parcels/ParcelCustomerStatus';
import { ParcelVehicleIcon } from '../parcels/ParcelBookingFlow';
import { useLegalApi } from './LegalServices';
import './ServicesHub.css';
import { formatDate } from '../../utils/dateFormat';

const ID = /^[a-f\d]{24}$/i;
const ACTIVE = ['payment_pending', 'searching_for_driver', 'needs_admin_assignment', 'driver_assigned', 'driver_arriving', 'arrived_at_pickup', 'picked_up', 'in_transit', 'arrived_at_dropoff'];
const signedIn = () => { try { return Boolean(localStorage.getItem('userToken')); } catch { return false; } };
// In-app navigation, the same way the storefront already moves between its pages (pushState + popstate).
const go = (path) => { window.history.pushState(null, '', path); window.dispatchEvent(new Event('popstate')); };


// Header tabs: big cards with the icon above the label; the selected card joins a tinted strip with its tagline.
export const SERVICE_TABS = [
  ['parcel', 'Parcel', Package, 'Doorstep pickup | Live tracking'],
  ['legal', 'Legal Services', Scale, 'Expert paperwork | Prices include GST'],
];

// The bottom bar's Parcel tab sends this (detail: 'parcel') when the Services page is already open.
export const SERVICES_TAB_EVENT = 'bulkimart:services-tab';

/** The admin's name for the parcel service (Services tab, bottom bar), refreshed when the catalogue loads. */
export function useParcelServiceName() {
  const [names, setNames] = useState(() => ({ name: parcelServiceName(), shortName: parcelServiceShortName() }));
  useEffect(() => {
    const update = () => setNames({ name: parcelServiceName(), shortName: parcelServiceShortName() });
    window.addEventListener(PARCEL_CATALOGUE_EVENT, update);
    return () => window.removeEventListener(PARCEL_CATALOGUE_EVENT, update);
  }, []);
  return names;
}

export default function ServicesHub() {
  const parcelNames = useParcelServiceName();
  // /services?tab=legal (the home page's Services tile) opens with Legal Services selected.
  const [tab, setTabState] = useState(() => new URLSearchParams(window.location.search).get('tab') === 'legal' ? 'legal' : 'parcel');
  const setTab = (next) => {
    setTabState(next);
    const params = new URLSearchParams(window.location.search);
    if (next === 'legal') params.set('tab', 'legal'); else params.delete('tab');
    const query = params.toString();
    window.history.replaceState(window.history.state, '', window.location.pathname + (query ? `?${query}` : ''));
  };
  useEffect(() => {
    const onTab = (event) => { if (event.detail === 'parcel' || event.detail === 'legal') setTab(event.detail); };
    window.addEventListener(SERVICES_TAB_EVENT, onTab);
    return () => window.removeEventListener(SERVICES_TAB_EVENT, onTab);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <section className="services-hub" aria-label="Services">
    <header className="services-hub-head">
      {/* Quick links to the customer's own history: legal requests and parcel deliveries. */}
      <div className="services-hub-topbar">
        <h1>Services</h1>
        <nav className="services-hub-shortcuts" aria-label="My services">
          <button type="button" onClick={() => go(signedIn() ? '/legal-services/requests' : '/account')}>
            <ClipboardList size={20} aria-hidden="true" /><span>My requests</span>
          </button>
          <button type="button" onClick={() => go(signedIn() ? '/parcel-delivery/history' : '/account')}>
            <History size={20} aria-hidden="true" /><span>My parcels</span>
          </button>
        </nav>
      </div>
      <div className="services-hub-toggle" role="tablist">
        {SERVICE_TABS.map(([key, label, Icon]) => {
          const on = key === tab;
          return <button key={key} type="button" role="tab" aria-selected={on} className={on ? 'active' : ''} onClick={() => setTab(key)}>
            <Icon size={24} aria-hidden="true" /><span>{key === 'parcel' ? parcelNames.shortName : label}</span>
          </button>;
        })}
      </div>
      <div className="services-hub-tagline" aria-hidden="true" />
    </header>
    {tab === 'parcel' ? <ParcelPanel /> : <LegalPanel />}
  </section>;
}

function Section({ title, action, onAction, children }) {
  return <div className="services-hub-section">
    <div className="services-hub-section-head">
      <h2>{title}</h2>
      {action ? <button type="button" className="services-hub-link" onClick={onAction}>{action}</button> : null}
    </div>
    {children}
  </div>;
}

// 'enabled' | 'disabled' for a { flags, policy } answer; 'loading' before any answer.
const parcelPanelState = (c) => (!c ? 'loading' : parcelBookingEnabled(c.flags) && c.policy?.ready === true ? 'enabled' : 'disabled');
const RETRY_MS = 10000;

export function ParcelPanel() {
  // The answer saved from the last visit paints at once (vehicles and the Book button); a fresh one follows.
  const [state, setState] = useState(() => parcelPanelState(savedParcelCatalogue()));
  const [vehicles, setVehicles] = useState(() => savedParcelCatalogue()?.policy?.vehicles || []), [recent, setRecent] = useState([]);
  // Booking types (Send Parcel, Home Shifting …). With more than one, the customer picks one first.
  const [types, setTypes] = useState(() => savedParcelCatalogue()?.policy?.bookingTypes || []), [service, setService] = useState(() => savedParcelCatalogue()?.policy?.service || null);
  const loggedIn = signedIn();
  useEffect(() => {
    let stopped = false, timer;
    const load = () => {
      clearTimeout(timer);
      loadParcelCatalogue().then((answer) => {
        if (stopped) return;
        setVehicles(Array.isArray(answer.policy?.vehicles) ? answer.policy.vehicles : []);
        setTypes(Array.isArray(answer.policy?.bookingTypes) ? answer.policy.bookingTypes : []);
        setService(answer.policy?.service || null);
        setState(parcelPanelState(answer));
      }).catch(() => {
        if (stopped) return;
        // Keep what is shown (the saved answer) and try again shortly; only an empty panel shows the error.
        setState((s) => (s === 'loading' || s === 'error' ? 'error' : s));
        timer = setTimeout(load, RETRY_MS);
      });
    };
    load();
    window.addEventListener('online', load);
    return () => { stopped = true; clearTimeout(timer); window.removeEventListener('online', load); };
  }, []);
  useEffect(() => {
    const ctl = new AbortController();
    if (loggedIn) parcelRequest('customer', '/bookings?page=1', { signal: ctl.signal })
      .then((b) => { if (!ctl.signal.aborted && Array.isArray(b.data)) setRecent(b.data.slice(0, 3)); }).catch(() => {});
    return () => ctl.abort();
  }, [loggedIn]);
  const book = () => go('/parcel-delivery/book');
  // A vehicle card starts the booking with that vehicle already chosen.
  const bookWith = (vehicleId) => go(`/parcel-delivery/book?vehicle=${encodeURIComponent(vehicleId)}`);
  const track = (id) => go(`/parcel-delivery/track/${id}`);
  const active = recent.find((b) => ACTIVE.includes(b.status));
  const past = recent.filter((b) => b !== active).slice(0, 2);
  const open = state === 'enabled';
  const bookType = (code) => go(`/parcel-delivery/book?type=${encodeURIComponent(code)}`);
  const choose = types.length > 1;
  const availability = state === 'loading' ? <p className="services-hub-note" role="status">Checking availability…</p>
    : state === 'error' ? <p className="services-hub-note" role="alert">Could not check availability. Trying again…</p>
      : !open ? <p className="services-hub-note">New bookings are paused right now. Your existing bookings are still tracked.</p> : null;

  return <div className="services-hub-panel">
    {active ? <button type="button" className="services-hub-live" onClick={() => track(active._id)}>
      <span className="services-hub-live-dot" aria-hidden="true" />
      <span className="services-hub-grow"><small>PARCEL IN PROGRESS</small><strong>{parcelCustomerStatus(active.status)}</strong></span>
      <span className="services-hub-live-track">Track</span><ChevronRight size={18} aria-hidden="true" />
    </button> : null}

    {/* Several booking types: the customer picks what they are booking; each opens the same flow with its vehicles. */}
    {choose && <Section title={service?.custom ? `Book ${service.name}` : 'What are you booking?'}>
      {service?.tagline ? <p className="services-hub-muted services-hub-sub">{service.tagline}</p> : null}
      <div className="services-hub-types">
        {types.map((t) => <button type="button" key={t.code} className="services-hub-type" disabled={!open} onClick={() => bookType(t.code)} aria-label={`Book ${t.name}`}>
          {t.imageUrl ? <img src={t.imageUrl} alt="" /> : <span className="services-hub-type-icon" aria-hidden="true">{bookingTypeEmoji(t.icon)}</span>}
          <strong>{t.name}</strong>
          {t.description ? <small className="services-hub-muted">{t.description}</small> : null}
        </button>)}
      </div>
      {availability}
    </Section>}

    {/* The customer's real task first: from where, to where. */}
    {!choose && <button type="button" className="services-hub-route" onClick={open ? book : undefined} disabled={!open} aria-label="Book a parcel: choose pickup and drop">
      <h2>Send a parcel</h2>
      <p className="services-hub-muted">Doorstep pickup, live tracking, cash or online payment</p>
      <span className="services-hub-route-row"><span className="services-hub-stop" aria-hidden="true" /><span className="services-hub-field">Pickup location</span></span>
      <span className="services-hub-route-line" aria-hidden="true" />
      <span className="services-hub-route-row"><MapPin size={16} className="services-hub-pin" aria-hidden="true" /><span className="services-hub-field">Drop location</span></span>
      {state === 'loading' ? <p className="services-hub-note" role="status">Checking availability…</p>
        : state === 'error' ? <p className="services-hub-note" role="alert">Could not check availability. Trying again…</p>
          : !open ? <p className="services-hub-note">New bookings are paused right now. Your existing parcels are still tracked.</p>
            : <span className="services-hub-primary">Book a parcel</span>}
    </button>}

    {!choose && vehicles.length > 0 && <Section title="Vehicles">
      <p className="services-hub-muted services-hub-sub">Pick the one that fits your parcel while booking.</p>
      <div className="services-hub-vehicles">
        {vehicles.map((v) => <button type="button" key={v.id} className="services-hub-vehicle" disabled={!open} onClick={() => bookWith(v.id)} aria-label={`Book a ${v.name}${v.maxWeightKg ? `, up to ${v.maxWeightKg} kg` : ''}`}>
          <ParcelVehicleIcon icon={v.icon} size={34} />
          <strong>{v.name}</strong>
          {v.maxWeightKg ? <small className="services-hub-muted">Up to {v.maxWeightKg} kg</small> : null}
        </button>)}
      </div>
    </Section>}

    <Section title="How it works">
      <ol className="services-hub-steps">
        {[['Book', 'Add pickup, drop and parcel details. See the fare before you confirm.'],
          ['Hand over', 'Share the pickup code with the delivery partner when they arrive.'],
          ['Track & receive', 'Follow it live. The receiver shares the delivery code to complete.']].map(([title, body], i) =>
          <li key={title}><span className="services-hub-step-no">{i + 1}</span><span><strong>{title}</strong><span className="services-hub-muted">{body}</span></span></li>)}
      </ol>
    </Section>

    <Section title="Recent parcels" action={loggedIn ? 'See all' : undefined} onAction={() => go('/parcel-delivery/history')}>
      {past.length ? past.map((b) => <button key={b._id} type="button" className="services-hub-recent" onClick={() => track(b._id)}>
        <ParcelVehicleIcon icon={b.service?.icon || 'parcel'} size={26} />
        <span className="services-hub-grow">
          <strong>{b.bookingType?.name ? `${b.bookingType.name} · ` : ''}{b.service?.name || 'Parcel'} · {parcelMoney(b.feePaise)}</strong>
          <small className="services-hub-muted">{parcelCustomerStatus(b.status)} · {formatDate(b.createdAt)}</small>
        </span>
        <ChevronRight size={18} aria-hidden="true" />
      </button>)
        : <p className="services-hub-muted">{loggedIn ? 'Your parcels will appear here.' : 'Sign in to see your parcels.'}</p>}
    </Section>
  </div>;
}

export function LegalPanel() {
  const request = useLegalApi();
  const [query, setQuery] = useState(''), [search, setSearch] = useState('');
  const [items, setItems] = useState([]), [state, setState] = useState('loading');
  useEffect(() => { const id = setTimeout(() => setSearch(query.trim()), 300); return () => clearTimeout(id); }, [query]);
  useEffect(() => {
    const ctl = new AbortController(); setState('loading');
    request(`/api/customer-services?q=${encodeURIComponent(search)}&page=1`, { signal: ctl.signal }).then((b) => {
      if (ctl.signal.aborted) return;
      setItems(Array.isArray(b.data) ? b.data.filter((s) => ID.test(s?._id || '')) : []); setState('ready');
    }).catch((e) => { if (!ctl.signal.aborted && e.name !== 'AbortError') setState('error'); });
    return () => ctl.abort();
  }, [request, search]);
  const open = useCallback((id) => go(`/legal-services/${id}`), []);
  // Buy opens the service straight at its order form; paying needs the details/documents that service asks for.
  const buy = useCallback((id) => go(`/legal-services/${id}?buy=1`), []);
  return <div className="services-hub-panel">
    <label className="services-hub-search">
      <Search size={18} aria-hidden="true" />
      <input value={query} onChange={(e) => setQuery(e.target.value)} maxLength={100} placeholder="Search company setup, trademark, GST…" aria-label="Search services" />
    </label>
    <Section title="Business & legal services">
      <p className="services-hub-muted services-hub-sub">Prices include GST. Our experts handle the paperwork.</p>
      {state === 'loading' ? <p className="services-hub-muted" role="status">Loading services…</p>
        : state === 'error' ? <p className="services-hub-muted" role="alert">Services could not be loaded. Refresh the page to try again.</p>
          : !items.length ? <p className="services-hub-muted">{search ? 'No service matches your search.' : 'No services are available right now.'}</p>
            : <div className="services-hub-list">
              {items.map((s) => {
                const Icon = serviceIcon(s.name, s.icon), paise = s.fee?.totalPaise, picture = serviceImageSrc(s.imageUrl);
                return <article key={s._id} className="services-hub-card">
                  <div className="services-hub-card-top">
                    <span className={`services-hub-icon-tile${picture ? ' has-picture' : ''}`}>{picture ? <img src={picture} alt="" loading="lazy" /> : <Icon size={22} aria-hidden="true" />}</span>
                    <span className="services-hub-grow">
                      <strong>{s.name}</strong>
                      {s.description ? <small className="services-hub-muted">{s.description}</small> : null}
                    </span>
                  </div>
                  <div className="services-hub-card-foot">
                    <span className="services-hub-price-row">
                      <span className={paise > 0 ? 'services-hub-price' : 'services-hub-price services-hub-muted'}>{paise > 0 ? `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : 'Price after review'}</span>
                      {paise > 0 ? <small className="services-hub-muted">incl. GST</small> : null}
                    </span>
                    <span className="services-hub-tile-actions">
                      <button type="button" className="services-hub-view" onClick={() => open(s._id)} aria-label={`View ${s.name}`}>View</button>
                      <button type="button" className="services-hub-buy" onClick={() => buy(s._id)} aria-label={`Buy ${s.name}`}>Buy now</button>
                    </span>
                  </div>
                </article>;
              })}
            </div>}
    </Section>
  </div>;
}
