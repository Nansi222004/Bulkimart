// Centralized Error Handling Middleware
export const errorHandler = (err, req, res, next) => {
  // Precedence: an explicit err.status (from utils/response.js httpError) wins,
  // then a status already set on the response, then 500.
  // Note: res.statusCode defaults to 200, and a controller may have set 201 before
  // throwing — treat any 2xx as "no error status was set".
  let statusCode = err.status || err.statusCode;
  let publicMessage = err.message || 'Internal Server Error';
  if (!statusCode) {
    statusCode = res.statusCode >= 400 ? res.statusCode : 500;
  }

  // Mongoose-specific errors mapped to sensible HTTP codes
  if (err.name === 'ValidationError') statusCode = 400;
  if (err.name === 'CastError') statusCode = 400;
  if (err.name === 'VersionError') { statusCode = 409; publicMessage = 'This record changed. Reload before saving.'; }
  if (err.code === 11000) {
    statusCode = 409;
    const duplicateFields = Object.keys(err.keyPattern || {});
    if (duplicateFields.includes('email') && err.keyValue?.email == null) {
      publicMessage = 'Seller registration is temporarily unavailable. Please try again later or contact support.';
    } else if (duplicateFields.includes('email')) {
      publicMessage = req.originalUrl?.includes('/sellers')
        ? 'This email address is already associated with another seller profile. Sign in or use account recovery if it is yours.'
        : 'An account already uses this email address. Sign in or use account recovery if it is yours.';
    } else if (duplicateFields.includes('userId')) {
      publicMessage = 'A seller profile already exists for this account. Please sign in to your seller account.';
    } else if (duplicateFields.includes('phone') && req.originalUrl?.includes('/sellers')) {
      publicMessage = 'This mobile number is already linked to a seller profile. Please sign in or use account recovery.';
    } else {
      publicMessage = 'A record with these details already exists. Please review the information and try again.';
    }
  }
  if (err.name === 'MulterError') statusCode = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
  if (['ENOSPC', 'EACCES', 'EPERM', 'EROFS'].includes(err.code)) {
    statusCode = 503;
    publicMessage = 'Private e-book storage is unavailable. Check local storage configuration and permissions.';
  }

  if (req.requestId && req.method === 'POST' && /^\/api\/orders(?:\/unified)?\/?$/.test(req.originalUrl?.split('?')[0] || '')) {
    // Correlatable diagnostics with no identities, bodies, keys, money or raw
    // database/provider errors. Log only bounded internal classifications.
    console.warn(JSON.stringify({ event: 'checkout_failed', requestId: req.requestId, status: statusCode,
      code: /^[A-Z_]{1,64}$/.test(err.meta?.code || '') ? err.meta.code : 'CHECKOUT_FAILED',
      ...(err.code === 11000 ? { databaseConflict: true } : {}) }));
  }
  // Stack traces never go to the client, whatever NODE_ENV says. Server faults are logged here instead, as code
  // locations only: no message, body, query string, link code or identity, which could hold personal data.
  if (statusCode >= 500 && process.env.NODE_ENV !== 'test') {
    console.error(JSON.stringify({ event: 'request_failed', requestId: req.requestId, status: statusCode, method: req.method,
      path: String(req.originalUrl || '').split('?')[0].replace(/[^/]{25,}/g, ':hidden'), error: err.name,
      at: String(err.stack || '').split('\n').filter((line) => /^\s+at /.test(line)).slice(0, 6).map((line) => line.trim()) }));
  }
  res.status(statusCode).json({
    success: false,
    data: null,
    message: publicMessage,
    meta: { ...(err.meta || {}), ...(req.requestId ? { requestId: req.requestId } : {}) },
  });
};

// Async Handler wrapper to avoid try-catch blocks in controllers
export const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};
