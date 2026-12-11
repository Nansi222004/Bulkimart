// Referral & Earn on the website: a shared link ends in ?ref=CODE (backend referral.service shareFor):
//   /?ref=…          customer sign-up
//   /seller?ref=…    seller registration
//   /delivery?ref=…  rider registration
// The code is remembered on this browser for its programme so it is still there when the person reaches the
// sign-up form, and sent with the sign-up OTP. The server decides whether it counts.
const KEY = (programme) => `bulkimart:referral-code:${programme}`;

export const cleanReferralCode = (value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);

const programmeForPath = (path) => (/^\/seller(?:[/?#]|$)/i.test(path) ? 'seller' : /^\/delivery(?:[/?#]|$)/i.test(path) ? 'rider' : 'customer');

/** Call once on page load: keeps ?ref=CODE for the programme the link points at. */
export function captureReferralFromUrl(location = window.location) {
  try {
    const code = cleanReferralCode(new URLSearchParams(location.search).get('ref'));
    if (code.length >= 4) localStorage.setItem(KEY(programmeForPath(location.pathname)), code);
  } catch { /* storage unavailable: the person can still type the code */ }
}

export function savedReferralCode(programme) {
  try { return localStorage.getItem(KEY(programme)) || ''; } catch { return ''; }
}

export function forgetReferralCode(programme) {
  try { localStorage.removeItem(KEY(programme)); } catch { /* ignore */ }
}
