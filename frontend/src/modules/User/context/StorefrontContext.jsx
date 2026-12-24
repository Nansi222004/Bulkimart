import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useUser } from './UserContext';
import { apiUrl } from '../../../utils/api';
import { boundedFetch } from '../../../utils/portalRequests';
import { DEFAULT_TOKENS, freshExperience, showableExperience, normalizeExperience, themeStyle, rememberBootLook, readExperience, rememberExperience, rememberLastTheme, lastTheme, lookOf, lookCurrent, rememberLook, readLook } from '../../../utils/storefront';
import { CustomerThemeContext } from '../../../components/CustomerThemeContext';
import { effectActive, effectApplies } from '../../../../../backend/shared/celebration.mjs';
const fallback = { theme: { tokens: DEFAULT_TOKENS }, banners: [], headerCategories: [], sections: [], splash: null, announcement: null };
const Context = createContext({ ...fallback, now: Date.now(), loading: false });
export const useStorefront = () => useContext(Context);
// On a phone, index.html starts the first storefront request while the app downloads. It is used
// for the matching storefront, given up after 3 seconds so a stalled request cannot block, and
// cleared once its answer is applied (React may start the first load twice in development).
export function takeEarlyExperience(key) {
  const early = typeof window !== 'undefined' && window.__bulkimartEarlyExperience;
  if (!early || early.key !== key) return null;
  return Promise.race([early.promise, new Promise(resolve => setTimeout(() => resolve(null), 3000))]);
}
const forgetEarlyExperience = () => { if (typeof window !== 'undefined') window.__bulkimartEarlyExperience = null; };
export function StorefrontProvider({ children }) {
  const user = useUser();
  const { activeMode, activeSubNav } = user;
  const [loading, setLoading] = useState(true), [clock, setClock] = useState(Date.now());
  const offset = useRef(0);
  const [device, setDevice] = useState(() => window.matchMedia('(max-width: 768px)').matches ? 'mobile' : 'desktop');
  const scope = activeMode === 'quick' ? 'quick' : 'shop-all';
  const category = ['home', 'grocery--home', 'smart-buy', 'ecommerce--smart-buy'].includes(activeSubNav) ? '' : activeSubNav || '';
  const key = `${scope}:${device}:${category}`;
  const [data, setData] = useState(() => { const cached = readExperience(key); return cached ? { ...cached, key } : null; });
  // Read while rendering, so a switch never draws a frame with the other storefront's copy.
  const cachedData = useMemo(() => { const cached = readExperience(key); return cached ? { ...cached, key } : null; }, [key]);
  const held = data?.key === key ? data : cachedData;
  const lookId = `${scope}:${device}`;
  const looks = useRef({}); // header looks received in this visit
  const keepLook = (id, experience) => { looks.current[id] = lookOf(experience); rememberLook(id, looks.current[id]); };
  useEffect(() => { const media = window.matchMedia('(max-width: 768px)'); const change = () => setDevice(media.matches ? 'mobile' : 'desktop'); media.addEventListener('change', change); return () => media.removeEventListener('change', change); }, []);
  useEffect(() => { const timer = setInterval(() => setClock(Date.now()), 1000); return () => clearInterval(timer); }, []);
  useEffect(() => {
    let cancelled = false, timer, pending = false, queued = false, initial = true;
    const controller = new AbortController();
    setLoading(true);
    const cached = readExperience(key);
    setData(cached ? { ...cached, key } : null);
    const refresh = async () => {
      if (cancelled) return;
      if (pending) { queued = true; return; }
      pending = true; clearTimeout(timer);
      let delay = 30000;
      try {
        const early = initial && takeEarlyExperience(key);
        let body = early ? await early : null;
        if (early) forgetEarlyExperience(); // answered (or given up): later loads ask the server
        if (early && !body) throw new Error('Early storefront request failed');
        if (!body || !freshExperience(body.data, Date.parse(body.data?.serverTime))) {
          const response = await boundedFetch(apiUrl(`/api/storefront/experience?${new URLSearchParams({ scope, device, category })}`), { signal: controller.signal, priority: 'high' }, initial ? 3000 : 10000);
          body = await response.json();
          if (!response.ok) throw new Error('Invalid storefront configuration');
        }
        if (!freshExperience(body.data, Date.parse(body.data?.serverTime))) throw new Error('Invalid storefront configuration');
        if (cancelled) return;
        offset.current = Date.parse(body.data.serverTime) - Date.now();
        setData({ ...body.data, key }); setClock(Date.now());
        // Refresh a few seconds before the copy expires, so the next one arrives while this one is still current.
        const ttl = Date.parse(body.data.validUntil) - Date.parse(body.data.serverTime);
        delay = Math.max(1000, Math.min(30000, ttl > 10000 ? ttl - 5000 : ttl));
        rememberExperience(key, body.data);
        rememberLastTheme(normalizeExperience(body.data).theme);
        if (!category) keepLook(lookId, normalizeExperience(body.data));
      } catch { delay = 5000; /* Retry soon; the current theme stays during the grace period below. */ }
      finally {
        initial = false;
        pending = false;
        if (!cancelled) {
          setLoading(false);
          if (queued) { queued = false; refresh(); }
          else { timer = setTimeout(refresh, delay); }
        }
      }
    };
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    refresh(); window.addEventListener('app:soft-refresh', refresh); window.addEventListener('online', refresh); document.addEventListener('visibilitychange', visible);
    return () => { cancelled = true; controller.abort(); clearTimeout(timer); window.removeEventListener('app:soft-refresh', refresh); window.removeEventListener('online', refresh); document.removeEventListener('visibilitychange', visible); };
  }, [key]);
  // The other storefront's header, fetched quietly once this one is up, so the first switch to it is instant too.
  const ready = Boolean(data?.version);
  useEffect(() => {
    if (!ready) return undefined;
    const other = scope === 'quick' ? 'shop-all' : 'quick', otherKey = `${other}:${device}:`;
    if (looks.current[`${other}:${device}`]) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await boundedFetch(apiUrl(`/api/storefront/experience?${new URLSearchParams({ scope: other, device, category: '' })}`), { signal: controller.signal }, 10000);
        const body = await response.json();
        if (controller.signal.aborted || !response.ok || !freshExperience(body.data, Date.parse(body.data?.serverTime))) return;
        rememberExperience(otherKey, body.data);
        keepLook(`${other}:${device}`, normalizeExperience(body.data));
      } catch { /* the switch itself asks again */ }
    }, 1500);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [ready, scope, device]);
  const now = clock + offset.current;
  // Until this storefront's copy arrives (slow or no network, a new header category), keep the theme
  // already being shown, or at launch the one saved from the last visit, instead of the built-in red.
  const lastGood = useRef(undefined);
  if (lastGood.current === undefined) { const saved = lastTheme(); lastGood.current = saved ? { theme: saved } : null; }
  const showable = Boolean(held) && showableExperience(held, now);
  if (showable) lastGood.current = { ...normalizeExperience(held), lookId };
  // Never kept past a scheduled change the server announced (a campaign ending) or the theme's own end.
  const previous = lastGood.current;
  const previousValid = previous && !(previous.scheduleUntil && !(Date.parse(previous.scheduleUntil) > now))
    && !(previous.theme?.endAt && !(Date.parse(previous.theme.endAt) > now));
  // Same storefront (another tab of it): its header stays as it is. Other storefront: the header it last had.
  let look = previous?.lookId === lookId && previousValid ? previous : null;
  if (!showable && !look) {
    const saved = looks.current[lookId] || (looks.current[lookId] = readLook(lookId));
    if (lookCurrent(saved, now)) look = saved;
  }
  const current = showable ? previous
    : look ? { ...fallback, theme: look.theme, headerCategories: look.headerCategories || [], animations: look.animations }
      : previousValid ? { ...fallback, theme: previous.theme } : fallback;
  useEffect(() => {
    // The desktop gutters sit outside the customer shell. Restore the host
    // background on exit so other portals keep their existing appearance.
    if (!document.body) return;
    const previous = document.body.style.background;
    document.body.style.background = current.theme.tokens.background || DEFAULT_TOKENS.background;
    return () => { document.body.style.background = previous; };
  }, [current.theme.tokens]);
  // Remember the published look (default included) for the next launch's first paint.
  useEffect(() => { if (current !== fallback) rememberBootLook(current.theme.tokens, current.theme.endAt); }, [current.theme.tokens, current.theme.endAt]);
  const effect = current.animations?.find(e => effectActive(e, now) && effectApplies(e, user));
  // The page-level effect is rendered by the festive header (or, without one,
  // inside the hero banner). It is never mounted over the whole viewport.
  return <Context.Provider value={{ ...current, effect, now, loading, device }}><CustomerThemeContext.Provider value={themeStyle(current.theme.tokens)}>{children}</CustomerThemeContext.Provider></Context.Provider>;
}
