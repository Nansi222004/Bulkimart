import { apiUrl, getToken } from '../api/client';

const SESSION_ID = `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export function trackEvent(app, event, meta) {
  try {
    const token = getToken();
    fetch(apiUrl('/api/tracking/event'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ app, platform: 'mobile', event, sessionId: SESSION_ID, ...(meta ? { meta } : {}) }),
    }).catch(() => {});
  } catch {
    // non-blocking
  }
}
