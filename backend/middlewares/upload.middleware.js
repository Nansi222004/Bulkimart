import multer from 'multer';

// Memory storage to preserve file as Buffer for direct streaming to Cloudinary
const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  const allowedMimeTypes = [
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/svg+xml',
    'application/pdf'
  ];
  
  if (allowedMimeTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(Object.assign(
      new Error('Invalid file type. Only JPEG, PNG, WEBP images and PDF documents are allowed.'),
      { status: 400 },
    ), false);
  }
};

/**
 * Content check after multer (audit I7): the declared MIME type comes from the client, so the bytes must match it.
 * Raster images and PDFs are checked by their file signature; SVG (served from Cloudinary as an image) must be
 * plain markup with no script, event handlers, javascript: URLs or embedded HTML.
 */
const SIGNATURES = {
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
  'application/pdf': (b) => b.length > 5 && b.toString('latin1', 0, 5) === '%PDF-',
  'image/svg+xml': (b) => {
    const text = b.toString('utf8');
    return /<svg[\s>]/i.test(text) && !/<script|<foreignObject|\son\w+\s*=|javascript:|<iframe|<embed|<object/i.test(text);
  },
};
export const fileContentMatches = (file) => {
  const check = SIGNATURES[file?.mimetype];
  return Boolean(check && Buffer.isBuffer(file.buffer) && check(file.buffer));
};
const uploadedFiles = (req) => [req.file, ...(Array.isArray(req.files) ? req.files : Object.values(req.files || {}).flat())].filter(Boolean);
/** Wraps a multer middleware so every stored file's bytes must match its declared type. */
export const withContentCheck = (middleware) => (req, res, next) => middleware(req, res, (error) => {
  if (error) return next(error);
  const bad = uploadedFiles(req).find((file) => !fileContentMatches(file));
  if (bad) return next(Object.assign(new Error(`The file "${String(bad.originalname || 'upload').slice(0, 80)}" is not a valid ${bad.mimetype} file.`), { status: 400 }));
  next();
});

const limits = {
  fileSize: 5 * 1024 * 1024 // 5 MB limit
};

const upload = multer({
  storage,
  fileFilter,
  limits
});

export const uploadSingle = (fieldName) => withContentCheck(upload.single(fieldName));
export const uploadBannerImage = withContentCheck(multer({ storage, limits, fileFilter: (_req, file, cb) => {
  const allowed = { 'image/jpeg': /\.jpe?g$/i, 'image/png': /\.png$/i, 'image/webp': /\.webp$/i };
  cb(allowed[file.mimetype]?.test(file.originalname) ? null : Object.assign(new Error('Banner artwork must be JPEG, PNG or WebP'), { status: 400 }), true);
} }).single('image'));
export const uploadMultiple = (fieldName, maxCount = 5) => withContentCheck(upload.array(fieldName, maxCount));
export const uploadFields = (fieldsArray) => withContentCheck(upload.fields(fieldsArray));
// Product visual assets must never accept PDF files; actual e-book bytes use
// the separate private-storage route, never this Cloudinary image pipeline.
export const isProductImageMime = (mimeType) => ['image/jpeg', 'image/png', 'image/webp', 'image/svg+xml'].includes(mimeType);

const productImageUpload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!isProductImageMime(file.mimetype)) {
      return cb(Object.assign(new Error('Product photos must be JPEG, PNG, WEBP, or SVG images'), { status: 400 }));
    }
    cb(null, true);
  },
});
export const uploadProductImages = (fieldName, maxCount = 5) => withContentCheck(productImageUpload.array(fieldName, maxCount));

// Review photos travel as files rather than base64 inside the small JSON body.
const reviewImageUpload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 4, fields: 2, fieldSize: 100 * 1024 },
  fileFilter: (_req, file, cb) => cb(['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)
    ? null : Object.assign(new Error('Review photos must be JPG, PNG or WEBP images.'), { status: 400 }), true),
}).array('images', 4);
export const uploadReviewImages = (req, res, next) => reviewImageUpload(req, res, error => {
  if (error?.code === 'LIMIT_FILE_SIZE') return next(Object.assign(new Error('Each review photo must be 5 MB or smaller.'), { status: 413 }));
  if (['LIMIT_FILE_COUNT', 'LIMIT_UNEXPECTED_FILE'].includes(error?.code)) return next(Object.assign(new Error('You can upload up to 4 review photos.'), { status: 400 }));
  if (error) return next(error);
  const bad = uploadedFiles(req).find((file) => !fileContentMatches(file));
  next(bad ? Object.assign(new Error('Review photos must be real JPG, PNG or WEBP images.'), { status: 400 }) : undefined);
});
const bulkFiles = multer({ storage, limits: { fileSize: 50 * 1024 * 1024, files: 2 }, fileFilter: (_req, file, cb) => {
  const valid = file.fieldname === 'excelFile' ? /\.(xlsx|csv)$/i.test(file.originalname) : file.fieldname === 'zipFile' && /\.zip$/i.test(file.originalname);
  cb(valid ? null : Object.assign(new Error(file.fieldname === 'excelFile' ? 'Product sheet must be an .xlsx or .csv file.' : 'Product images must be a .zip archive.'), { status: 400 }), valid);
} }).fields([
  { name: 'excelFile', maxCount: 1 },
  { name: 'zipFile', maxCount: 1 }
]);
export const uploadBulkFiles = (req, res, next) => bulkFiles(req, res, error => {
  if (error?.code === 'LIMIT_FILE_SIZE') return next(Object.assign(new Error('Image ZIP must be 50 MB or smaller; product sheet must be 10 MB or smaller.'), { status: 413 }));
  if (!error && req.files?.excelFile?.[0]?.size > 10 * 1024 * 1024) return next(Object.assign(new Error('Product sheet must be 10 MB or smaller.'), { status: 413 }));
  next(error);
});

// One file for a category-attribute field (image or document) or a variant photo. Content is re-checked by the media service.
const catalogFileUpload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 3, fieldSize: 1024 },
  fileFilter: (_req, file, cb) => cb(['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.mimetype)
    ? null : Object.assign(new Error('Upload a JPG, PNG, WEBP image or a PDF.'), { status: 400 }), true),
}).single('file');
export const uploadCatalogFile = (req, res, next) => catalogFileUpload(req, res, (error) => {
  if (error?.code === 'LIMIT_FILE_SIZE') return next(Object.assign(new Error('The file must be 5 MB or smaller.'), { status: 413 }));
  next(error);
});

// One product video (MP4). Written to a temporary file, not memory: a 50 MB clip per request would
// otherwise sit in RAM. The controller moves it into media storage and always deletes the temp file.
const productVideoUpload = multer({
  storage: multer.diskStorage({}), // OS temp directory, random file name
  limits: { fileSize: 50 * 1024 * 1024, files: 1, fields: 2, fieldSize: 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /^video\/(mp4|x-m4v)$/i.test(file.mimetype) || /\.(mp4|m4v)$/i.test(file.originalname || '');
    cb(ok ? null : Object.assign(new Error('Upload the video as an MP4 file.'), { status: 400 }), ok);
  },
}).single('video');
export const uploadProductVideoFile = (req, res, next) => productVideoUpload(req, res, (error) => {
  if (error?.code === 'LIMIT_FILE_SIZE') return next(Object.assign(new Error('The video must be 50 MB or smaller.'), { status: 413 }));
  next(error);
});

// One training video (MP4, admin only), to a temporary file like product videos; up to 300 MB.
const trainingVideoUpload = multer({
  storage: multer.diskStorage({}),
  limits: { fileSize: 300 * 1024 * 1024, files: 1, fields: 2, fieldSize: 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /^video\/(mp4|x-m4v)$/i.test(file.mimetype) || /\.(mp4|m4v)$/i.test(file.originalname || '');
    cb(ok ? null : Object.assign(new Error('Upload the video as an MP4 file.'), { status: 400 }), ok);
  },
}).single('video');
export const uploadTrainingVideoFile = (req, res, next) => trainingVideoUpload(req, res, (error) => {
  if (error?.code === 'LIMIT_FILE_SIZE') return next(Object.assign(new Error('The video must be 300 MB or smaller.'), { status: 413 }));
  next(error);
});

// Bulkimart Pickup request: one invoice / delivery challan (PDF, JPG or PNG, ≤ 5 MB) plus the request as a JSON
// `payload` field. Kept in memory and written to private storage (services/serviceStorage.service.js), which
// re-checks the file's real type; never public, never Cloudinary.
const pickupInvoiceUpload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 2, fieldSize: 64 * 1024 },
  fileFilter: (_req, file, cb) => cb(['image/jpeg', 'image/png', 'application/pdf'].includes(file.mimetype)
    ? null : Object.assign(new Error('Attach the invoice or challan as a PDF, JPG or PNG.'), { status: 400 }), true),
}).single('invoice');
export const uploadPickupInvoice = (req, res, next) => pickupInvoiceUpload(req, res, (error) => {
  if (error?.code === 'LIMIT_FILE_SIZE') return next(Object.assign(new Error('The invoice or challan must be 5 MB or smaller.'), { status: 413 }));
  if (error?.code?.startsWith?.('LIMIT_')) return next(Object.assign(new Error('Send one invoice or challan with the pickup request.'), { status: 400 }));
  next(error);
});

// Brand registration: the trademark certificate / application receipt (`proof`) and, for an authorised reseller,
// the owner's authorisation letter (`authorisation`), plus the form as a JSON `payload` field. PDF, JPG or PNG,
// up to 5 MB each; written to private storage by services/sellerBrand.service.js (never public, never Cloudinary).
const brandDocumentUpload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 2, fields: 2, fieldSize: 64 * 1024 },
  fileFilter: (_req, file, cb) => cb(['image/jpeg', 'image/png', 'application/pdf'].includes(file.mimetype)
    ? null : Object.assign(new Error('Attach the trademark documents as PDF, JPG or PNG.'), { status: 400 }), true),
}).fields([{ name: 'proof', maxCount: 1 }, { name: 'authorisation', maxCount: 1 }]);
export const uploadBrandDocuments = (req, res, next) => brandDocumentUpload(req, res, (error) => {
  if (error?.code === 'LIMIT_FILE_SIZE') return next(Object.assign(new Error('Each document must be 5 MB or smaller.'), { status: 413 }));
  if (error?.code?.startsWith?.('LIMIT_')) return next(Object.assign(new Error('Attach one proof document and, if needed, one authorisation letter.'), { status: 400 }));
  next(error);
});

// Admin / staff profile picture: JPEG, PNG or WebP only, max 2 MB; stored on our own server (never Cloudinary).
export const ADMIN_AVATAR_MAX_BYTES = 2 * 1024 * 1024;
const adminAvatarUpload = multer({
  storage,
  limits: { fileSize: ADMIN_AVATAR_MAX_BYTES, files: 1, fields: 2, fieldSize: 1024 },
  fileFilter: (_req, file, cb) => cb(['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)
    ? null : Object.assign(new Error('Profile picture must be a JPEG, PNG or WebP image.'), { status: 400 }), true),
}).single('avatar');
export const uploadAdminAvatar = (req, res, next) => adminAvatarUpload(req, res, (error) => {
  if (error?.code === 'LIMIT_FILE_SIZE') return next(Object.assign(new Error('Profile picture must be 2 MB or smaller.'), { status: 413 }));
  if (error?.code?.startsWith?.('LIMIT_')) return next(Object.assign(new Error('Upload one image file as avatar.'), { status: 400 }));
  if (error) return next(error);
  const bad = uploadedFiles(req).find((file) => !fileContentMatches(file));
  if (bad) return next(Object.assign(new Error('Profile picture must be a valid JPEG, PNG or WebP image.'), { status: 400 }));
  next();
});
