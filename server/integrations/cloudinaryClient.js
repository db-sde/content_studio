// Cloudinary: where the Hero / Certificate images writers upload are kept. The field stores the
// image's Cloudinary HTTPS address; nothing goes to WordPress until the page is published (see
// attachImage in wordpressClient.js). Same account as the image_pipeline service.
import crypto from 'node:crypto';
import { v2 as cloudinary } from 'cloudinary';
import { config } from '../config.js';

// cloudinary://<api_key>:<api_secret>@<cloud_name> -> its three parts.
function credentials() {
  const c = config.cloudinary;
  if (c.url) {
    try {
      const u = new URL(c.url);
      if (u.protocol === 'cloudinary:' && u.hostname && u.username && u.password) {
        return { cloud_name: u.hostname, api_key: decodeURIComponent(u.username), api_secret: decodeURIComponent(u.password) };
      }
    } catch { /* fall through to the separate values */ }
  }
  if (c.cloudName && c.apiKey && c.apiSecret) return { cloud_name: c.cloudName, api_key: c.apiKey, api_secret: c.apiSecret };
  return null;
}

let uploaderForTests = null;
// Tests stand in for Cloudinary: fn(buffer, options) -> what Cloudinary's upload returns. null to undo.
export function __setCloudinaryUploaderForTests(fn) {
  uploaderForTests = fn;
}

export function isCloudinaryConfigured() {
  return Boolean(uploaderForTests || credentials());
}

export const CLOUDINARY_NOT_CONFIGURED = 'Image uploads are off: Cloudinary isn\'t set up on the server. Ask an Admin to add CLOUDINARY_URL ' +
  '(or CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET) to the server\'s environment on Render - the same ' +
  'values the image service uses - and redeploy.';

// Uploads one image. `name` becomes part of its public ID (made unique, so two uploads called
// "hero.jpg" never replace each other's file). -> { url, publicId, width, height, bytes, format }.
// Throws (status 502) when Cloudinary refuses or doesn't answer: never a local fallback address,
// which would be dead once published.
export async function uploadImageToCloudinary(buffer, { name }) {
  const creds = credentials();
  if (!uploaderForTests && !creds) {
    const err = new Error(CLOUDINARY_NOT_CONFIGURED); err.status = 503; err.code = 'cloudinary_not_configured'; throw err;
  }
  const options = {
    folder: config.cloudinary.folder,
    public_id: `${name}-${crypto.randomBytes(4).toString('hex')}`,
    overwrite: false,
    resource_type: 'image',
    timeout: config.limits.cloudinaryTimeoutMs
  };
  let result;
  try {
    result = uploaderForTests
      ? await uploaderForTests(buffer, options)
      : await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream({ ...options, ...creds, secure: true }, (error, res) => (error ? reject(error) : resolve(res)));
        stream.end(buffer);
      });
  } catch (e) {
    const reason = e?.message || e?.error?.message || String(e);
    const err = new Error(`Cloudinary didn't take the image (${reason}). Try again; if it keeps failing, check the Cloudinary account.`);
    err.status = 502;
    throw err;
  }
  const url = result?.secure_url || result?.url;
  if (!url) {
    const err = new Error('Cloudinary answered without an address for the image. Try again.'); err.status = 502; throw err;
  }
  return { url, publicId: result.public_id, width: result.width ?? null, height: result.height ?? null, bytes: result.bytes ?? null, format: result.format ?? null };
}
