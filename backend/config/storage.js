import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSensitiveCategory, MEDIA_CATEGORIES } from '../services/mediaPolicy.service.js';

// Central media-storage configuration. Values are read on each call so tests
// and a PM2 `--update-env` restart see the current environment.
const PROJECT_ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

const configError = (message) => Object.assign(new Error(message), { status: 503, code: 'MEDIA_STORAGE_UNAVAILABLE' });

const inside = (root, candidate) => {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

// server: store on MEDIA_ROOT (the default: Bulkimart does not use Cloudinary for new uploads).
// cloudinary: legacy provider, only when MEDIA_PROVIDER_DEFAULT / MEDIA_PROVIDERS names it on purpose.
// disabled: refuse new uploads for that category (pause) while every stored file stays readable.
export const PROVIDERS = ['server', 'cloudinary', 'disabled'];

const parseProviders = (raw) => {
  if (!raw || !String(raw).trim()) return {};
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw configError('MEDIA_PROVIDERS must be a JSON object.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw configError('MEDIA_PROVIDERS must be a JSON object.');
  for (const [category, value] of Object.entries(parsed)) {
    if (!MEDIA_CATEGORIES[category]) throw configError(`MEDIA_PROVIDERS has an unknown category: ${category}.`);
    if (!PROVIDERS.includes(value)) throw configError('MEDIA_PROVIDERS values must be "server", "cloudinary" or "disabled".');
    // Identity and bank documents must never be sent (back) to public Cloudinary URLs.
    if (value === 'cloudinary' && isSensitiveCategory(category)) {
      throw configError(`${category} cannot be routed to Cloudinary. Use "server", or "disabled" to pause these uploads.`);
    }
  }
  return parsed;
};

export const getStorageConfig = (env = process.env) => {
  const root = String(env.MEDIA_ROOT || '').trim();
  const defaultProvider = String(env.MEDIA_PROVIDER_DEFAULT || 'server').trim();
  if (!PROVIDERS.includes(defaultProvider)) throw configError('MEDIA_PROVIDER_DEFAULT must be "server", "cloudinary" or "disabled".');
  const ttl = Number(env.MEDIA_SIGNED_URL_TTL_SECONDS || 900);
  const minFree = Number(env.MEDIA_MIN_FREE_BYTES || 2 * 1024 ** 3);
  return {
    root: root ? path.resolve(root) : '',
    publicBaseUrl: String(env.MEDIA_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, ''),
    signingSecret: String(env.MEDIA_SIGNING_SECRET || ''),
    signedUrlTtlSeconds: Number.isSafeInteger(ttl) && ttl >= 60 && ttl <= 3600 ? ttl : 900,
    minFreeBytes: Number.isSafeInteger(minFree) && minFree >= 0 ? minFree : 2 * 1024 ** 3,
    defaultProvider,
    providers: parseProviders(env.MEDIA_PROVIDERS),
    legacyReadMap: env.MEDIA_LEGACY_READ_MAP === 'on',
    // Set with wave 1. From then on identity/bank documents can never resolve
    // to Cloudinary again — any such setting means "paused" instead.
    kycLocked: env.MEDIA_KYC_LOCK === 'on',
  };
};

export const providerFor = (category, config = getStorageConfig()) => {
  const provider = config.providers[category] || config.defaultProvider;
  if (provider === 'cloudinary' && config.kycLocked && isSensitiveCategory(category)) return 'disabled';
  return provider;
};

export const serverStorageRequested = (config = getStorageConfig()) =>
  config.defaultProvider === 'server' || Object.values(config.providers).includes('server');

/**
 * Throws unless server storage can be used safely: an absolute root outside the
 * repository/deploy tree, a signing secret, and an absolute public base URL.
 */
export const assertServerStorageConfig = (config = getStorageConfig()) => {
  if (!config.root) throw configError('Server media storage is not configured (MEDIA_ROOT).');
  if (inside(PROJECT_ROOT, config.root) || inside(config.root, PROJECT_ROOT)) {
    throw configError('MEDIA_ROOT must be outside the application repository and deploy directory.');
  }
  if (config.signingSecret.length < 32) throw configError('MEDIA_SIGNING_SECRET must be at least 32 characters.');
  let base;
  try { base = new URL(config.publicBaseUrl); } catch { throw configError('MEDIA_PUBLIC_BASE_URL must be an absolute https URL.'); }
  if (base.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(base.hostname)) {
    throw configError('MEDIA_PUBLIC_BASE_URL must use https.');
  }
  return config;
};

/** Startup check: only enforced when at least one category is switched to server storage. */
export const validateStorageStartupConfig = (env = process.env) => {
  const config = getStorageConfig(env);
  // Server storage is the default, but the full startup check runs only once the .env sets it up (MEDIA_ROOT or an
  // explicit provider), so a server without media settings still starts; its uploads then fail with
  // "storage not configured" instead of going anywhere else. Once set up (or the KYC lock is on) the config must
  // stay valid so existing server files remain readable.
  const explicitServer = String(env.MEDIA_PROVIDER_DEFAULT || '').trim() === 'server' || Object.values(config.providers).includes('server');
  if (explicitServer || config.legacyReadMap || config.kycLocked || config.root) {
    assertServerStorageConfig(config);
    // The e-book and service-document stores otherwise fall back to backend/private-data
    // (inside the repository) whenever NODE_ENV is not "production".
    for (const name of ['EBOOK_STORAGE_DIR', 'SERVICE_STORAGE_DIR']) {
      const dir = String(env[name] || '').trim();
      if (!dir || !path.isAbsolute(dir) || inside(PROJECT_ROOT, path.resolve(dir))) {
        throw configError(`${name} must be an absolute directory outside the repository when server media storage is configured.`);
      }
    }
  }
  return config;
};

export const MEDIA_PROJECT_ROOT = PROJECT_ROOT;
