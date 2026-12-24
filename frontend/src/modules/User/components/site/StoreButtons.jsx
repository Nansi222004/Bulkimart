import React from 'react';

const Store = ({ href, small, name, app }) => (
  <a className="site-store-btn" href={href} target="_blank" rel="noopener noreferrer" aria-label={`${small} ${name}: ${app}`}>
    {name === 'Google Play'
      ? <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 2.8v18.4c0 .5.5.8.9.5l15.4-9c.4-.2.4-.8 0-1L4.9 2.3c-.4-.3-.9 0-.9.5z" /></svg>
      : <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="3" /><path d="M11 18h2" /></svg>}
    <span><small>{small}</small><strong>{name}</strong></span>
  </a>
);

/** Download buttons for one app. A store without a link (no iPhone app yet) shows nothing. */
export default function StoreButtons({ play, appStore, app }) {
  if (!play && !appStore) return null;
  return <div className="site-store-row">
    {play && <Store href={play} small="Get it on" name="Google Play" app={app} />}
    {appStore && <Store href={appStore} small="Download on the" name="App Store" app={app} />}
  </div>;
}
