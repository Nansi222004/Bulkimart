const PRODUCTION_NAMES = ['production', 'prod', 'deployment-production'];
const PRODUCTION_KEYS = ['NODE_ENV', 'DEPLOYMENT_ENV', 'APP_ENV', 'VERCEL_ENV', 'RENDER_ENV'];

export const isProductionDeployment = (env = process.env) => PRODUCTION_KEYS
  .some((key) => PRODUCTION_NAMES.includes(String(env[key] || '').trim().toLowerCase()));

/**
 * The one rule for which Razorpay mode may take or refund money (shop recovery, parcels, GST help, services, ads).
 *
 * RAZORPAY_MODE is the explicit switch: `live` works wherever it is set on purpose, whatever NODE_ENV says, and
 * `test` is refused on a production deployment. An unset mode is never treated as live.
 */
export const razorpayModeAllowed = (env = process.env) => env.PAYMENT_GATEWAY === 'razorpay'
  && (env.RAZORPAY_MODE === 'live' || (env.RAZORPAY_MODE === 'test' && !isProductionDeployment(env)));

/** The key itself must belong to that mode, so a live key can never run under `test` or the other way round. */
export const razorpayKeyMatchesMode = (env = process.env) => ['live', 'test'].includes(env.RAZORPAY_MODE)
  && Boolean(env.RAZORPAY_KEY_ID?.startsWith(`rzp_${env.RAZORPAY_MODE}_`));
