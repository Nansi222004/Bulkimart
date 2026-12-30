import { apiUrl } from './api';

const postJson = async (path, body, token) => {
  const res = await fetch(apiUrl(path), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || 'Request failed');
    err.code = data.meta?.code;
    err.status = res.status;
    throw err;
  }
  return data;
};

export const sendEmailOtpApi = (payload) => postJson('/api/auth/email/send-otp', payload);
export const verifyEmailOtpApi = (payload) => postJson('/api/auth/email/verify-otp', payload);
export const registerEmailPasswordApi = (payload) => postJson('/api/auth/email/register', payload);
export const loginEmailPasswordApi = (payload) => postJson('/api/auth/email/login', payload);
export const forgotPasswordApi = (payload) => postJson('/api/auth/password/forgot', payload);
export const resetPasswordApi = (payload) => postJson('/api/auth/password/reset', payload);
export const setAccountPasswordApi = (token, payload) => postJson('/api/auth/password/set', payload, token);
