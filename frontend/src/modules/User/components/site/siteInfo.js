import { useEffect, useState } from 'react';
import { apiUrl } from '../../../../utils/api';

/** Public pages of the website, reachable without signing in (also listed in UserContext's getNavFromPath). */
export const SITE_PAGES = ['become-a-seller', 'get-app', 'contact', 'terms', 'refund-policy', 'shipping-policy'];
/** Pages that end with the website footer. Cart, checkout and login stay free of it. */
export const FOOTER_PAGES = ['home', 'privacy-policy', ...SITE_PAGES];

let cached = null;
let pending = null;
const load = () => {
  if (cached) return Promise.resolve(cached);
  pending ||= fetch(apiUrl('/api/site-info'))
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error('unavailable'))))
    .then((body) => { cached = body.data || {}; return cached; })
    .finally(() => { pending = null; });
  return pending;
};

/** Company details and app links typed in by the admin. `info` is null until loaded, and stays null on failure. */
export function useSiteInfo() {
  const [info, setInfo] = useState(cached);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    load().then((data) => { if (alive) setInfo(data); }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, []);
  return { info, failed };
}
