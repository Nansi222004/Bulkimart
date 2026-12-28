import { API_BASE_URL, API_CONFIGURED } from '../config/env';

const SESSION_ID = `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export function trackEvent(app, event, meta) {
  if (!API_CONFIGURED || !API_BASE_URL) return;
  try {
    fetch(`${API_BASE_URL}/api/tracking/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app, platform: 'mobile', event, sessionId: SESSION_ID, ...(meta ? { meta } : {}) }),
    }).catch(() => {});
  } catch {
    // non-blocking
  }
}
