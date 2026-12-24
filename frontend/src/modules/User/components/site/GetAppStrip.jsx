import React, { useState } from 'react';
import bulkimartIcon from '../../../../assets/logo-icon-transparent.png';
import { useSiteInfo } from './siteInfo';
import './Site.css';

const KEY = 'bm_app_strip_closed';
const read = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };

/** Small "Get the app" strip on the phone home page. Hidden on phones we have no app for, and once closed. */
export default function GetAppStrip() {
  const [closed, setClosed] = useState(read);
  const { info } = useSiteInfo();
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  const link = /iPhone|iPad|iPod/i.test(agent) ? info?.appStoreCustomer : /Android/i.test(agent) ? info?.playCustomer : '';
  if (closed || !link) return null;
  const close = () => { try { localStorage.setItem(KEY, '1'); } catch { /* private mode: closes for this visit */ } setClosed(true); };
  return <aside className="site-app-strip" aria-label="Get the Bulkimart app">
    <img src={bulkimartIcon} alt="" width="32" height="32" />
    <span><strong>Bulkimart app</strong><small>Live order tracking and alerts</small></span>
    <a href={link} target="_blank" rel="noopener noreferrer">Get app</a>
    <button type="button" onClick={close} aria-label="Close">×</button>
  </aside>;
}
