// Port of frontend/src/modules/User/context/StorefrontContext.jsx + utils/storefront.js.
// The admin-managed Storefront Studio publication (theme, banners, header categories, sections, promotional
// splash, announcement, animations) is fetched from GET /api/storefront/experience — nothing is bundled.
// Publication rules are the web's: a copy is used only while fresh (validUntil), kept for at most a 2-minute
// grace period if a refresh fails, and never past a scheduled change (scheduleUntil). Refresh runs 5 s before
// expiry (≤30 s), 5 s after a failure, on app foreground, when back online and on pull-to-refresh.
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { boundedFetch } from '../api/client';
import { local, session, readJSON } from '../lib/storage';
import { on, EVENTS } from '../lib/events';
import { DEFAULT_TOKENS, resolveTokens } from '../shared/storefront';
import { effectActive, effectApplies } from '../shared/celebration';
import { themeFrom } from '../theme';
import { ThemeContext } from '../theme/ThemeContext';
import { useUser } from './UserContext';

const fallback = { theme: { tokens: DEFAULT_TOKENS }, banners: [], headerCategories: [], sections: [], splash: null, announcement: null };
const Context = createContext({ ...fallback, loading: false, device: 'mobile' });
const NowContext = createContext(Date.now());
export const useStorefront = () => useContext(Context);
/** Server-corrected time, ticking each second. Only countdowns and animations read it. */
export const useStorefrontNow = () => useContext(NowContext);

export function normalizeExperience(data) {
  return data?.theme?.id ? data : { ...data, theme: { tokens: DEFAULT_TOKENS } };
}
export function freshExperience(data, now = Date.now()) {
  return !!data?.version && Array.isArray(data.banners) && Array.isArray(data.sections) && Number.isFinite(Date.parse(data.validUntil)) && Date.parse(data.validUntil) > now;
}
export function readExperience(key) {
  for (const store of [session, local]) {
    const data = readJSON(store, `bulkimart:experience:${key}`);
    if (freshExperience(data) && (!data.scheduleUntil || Date.parse(data.scheduleUntil) > Date.now())) return data;
  }
  return null;
}
export function rememberExperience(key, data) {
  for (const store of [session, local]) { try { store.setItem(`bulkimart:experience:${key}`, JSON.stringify(data)); } catch { /* optional cache */ } }
}
export const EXPERIENCE_GRACE_MS = 120000;
export function showableExperience(data, now = Date.now()) {
  if (freshExperience(data, now)) return true;
  if (!data?.version || !Array.isArray(data.banners) || !Array.isArray(data.sections)) return false;
  const schedule = data.scheduleUntil ? Date.parse(data.scheduleUntil) : Infinity;
  return Date.parse(data.validUntil) + EXPERIENCE_GRACE_MS > now && now < schedule;
}

// Splash frequency (web utils/storefront.js): 'launch' every launch, 'session' once per app session,
// 'daily' once per India day, 'version' once per published revision.
export function frequencyKey(splash, now = Date.now()) {
  const base = `bulkimart:splash:${splash.id}:${splash.revision}`;
  return splash.config.frequency === 'daily' ? `${base}:${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)}` : base;
}
export function eligibleSplash(splash, { now = Date.now(), consumed = false } = {}) {
  if (!splash || consumed || (splash.endAt && Date.parse(splash.endAt) <= now) || (splash.startAt && Date.parse(splash.startAt) > now)) return false;
  if (splash.config.frequency === 'launch') return true;
  return !(splash.config.frequency === 'session' ? session : local).getItem(frequencyKey(splash, now));
}
export function markSplash(splash, now = Date.now()) {
  if (splash.config.frequency === 'launch') return;
  (splash.config.frequency === 'session' ? session : local).setItem(frequencyKey(splash, now), '1');
}
export function countdown(endAt, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((Date.parse(endAt) - now) / 1000));
  if (!Number.isFinite(seconds) || !seconds) return '';
  return `${Math.floor(seconds / 3600).toString().padStart(2, '0')}:${Math.floor(seconds / 60 % 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
}
// The colours this device last showed, for the next launch's first paint (web rememberBootLook / bootLook).
export const BOOT_LOOK_KEY = 'bulkimart:boot-look';
const hex = value => (typeof value === 'string' && /^#[0-9a-f]{3,8}$/i.test(value) ? value : undefined);
export function rememberBootLook(tokens = {}, until = null) {
  try { local.setItem(BOOT_LOOK_KEY, JSON.stringify({ header: hex(tokens.header), headerText: hex(tokens.headerText), background: hex(tokens.background), search: hex(tokens.search), until: until || null })); } catch { /* optional */ }
}
// The whole theme (colours, festive header, category tiles) this device last received. Unlike the
// experience copy (banners, sections, prices: fresh for 30 s only), the theme is reused at the next
// launch however old it is, so an offline or slow start shows the admin's theme instead of the
// built-in red. A theme past its end date is never reused. Replaced as soon as the server answers.
export const LAST_THEME_KEY = 'bulkimart:last-theme';
export function rememberLastTheme(theme) {
  try { if (theme?.tokens) local.setItem(LAST_THEME_KEY, JSON.stringify(theme)); } catch { /* optional */ }
}
export function lastTheme(now = Date.now()) {
  const theme = readJSON(local, LAST_THEME_KEY);
  if (!theme?.tokens || typeof theme.tokens !== 'object' || (theme.endAt && !(Date.parse(theme.endAt) > now))) return null;
  return { ...theme, tokens: resolveTokens(theme.tokens) };
}
// The header of each storefront (Quick, Shop All) as last received: its theme, category tabs and effects.
// Switching storefront shows that storefront's own header at once, instead of the other one's colours and
// tabs until the server answers. Never reused past a scheduled change or the theme's own end date.
const lookKey = id => `bulkimart:look:${id}`;
export const lookOf = data => ({ theme: data.theme, headerCategories: data.headerCategories || [], animations: data.animations || [], scheduleUntil: data.scheduleUntil || null });
export function lookCurrent(look, now = Date.now()) {
  return Boolean(look?.theme?.tokens) && !(look.scheduleUntil && !(Date.parse(look.scheduleUntil) > now)) && !(look.theme.endAt && !(Date.parse(look.theme.endAt) > now));
}
export function rememberLook(id, look) {
  try { local.setItem(lookKey(id), JSON.stringify(look)); } catch { /* storage is optional */ }
}
export function readLook(id) {
  const look = readJSON(local, lookKey(id));
  return look?.theme?.tokens && Array.isArray(look.headerCategories) ? look : null;
}
export function bootLook(now = Date.now()) {
  const look = readJSON(local, BOOT_LOOK_KEY);
  if (!look || (look.until && !(Date.parse(look.until) > now))) return null;
  return { header: hex(look.header), headerText: hex(look.headerText), background: hex(look.background), search: hex(look.search) };
}

export function StorefrontProvider({ children }) {
  const user = useUser();
  const { activeMode, activeSubNav, activeNav, selectedCampaignId } = user;
  const [loading, setLoading] = useState(true);
  const [clock, setClock] = useState(Date.now());
  const offset = useRef(0);
  const device = 'mobile';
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

  useEffect(() => {
    const timer = setInterval(() => { if (AppState.currentState === 'active') setClock(Date.now()); }, 1000);
    return () => clearInterval(timer);
  }, []);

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
        const response = await boundedFetch(`/api/storefront/experience?${new URLSearchParams({ scope, device, category })}`, { signal: controller.signal }, initial ? 3000 : 10000);
        const body = await response.json();
        if (!response.ok) throw new Error('Invalid storefront configuration');
        if (!freshExperience(body.data, Date.parse(body.data?.serverTime))) throw new Error('Invalid storefront configuration');
        if (cancelled) return;
        offset.current = Date.parse(body.data.serverTime) - Date.now();
        setData({ ...body.data, key }); setClock(Date.now());
        const ttl = Date.parse(body.data.validUntil) - Date.parse(body.data.serverTime);
        delay = Math.max(1000, Math.min(30000, ttl > 10000 ? ttl - 5000 : ttl));
        rememberExperience(key, body.data);
        rememberLastTheme(normalizeExperience(body.data).theme);
        if (!category) keepLook(lookId, normalizeExperience(body.data));
      } catch { delay = 5000; /* retry soon; the current theme stays during the grace period */ }
      finally {
        initial = false;
        pending = false;
        if (!cancelled) {
          setLoading(false);
          if (queued) { queued = false; refresh(); } else { timer = setTimeout(refresh, delay); }
        }
      }
    };
    refresh();
    const stopSoft = on(EVENTS.SOFT_REFRESH, refresh);
    const stopOnline = on(EVENTS.ONLINE, refresh);
    const appState = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { cancelled = true; controller.abort(); clearTimeout(timer); stopSoft(); stopOnline(); appState.remove(); };
  }, [key, scope, category]); // eslint-disable-line react-hooks/exhaustive-deps
  // The other storefront's header, fetched quietly once this one is up, so the first switch to it is instant too.
  const ready = Boolean(data?.version);
  useEffect(() => {
    if (!ready) return undefined;
    const other = scope === 'quick' ? 'shop-all' : 'quick', otherKey = `${other}:${device}:`;
    if (looks.current[`${other}:${device}`]) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await boundedFetch(`/api/storefront/experience?${new URLSearchParams({ scope: other, device, category: '' })}`, { signal: controller.signal }, 10000);
        const body = await response.json();
        if (controller.signal.aborted || !response.ok || !freshExperience(body.data, Date.parse(body.data?.serverTime))) return;
        rememberExperience(otherKey, body.data);
        keepLook(`${other}:${device}`, normalizeExperience(body.data));
      } catch { /* the switch itself asks again */ }
    }, 1500);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [ready, scope, device]);

  const now = clock + offset.current;
  const showable = Boolean(held && showableExperience(held, now));
  // Each header category has its own experience request. While a new one loads, keep the theme and effect the
  // customer is already seeing (the admin's live theme) instead of flashing the built-in default colours.
  // At launch that is the theme saved from the last visit, until the server answers.
  const lastGood = useRef(undefined);
  if (lastGood.current === undefined) { const saved = lastTheme(); lastGood.current = saved ? { theme: saved } : null; }
  // Never kept past a scheduled change the server announced (a campaign ending) or the theme's own end.
  // Worked out here, not in the memo, so the memo changes only when this answer does (not every second).
  const stale = lastGood.current;
  const previousExpired = Boolean(stale && ((stale.scheduleUntil && !(Date.parse(stale.scheduleUntil) > now))
    || (stale.theme?.endAt && !(Date.parse(stale.theme.endAt) > now))));
  const current = useMemo(() => {
    if (showable) { const next = { ...normalizeExperience(held), lookId }; lastGood.current = next; return next; }
    const previous = previousExpired ? null : lastGood.current;
    // Same storefront (another tab of it): its header stays as it is. Other storefront: the header it last had.
    let look = previous?.lookId === lookId ? previous : null;
    if (!look) {
      const saved = looks.current[lookId] || (looks.current[lookId] = readLook(lookId));
      if (lookCurrent(saved, Date.now() + offset.current)) look = saved;
    }
    if (look) return { ...fallback, theme: look.theme, animations: look.animations, headerCategories: look.headerCategories || [] };
    return previous ? { ...fallback, theme: previous.theme, animations: previous.animations } : fallback;
  }, [showable, held, previousExpired, lookId]);
  const effectCandidates = current.animations || [];
  const activeEffects = effectCandidates.filter(e => effectActive(e, now)).map(e => `${e.id}:${e.revision}`).join('|');
  const productOpen = activeNav === 'product', orderOpen = activeNav === 'order', reviewOpen = activeNav === 'review';
  const effect = useMemo(() => effectCandidates.find(e => effectActive(e, Date.now() + offset.current) && effectApplies(e, {
    activeNav: ['product', 'order', 'review', 'campaign'].includes(activeNav) ? 'overlay' : activeNav,
    selectedCampaignId: activeNav === 'campaign' ? selectedCampaignId : null,
    selectedProduct: productOpen ? {} : null, selectedOrder: orderOpen ? {} : null, reviewProductId: reviewOpen ? 'x' : null, productDetailLoading: false,
  })), [activeEffects, current, activeNav, selectedCampaignId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (current !== fallback) rememberBootLook(current.theme.tokens, current.theme.endAt); }, [current]);
  const theme = useMemo(() => themeFrom(current.theme.tokens), [current.theme.tokens]);
  const value = useMemo(() => ({ ...current, effect, loading, device }), [current, effect, loading]);
  return <Context.Provider value={value}>
    <ThemeContext.Provider value={theme}>
      <NowContext.Provider value={now}>{children}</NowContext.Provider>
    </ThemeContext.Provider>
  </Context.Provider>;
}
