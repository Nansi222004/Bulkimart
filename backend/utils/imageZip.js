import JSZip from 'jszip';
import { httpError } from './response.js';

/** Pictures of an uploaded ZIP, by lower-case file name (with and without its folder). */
export async function readImageZip(zipFile, types = /\.(jpe?g|png|webp|gif)$/i) {
  const images = new Map();
  if (!zipFile) return images;
  if (!/\.zip$/i.test(zipFile.originalname) || !zipFile.buffer.length) throw httpError(400, 'Choose a non-empty .zip image archive.');
  try {
    const archive = await JSZip.loadAsync(zipFile.buffer, { checkCRC32: true });
    let bytes = 0;
    for (const file of Object.values(archive.files)) {
      // Skip folders and the hidden files macOS adds to ZIPs (__MACOSX/, ._photo.jpg).
      if (file.dir || /(^|\/)(__MACOSX\/|\._)/.test(file.name) || !types.test(file.name)) continue;
      const buffer = await file.async('nodebuffer'); bytes += buffer.length;
      if (bytes > 100 * 1024 * 1024) throw Error('Extracted images exceed 100 MB.');
      images.set(file.name.toLowerCase(), buffer); images.set(file.name.split('/').pop().toLowerCase(), buffer);
    }
  } catch (error) { throw httpError(400, 'Could not read image ZIP. Upload a valid ZIP archive. ' + error.message); }
  return images;
}
