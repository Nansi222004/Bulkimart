import { apiUrl } from './api';

const SESSION_KEY = 'bm_track_sid';
const getSessionId = () => {
  try {
    let sid = sessionStorage.getItem(SESSION_KEY);
    if (!sid) {
      sid = `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem(SESSION_KEY, sid);
    }
    return sid;
  } catch {
    return `w_${Date.now().toString(36)}`;
  }
};

export function trackEvent(app, event, meta) {
  if (typeof process !== 'undefined' && process.versions?.node) return;
  try {
    const token = localStorage.getItem('userToken');
    fetch(apiUrl('/api/tracking/event'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ app, platform: 'web', event, sessionId: getSessionId(), ...(meta ? { meta } : {}) }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // non-blocking
  }
}
