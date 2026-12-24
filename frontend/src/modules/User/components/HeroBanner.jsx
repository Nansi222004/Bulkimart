import React, { useEffect, useState } from 'react';
import { useStorefront } from '../context/StorefrontContext';
import StorefrontMedia, { useReducedMotion } from './StorefrontMedia';
import usePromotionNavigation from '../hooks/usePromotionNavigation';
import { apiUrl } from '../../../utils/api';
import defaultBanner from '../../../assets/banner1.webp';
import Celebration from './Celebration';
import { hasFestiveHeader } from './FestiveHeader';

/** `showDefault`: whether the built-in "Everyday finds" picture stands in when the Studio has no banner. Category pages
    pass false (as the app does) so it does not push their products off the screen; Studio banners always show. */
export default function HeroBanner({ showDefault = true }) {
  const { banners, loading, device, now, effect: pageEffect, theme } = useStorefront();
  const [index, setIndex] = useState(0), paused = false, [hover, setHover] = useState(false);
  const reduced = useReducedMotion(), navigate = usePromotionNavigation();
  const current = index % Math.max(1, banners.length), banner = banners[current];
  // Without a festive header, the hero is the bounded host for the page effect.
  const hostEffect = hasFestiveHeader(theme) ? null : pageEffect, heroEffect = banner?.animation || hostEffect;
  useEffect(() => { if (banners.length < 2 || paused || hover || reduced || banner?.video) return; const timer = setInterval(() => setIndex(i => i + 1), 6000); return () => clearInterval(timer); }, [banners.length, paused, hover, reduced, banner?.video]);
  if (!banner && !showDefault) return null;
  if (!banner) return loading ? <div className="sf-hero-skeleton" aria-label="Loading promotions" /> : <section className="sf-hero sf-hero-default" aria-label="Welcome to Bulkimart">
    <button type="button" className="sf-default-banner-link" aria-label="Explore products" onClick={() => navigate({ type: 'NAV', id: 'categories' })}>
      <img src={defaultBanner} alt="Bulkimart — Everyday finds. One smart shop. Discover products from shops and local sellers." width="1774" height="887" fetchPriority="high" />
    </button>
    <Celebration effect={heroEffect} now={now} />
  </section>;
  const go = () => { fetch(apiUrl(`/api/banners/${banner.id}/click`), { method: 'POST' }).catch(() => { }); navigate(banner.destination); };
  return <section className="sf-hero" aria-roledescription="carousel" aria-label="Featured promotions" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocusCapture={() => setHover(true)} onBlurCapture={e => { if (!e.currentTarget.contains(e.relatedTarget)) setHover(false); }}>
    {/* Tapping the picture opens the promotion too; the button below stays the keyboard route. Video controls keep working. */}
    <div className={`sf-hero-art${banner.destination.type !== 'NONE' ? ' sf-hero-art--link' : ''}`} onClick={banner.destination.type !== 'NONE' ? e => { if (e.target.tagName !== 'VIDEO') go(); } : undefined}>
      <StorefrontMedia key={banner.id} banner={banner} device={device} eager active={!paused} />
      <Celebration effect={paused ? null : heroEffect} now={now} />
      {banners.length > 1 && (
        <div className="sf-carousel-dots" aria-label="Slide dots">
          {banners.map((_, i) => (
            <button
              key={i}
              type="button"
              className={`sf-dot ${i === current ? 'active' : ''}`}
              aria-label={`Go to slide ${i + 1}`}
              onClick={e => { e.stopPropagation(); setIndex(i); }}
            />
          ))}
        </div>
      )}
      {/* Title, subtitle and button sit on the lower part of the picture. */}
      {banner.showText && (banner.title || banner.subtitle || banner.destination.type !== 'NONE') && <div className="sf-hero-copy">
        {banner.title && <h2>{banner.title}</h2>}{banner.subtitle && <p>{banner.subtitle}</p>}
        {banner.destination.type !== 'NONE' && <button className="sf-cta" onClick={e => { e.stopPropagation(); go(); }}>{banner.cta || 'Explore now'} <span aria-hidden="true">→</span></button>}
      </div>}
    </div>
  </section>;
}
