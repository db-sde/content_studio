// What an uploaded Hero / Certificate image really is, from its bytes - the extension alone is only
// what the file is called. The same types the micro app allowed: .jpg .jpeg .png .gif .webp .svg.

export const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg'];

const TYPES = {
  jpeg: { mime: 'image/jpeg', ext: '.jpg', extensions: ['.jpg', '.jpeg'], label: 'JPEG' },
  png: { mime: 'image/png', ext: '.png', extensions: ['.png'], label: 'PNG' },
  gif: { mime: 'image/gif', ext: '.gif', extensions: ['.gif'], label: 'GIF' },
  webp: { mime: 'image/webp', ext: '.webp', extensions: ['.webp'], label: 'WebP' },
  svg: { mime: 'image/svg+xml', ext: '.svg', extensions: ['.svg'], label: 'SVG' }
};

const startsWith = (buf, bytes, offset = 0) => buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);

// -> one of TYPES (with its key as `type`), or null when the bytes are none of the allowed images.
export function sniffImage(buf) {
  if (!buf || !buf.length) return null;
  let type = null;
  if (startsWith(buf, [0xff, 0xd8, 0xff])) type = 'jpeg';
  else if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) type = 'png';
  else if (startsWith(buf, [0x47, 0x49, 0x46, 0x38]) && (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61) type = 'gif';
  else if (startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && startsWith(buf, [0x57, 0x45, 0x42, 0x50], 8)) type = 'webp';
  else {
    // SVG is text: an optional BOM, XML declaration, comments and doctype, then the <svg> element.
    const head = buf.subarray(0, 4096).toString('utf8').replace(/^\uFEFF/, '');
    const rest = head.replace(/^\s*(<\?xml[\s\S]*?\?>\s*)?((<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)\s*)*/i, '');
    if (/^<svg[\s>]/i.test(rest)) type = 'svg';
  }
  return type ? { type, ...TYPES[type] } : null;
}

export function extensionOf(filename) {
  const m = /\.[a-z0-9]+$/i.exec(String(filename || ''));
  return m ? m[0].toLowerCase() : '';
}

// The checks an upload must pass, in the order a writer can act on them. -> { ok: true, image } or
// { ok: false, status, error }.
export function checkImageUpload({ filename, buffer, maxBytes }) {
  const ext = extensionOf(filename);
  const allowed = IMAGE_EXTENSIONS.join(', ');
  if (!IMAGE_EXTENSIONS.includes(ext)) {
    return { ok: false, status: 415, error: `"${filename || 'This file'}" isn't an allowed image. Use ${allowed}.` };
  }
  if (!buffer || !buffer.length) return { ok: false, status: 400, error: `"${filename}" is empty (0 bytes) - choose the image again.` };
  if (buffer.length > maxBytes) return { ok: false, status: 413, error: `"${filename}" is ${formatBytes(buffer.length)} - the limit is ${formatBytes(maxBytes)}. Make it smaller and try again.` };
  const image = sniffImage(buffer);
  if (!image) return { ok: false, status: 415, error: `"${filename}" is named ${ext} but isn't an image file. Use ${allowed}.` };
  if (!image.extensions.includes(ext)) {
    return { ok: false, status: 415, error: `"${filename}" is named ${ext} but is really a ${image.label} file. Rename it to ${image.ext} and upload it again.` };
  }
  return { ok: true, image };
}

export function formatBytes(n) {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n % (1024 * 1024) === 0 ? 0 : 1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} bytes`;
}

// "Online MBA in Marketing & Finance" -> "online-mba-in-marketing-and-finance" (WordPress file names).
export function slugify(text) {
  return String(text || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 80).replace(/-+$/, '') || 'page';
}

// The extension for a Content-Type WordPress will get (downloads from Cloudinary).
export function extensionForMime(mime) {
  const m = String(mime || '').split(';')[0].trim().toLowerCase();
  const found = Object.values(TYPES).find(t => t.mime === m);
  return found ? found.ext : null;
}
