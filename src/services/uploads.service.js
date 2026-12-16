import crypto from 'node:crypto';
import { db } from '../config/db.js';
import { badRequest } from '../utils/errors.js';
import { detectImage } from '../utils/storage.js';

/**
 * Public uploads (room and menu photos), kept in the database table uploaded_files so they survive
 * redeploys on hosts with a temporary disk (Render). Served at /uploads/<filename>.
 */

const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const SAFE_NAME = /^[a-z0-9-]+\.(jpg|png|webp)$/;

/** Stores a base64 data-URL image. Returns { url, filename, sizeBytes }. */
export async function savePublicPhoto(dataUrl, prefix = 'photo') {
  if (!dataUrl || typeof dataUrl !== 'string') throw badRequest('Invalid data URL');
  const matches = dataUrl.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/s);
  if (!matches) throw badRequest('Image must be a valid base64 data URL (e.g. data:image/jpeg;base64,...)');

  const buffer = Buffer.from(matches[1], 'base64');
  if (buffer.length > MAX_PHOTO_BYTES) throw badRequest('Each photo must be 8 MB or smaller');
  // /uploads is public, so trust the file's real bytes, never the declared type (an SVG could carry script)
  const kind = detectImage(buffer);
  if (!kind || kind.ext === 'heic') throw badRequest('Photos must be JPEG, PNG or WebP images');

  const filename = `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${kind.ext}`;
  await db('uploaded_files').insert({ filename, content_type: kind.type, size_bytes: buffer.length, data: buffer });
  return { url: `/uploads/${filename}`, filename, sizeBytes: buffer.length };
}

/** Express handler for GET /uploads/:filename (after the on-disk folder found nothing). */
export async function serveUploadedFile(req, res, next) {
  const { filename } = req.params;
  if (!SAFE_NAME.test(filename)) return next();
  try {
    // Read as "bytes": knexfile's typeCast turns columns named "data" (JSON elsewhere) into text
    const file = await db('uploaded_files').where({ filename }).first('content_type', 'data as bytes');
    if (!file) return next();
    // A filename is never reused, so the photo can be cached for good
    res.setHeader('Content-Type', file.content_type);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(file.bytes);
  } catch (err) {
    next(err);
  }
}
