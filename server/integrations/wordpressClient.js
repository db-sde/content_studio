import http from 'node:http';
import https from 'node:https';
import { config, assertWordpressConfigured } from '../config.js';
import { mapToWordPress, conformToSchema, pickLinkedPost, pageTitle, sameOnPage, wordpressSlug, htmlToText, LINKED_FIELDS, IMAGE_LABELS } from './wordpressAcf.js';
import { sniffImage, extensionForMime, slugify, formatBytes } from '../utils/imageFiles.js';
import { isSummaryPageType } from '../../src/config/summaryPages.js';
import { decodeText } from '../../src/config/textEntities.js';

// The only file that talks to WordPress directly. Authenticates with an Application Password
// (WP Admin > Users > profile > Application Passwords) via HTTP Basic auth — this is WordPress's
// own supported mechanism for this exact use case (a script publishing on a user's behalf) and
// needs no plugin beyond WordPress core (5.6+).
function authHeader({ appUser, appPassword }) {
  const token = Buffer.from(`${appUser}:${appPassword}`).toString('base64');
  return `Basic ${token}`;
}

function postTypeSlug(pageType) {
  const slug = config.wordpress.postTypeSlugs[pageType];
  if (!slug) throw new Error(`No WordPress post type configured for page type "${pageType}"`);
  return slug;
}

// WordPress's own messages ("You are not currently logged in.") don't say what to fix, and the
// fix is almost never in this app - so name the actual cause and where it gets fixed. WordPress
// always answers its REST API with JSON carrying a `code`; a refusal without one came from
// something in front of it (Cloudflare, a server firewall), and the WordPress user's role has
// nothing to do with it.
export function explainWordPressError(status, body, slug, via = {}) {
  const code = body?.code;
  const [user, password] = [`${via.settings || 'WORDPRESS'}_APP_USER`, `${via.settings || 'WORDPRESS'}_APP_PASSWORD`];
  if (!code && (status === 401 || status === 403 || status === 429 || status === 503)) {
    const ray = via.cfRay ? ` Cloudflare ray ID: ${via.cfRay}.` : '';
    return `The request was blocked before it reached WordPress (${status}${via.cfMitigated ? `, Cloudflare ${via.cfMitigated}` : ''}) - ` +
      `${via.server === 'cloudflare' ? 'by Cloudflare' : 'by a firewall on the site\'s server'}, not by WordPress, so the user's role isn't the problem. ` +
      'Whoever manages the site needs to let the Content Studio server through: a Cloudflare WAF "Skip" rule (or allowlist of ' +
      'the Render server\'s outbound IPs) for requests to /wp-json/. Its requests identify themselves as "DegreeBaba-Content-Studio".' +
      `${ray} Nothing was published.`;
  }
  // What WordPress says whenever it ends up treating the request as logged out. On the DegreeBaba
  // site that includes a wrong application password (it doesn't say "incorrect password"), so
  // the credentials are the first thing to check, the Authorization header the second.
  if (code === 'rest_not_logged_in' || (status === 401 && code === 'rest_cannot_create')) {
    return `WordPress did not accept the login. Most often ${user} / ${password} on the server ` +
      "don't match: the user must be the WordPress login username, and the password an Application Password created for " +
      'that same user (WP Admin > Users > Profile > Application Passwords). If they do match, the site\'s server may be ' +
      'dropping the "Authorization" header (WP Admin > Tools > Site Health shows whether it arrives). Nothing was published.';
  }
  if (code === 'invalid_username' || code === 'incorrect_password' || code === 'application_passwords_disabled') {
    return `WordPress refused the login (${code}). Check ${user} and ${password} on the server - ` +
      'the password must be an Application Password from WP Admin > Users > Profile, not the normal login password. Nothing was published.';
  }
  if (code === 'rest_cannot_create' || code === 'rest_cannot_edit' || code === 'rest_cannot_publish') {
    return `WordPress logged in as ${user} but won't let that user publish "${slug}" pages (${code}). ` +
      "Check the user's role, and that this post type's capabilities allow it. Nothing was published.";
  }
  if (code === 'rest_invalid_param') {
    // WordPress's top-level message is just "Invalid parameter(s): acf"; which field and why is in
    // data.params / data.details.
    const params = body?.data?.params || {};
    const details = Object.entries(body?.data?.details || {}).map(([k, v]) => `${k}: ${v?.message || v?.code || ''}`);
    const reasons = [...Object.entries(params).map(([k, v]) => `${k}: ${v}`), ...details].join('; ');
    return `WordPress rejected some field values${reasons ? ` - ${reasons}` : ''}. Nothing was made live.`;
  }
  if (code === 'rest_no_route' || (status === 404 && !code)) {
    return `WordPress has no "${slug}" post type in its REST API. Set the WORDPRESS_POST_TYPE_* variables to the site's own names ` +
      '(listed under "rest_base" at <site>/wp-json/wp/v2/types). Nothing was published.';
  }
  return body?.message || `WordPress REST API request failed (${status})`;
}

const USER_AGENT = 'DegreeBaba-Content-Studio (+publishing via the WordPress REST API)';

// Node's built-in http(s) client rather than global fetch: fetch adds browser-style headers on its
// own (sec-fetch-mode: cors, accept-language: *), which next to a non-browser User-Agent can trip
// Cloudflare's bot scoring. This sends only the headers given, plus Host and Connection, which Node
// adds for transport. http: is only for the local stand-in WordPress the tests run against.
// Resolves with { status, headers, text }. If `signal` fires, it rejects with the signal's reason
// (a TimeoutError for AbortSignal.timeout), even when the response had already started arriving.
function sendRequest(url, { method, headers, body, signal }) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === 'http:' ? http : https;
    const fail = (e) => reject(signal?.aborted ? signal.reason : e);
    const req = transport.request(target, { method, headers, signal }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', fail);
    });
    req.on('error', fail);
    req.end(body);
  });
}

// One call to the site's REST API. Throws a WordPressError for a non-2xx answer, after logging
// everything the site's host needs to find it (Cloudflare ray ID etc.). Its `status` - what our own
// API answers with - is 502: WordPress's own code stays in `wpStatus`, since passing e.g. its 401
// through would look to the browser like the user's own session had expired.
class WordPressError extends Error {
  constructor(message, { status, code, body }) {
    super(message);
    this.status = 502;
    this.wpStatus = status;
    this.code = code;
    this.body = body;
  }
}

// Cloudflare's bot check doesn't score every request the same: a request from this server that it
// challenges may go through a few seconds later (a publish was challenged on one day and went
// through on the next). A challenged request never reached WordPress, so sending it once more can't
// create anything twice. Only once: a block that persists needs the site's Cloudflare rule.
let challengeRetryDelayMs = 3000;
export function __setChallengeRetryDelayForTests(ms) {
  challengeRetryDelayMs = ms;
}

const isCloudflareChallenge = (res) => Boolean(res.headers['cf-mitigated'])
  || ([403, 429, 503].includes(res.status) && res.headers.server === 'cloudflare' && !/^\s*[{[]/.test(res.text));

// `json`: a JSON body. `body` + `headers`: a raw body (a file for the media library) with its own
// Content-Type / Content-Disposition. `site`: which website, with its login: the pages' own, or the blogs'
// (config.blogs.wordpress, see wordpressPosts.js). `api`: whose part of the REST API, WordPress's own or a plugin's.
export async function wpRequest(method, path, { json, body: rawBody, headers: extraHeaders = {}, slug, site = config.wordpress, api = 'wp/v2' } = {}) {
  const url = `${site.siteUrl}/wp-json/${api}/${path}`;
  const payload = rawBody !== undefined ? rawBody : json === undefined ? undefined : JSON.stringify(json);
  const send = async () => {
    try {
      return await sendRequest(url, {
        method,
        headers: {
          ...(json === undefined || rawBody !== undefined ? {} : { 'Content-Type': 'application/json' }),
          ...extraHeaders,
          Accept: '*/*',
          Authorization: authHeader(site),
          // Named, so the site's firewall/Cloudflare rules can recognise and allow it.
          'User-Agent': USER_AGENT,
          // Set explicitly so a body goes as one sized message, not chunked.
          ...(payload === undefined ? {} : { 'Content-Length': Buffer.byteLength(payload) })
        },
        body: payload,
        // A slow or unreachable WordPress host must not hold the request open forever.
        signal: AbortSignal.timeout(config.limits.wordpressTimeoutMs)
      });
    } catch (e) {
      if (e.name === 'TimeoutError' || e.name === 'AbortError') {
        const err = new Error(`WordPress didn't respond within ${Math.max(1, Math.round(config.limits.wordpressTimeoutMs / 1000))}s - nothing was published; try again.`);
        err.status = 504;
        throw err;
      }
      throw e;
    }
  };

  let res = await send();
  if (isCloudflareChallenge(res)) {
    console.warn(`[wordpress] Cloudflare challenged ${method} ${url} (cf-ray=${res.headers['cf-ray'] || '-'}); trying once more in ${challengeRetryDelayMs}ms`);
    await new Promise(resolve => setTimeout(resolve, challengeRetryDelayMs));
    res = await send();
  }

  const { text } = res;
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON: didn't come from WordPress (see explainWordPressError) */ }

  if (res.status < 200 || res.status > 299) {
    const via = { server: res.headers.server || null, cfRay: res.headers['cf-ray'] || null, cfMitigated: res.headers['cf-mitigated'] || null, settings: site.settings };
    // Everything the site's host needs to find the block in their own logs.
    console.error(`[wordpress] ${res.status} from ${method} ${url}: code=${body?.code || '-'} server=${via.server || '-'} cf-ray=${via.cfRay || '-'} cf-mitigated=${via.cfMitigated || '-'} body=${text.replace(/\s+/g, ' ').slice(0, 300)}`);
    throw new WordPressError(explainWordPressError(res.status, body, slug || path.split('/')[0], via), { status: res.status, code: body?.code, body });
  }
  return body;
}

// The post type's live ACF schema (field names, types, repeater columns), cached briefly: the site's
// field groups change from time to time, and publishing against a stale list is what breaks.
const SCHEMA_TTL_MS = 10 * 60 * 1000;
const schemaCache = new Map();

async function postTypeSchema(slug) {
  const cached = schemaCache.get(slug);
  if (cached && Date.now() - cached.at < SCHEMA_TTL_MS) return cached;
  const body = await wpRequest('OPTIONS', slug, { slug });
  const entry = { schema: body?.schema?.properties?.acf || null, topLevel: Object.keys(body?.schema?.properties || {}), at: Date.now() };
  schemaCache.set(slug, entry);
  return entry;
}
async function getAcfSchema(slug) {
  return (await postTypeSchema(slug)).schema;
}

// The site's ACF fields for a page type ({ name: JSON schema }), for the "→ WordPress" tags and the
// Admin's "Add field" list - null when WordPress isn't set up here or doesn't answer.
export async function getWordPressAcfProperties(pageType) {
  try {
    assertWordpressConfigured();
    const schema = await getAcfSchema(postTypeSlug(pageType));
    return schema?.properties || null;
  } catch (e) {
    console.warn(`[wordpress] couldn't read the ${pageType} field list:`, e.message || e);
    return null;
  }
}

export async function getWordPressFieldNames(pageType) {
  const props = await getWordPressAcfProperties(pageType);
  return props ? Object.keys(props) : null;
}

export function __clearWordPressCachesForTests() {
  schemaCache.clear();
}

// The status of a page published earlier ('publish', 'draft', 'trash'...), or null if it no longer exists.
async function getPostStatus(slug, postId) {
  try {
    const post = await wpRequest('GET', `${slug}/${postId}?context=edit&_fields=id,status`, { slug });
    return post?.status || null;
  } catch (e) {
    if (e.code === 'rest_post_invalid_id') return null;
    throw e;
  }
}

// Linked University / Linked Course: the name chosen in Content Studio -> the ID of that page on the
// site. Not found (not published to WordPress yet) or ambiguous -> left out, with a note; never
// sent as a blank, which would wipe a link set by hand in WordPress.
async function findLinkedPostIds(pageType, linkedNames, universityName) {
  const ids = {};
  const notes = [];
  // Resolve the university first: it narrows a course name shared by several universities.
  const keys = Object.keys(linkedNames).sort((a, b) => (a === 'linked_university' ? -1 : b === 'linked_university' ? 1 : 0));
  for (const key of keys) {
    const name = linkedNames[key];
    const targetType = LINKED_FIELDS[pageType][key];
    const slug = postTypeSlug(targetType);
    try {
      const posts = await wpRequest('GET', `${slug}?search=${encodeURIComponent(name)}&per_page=20&status=publish&_fields=id,title,acf`, { slug });
      // A course page's title may lead with its university ("LPU Online BA" for "Online BA").
      const names = targetType === 'course' ? [name, pageTitle('course', { program_name: name, university_name: universityName })] : name;
      const id = pickLinkedPost(posts, names, ids.linked_university);
      if (id) ids[key] = id;
      else notes.push(`${key} ("${name}" isn't a ${targetType} page on WordPress yet - publish it first, or link it in WordPress)`);
    } catch (e) {
      notes.push(`${key} (couldn't look up "${name}": ${e.message})`);
    }
  }
  return { ids, notes };
}

// Course and specialization pages are tagged with their university (the "institution" taxonomy) - the
// site's listings use it. A university the site has no tag for yet gets one (as the Micro Parser
// did); a site without the taxonomy is left alone. The "program" taxonomy is NOT set: the content
// team sets it (with the category page) by hand in WordPress, so a re-publish never touches it.
// degreeOf is kept for the field audit and tests.
const DEGREES = ['MBA', 'MCA', 'BBA', 'BCA', 'MCom', 'BCom', 'MSc', 'BSc', 'MA', 'BA', 'PGDM', 'DBA', 'PhD', 'MTech', 'BTech'];
const degreeRe = (d) => new RegExp(`\\b${d.split('').join('\\.?\\s?')}\\b`, 'i');
export function degreeOf(...texts) {
  const text = texts.filter(Boolean).join(' ');
  return DEGREES.find(d => degreeRe(d).test(text)) || null;
}
const termKey = (s) => String(s || '').toLowerCase().replace(/&amp;|&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+online$/, '').trim();

async function ensureTerm(taxonomy, name) {
  const terms = await wpRequest('GET', `${taxonomy}?search=${encodeURIComponent(name.trim().replace(/\s+online$/i, ''))}&per_page=100&_fields=id,name,slug`, { slug: taxonomy });
  const found = (terms || []).find(t => termKey(t.name) === termKey(name) || termKey(t.slug) === termKey(name));
  if (found) return found.id;
  return (await wpRequest('POST', taxonomy, { slug: taxonomy, json: { name } })).id;
}

// `available`: the post type's own top-level fields (from its schema) - a taxonomy the site doesn't
// attach to this page type isn't there, and isn't touched.
async function pageTerms(pageType, acfFields, available) {
  if (!['course', 'specialization'].includes(pageType)) return { terms: {}, notes: [] };
  const wanted = { institution: String(acfFields.university_name || '').replace(/\s+/g, ' ').trim() || null };
  const terms = {};
  const notes = [];
  for (const [taxonomy, name] of Object.entries(wanted)) {
    if (!name || !available.includes(taxonomy)) continue;
    try {
      terms[taxonomy] = [await ensureTerm(taxonomy, name)];
    } catch (e) {
      notes.push(`${taxonomy} tag "${name}" (couldn't set it: ${e.message})`);
    }
  }
  return { terms, notes };
}

// ── Images ───────────────────────────────────────────────────────────────────────────────────────
// WordPress needs its own media item for an image (a Featured Image, an ACF Image field): the file is
// fetched back from Cloudinary and uploaded to the media library at publish time, as the micro app did.

// Fetches an image field's file from Cloudinary - only from there (config.cloudinary.imageOrigins), so
// an address typed into a field can't make this server fetch anything else. -> { buffer, mime, ext }.
async function downloadImage(url) {
  let target;
  try { target = new URL(url); } catch { throw new Error('its address isn\'t a valid URL'); }
  if (!config.cloudinary.imageOrigins.includes(target.origin)) {
    throw new Error(`it isn't a Cloudinary image (${target.origin}) - upload it in Content Studio instead`);
  }
  let res;
  try {
    res = await fetch(target.href, { redirect: 'error', signal: AbortSignal.timeout(config.limits.cloudinaryTimeoutMs) });
  } catch (e) {
    throw new Error(e.name === 'TimeoutError' ? 'Cloudinary didn\'t send it in time' : `couldn't download it from Cloudinary (${e.message})`, { cause: e });
  }
  if (!res.ok) throw new Error(`couldn't download it from Cloudinary (HTTP ${res.status})`);
  const max = config.limits.imageUploadMaxBytes;
  if (Number(res.headers.get('content-length')) > max) throw new Error(`it's larger than ${formatBytes(max)}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error('Cloudinary sent an empty file');
  if (buffer.length > max) throw new Error(`it's larger than ${formatBytes(max)}`);
  // What the bytes are wins over what the header says.
  const sniffed = sniffImage(buffer);
  const mime = sniffed?.mime || String(res.headers.get('content-type') || '').split(';')[0].trim();
  const ext = sniffed?.ext || extensionForMime(mime);
  if (!ext) throw new Error(`Cloudinary sent something that isn't an image (${mime || 'no type'})`);
  return { buffer, mime, ext };
}

// One image field -> a WordPress media item's ID. `rememberedId`: the item this same image became on an
// earlier publish; reused while it still exists, so re-publishing doesn't add another copy. The file is
// named after the page ("<page-title>-hero.jpg") and its alt text is the page title.
// -> { id, reused }.
async function attachImage({ key, url }, { title, rememberedId }) {
  if (rememberedId) {
    try {
      const media = await wpRequest('GET', `media/${rememberedId}?context=edit&_fields=id`, { slug: 'media' });
      if (media?.id) return { id: Number(media.id), reused: true };
    } catch (e) {
      // Deleted from the media library since: upload it again. Anything else is a real failure.
      if (!(e.code === 'rest_post_invalid_id' || e.wpStatus === 404 || e.wpStatus === 410)) throw e;
    }
  }
  const file = await downloadImage(url);
  const filename = `${slugify(title)}-${key === 'hero_image' ? 'hero' : 'certificate'}${file.ext}`;
  const media = await wpRequest('POST', 'media', {
    slug: 'media',
    body: file.buffer,
    headers: { 'Content-Disposition': `attachment; filename="${filename}"`, 'Content-Type': file.mime }
  });
  if (!media?.id) throw new Error('WordPress didn\'t say which media item it made');
  try {
    await wpRequest('POST', `media/${media.id}`, { slug: 'media', json: { alt_text: title } });
  } catch (e) {
    // The image is in the library either way; only its alt text is missing.
    console.warn(`[wordpress] uploaded media ${media.id} but couldn't set its alt text: ${e.message}`);
  }
  return { id: Number(media.id), reused: false };
}

// The page's images, each uploaded (or reused) and placed: the hero image as the post's Featured Image,
// a certificate image in its ACF Image field. A failure never stops the publish - it's reported and the
// field is left out of the request, so whatever WordPress already has stays.
// -> { featuredMedia, acf, results: [{ field, url, status: 'uploaded'|'reused'|'failed'|'skipped', attachmentId?, target, error? }], warnings }
async function attachImages(images, { title, rememberedAttachments = {}, acfSchema, topLevel }) {
  let featuredMedia = null;
  const acf = {};
  const results = [];
  const warnings = [];
  for (const image of images) {
    const label = IMAGE_LABELS[image.key] || image.key;
    const target = image.featured ? 'featured_media' : image.acfKey;
    // The site was asked for its fields and doesn't have this one: nowhere to put it.
    const missing = image.featured
      ? topLevel.length && !topLevel.includes('featured_media')
      : acfSchema?.properties && !acfSchema.properties[image.acfKey];
    if (missing) {
      const error = image.featured ? 'this page type has no Featured Image on WordPress' : `WordPress has no "${image.acfKey}" field`;
      results.push({ field: image.key, url: image.url, status: 'skipped', target, error });
      warnings.push(`Couldn't attach the ${label}: ${error}`);
      continue;
    }
    try {
      const { id, reused } = await attachImage(image, { title, rememberedId: rememberedAttachments[image.url] });
      if (image.featured) featuredMedia = id;
      else acf[image.acfKey] = id;
      results.push({ field: image.key, url: image.url, status: reused ? 'reused' : 'uploaded', attachmentId: id, target });
    } catch (e) {
      // WordPress's own explanations end with "Nothing was published." - true of the image, not the page.
      const error = String(e.message || e).replace(/\s*Nothing was (published|made live)\.?\s*$/, '');
      console.error(`[wordpress] PUBLISH_IMAGE_ATTACH_FAILED field=${image.key} source=${image.url}: ${error}`);
      results.push({ field: image.key, url: image.url, status: 'failed', target, error });
      warnings.push(`Couldn't attach the ${label}: ${error}`);
    }
  }
  return { featuredMedia, acf, results, warnings };
}

// A draft's fields as this site takes them: { mapped, conformed, schema, topLevel } - see
// mapToWordPress and conformToSchema. Blog posts and category pages (src/config/summaryPages.js)
// publish as the micro app did: their few fields go as they are, with no field-list check; the summary
// is also the post's body (content); and a new post whose fields WordPress refuses is deleted again.
async function fieldsToSend(pageType, acfFields) {
  const mapped = mapToWordPress(acfFields, pageType);
  if (isSummaryPageType(pageType)) return { mapped, conformed: { fields: mapped.fields, skipped: [] }, schema: null, topLevel: [] };
  const slug = postTypeSlug(pageType);
  let schema = null;
  let topLevel = [];
  try {
    ({ schema, topLevel } = await postTypeSchema(slug));
  } catch (e) {
    console.warn(`[wordpress] couldn't read the ${slug} field list (${e.message}); going on without the schema check`);
  }
  return { mapped, conformed: conformToSchema(mapped.fields, schema), schema, topLevel };
}

// Publishes one approved draft. `acfFields` is the draft's export (transformToACF, plus generated
// image URLs); it is mapped onto the site's own fields here (see wordpressAcf.js). Returns
// { id, link, status, skipped, recreated } - `skipped` lists what had nowhere to go on WordPress;
// `recreated` means the page published last time was gone (deleted or in Trash), so a new one was made.
//
// New pages are created first and filled in a second request: on this site "acf" sent together with
// the create is silently dropped (the page is created with every field empty - found by the Micro
// Parser). The page is created as a draft and only made live by the request that fills it, so a
// failure in between never leaves a blank live page; that draft's ID is attached to the error
// (err.wordpressPostId) so the next attempt updates it instead of creating a duplicate.
//
// Images (hero_image, certificate_image) are uploaded to the media library first (see attachImages).
// `rememberedAttachments`: { imageUrl: attachmentId } from earlier publishes of this draft to this site.
// The result's `images` lists what happened to each (also on a failed publish, as err.imageResults -
// the media items exist either way), `imageWarnings` the failures in words.
export async function publishDraftToWordPress({ pageType, title, acfFields, existingPostId, rememberedAttachments = {} }) {
  assertWordpressConfigured();
  const slug = postTypeSlug(pageType);
  const summaryPage = isSummaryPageType(pageType);
  const { mapped, conformed, schema, topLevel } = await fieldsToSend(pageType, acfFields);
  const skipped = [...mapped.skipped, ...conformed.skipped];
  const linked = await findLinkedPostIds(pageType, mapped.linkedNames, acfFields.university_name);
  skipped.push(...linked.notes);
  const pictures = await attachImages(mapped.images, { title, rememberedAttachments, acfSchema: schema, topLevel });
  const acf = { ...conformed.fields, ...linked.ids, ...pictures.acf };
  const tags = await pageTerms(pageType, acfFields, topLevel);
  skipped.push(...tags.notes);
  const content = summaryPage ? { content: mapped.fields.complete_page_summary || '' } : {};
  // Only when an image was attached: never null, which would take the Featured Image off the page.
  const featured = pictures.featuredMedia ? { featured_media: pictures.featuredMedia } : {};

  const fill = (postId) => wpRequest('PUT', `${slug}/${postId}`, { slug, json: { title, status: 'publish', acf, ...featured, ...tags.terms, ...content } });
  try {

    // Re-publishing: update the page published last time, unless it has since been deleted in
    // WordPress or moved to its Trash. A trashed page is left there rather than updated: WordPress
    // renames a trashed page's address to ".../<name>__trashed/", and updating it would bring it back
    // under that address. A fresh page gets the normal one.
    let post;
    let recreated = false;
    if (existingPostId) {
      const existing = await getPostStatus(slug, existingPostId);
      if (existing && existing !== 'trash') {
        try {
          post = await fill(existingPostId);
        } catch (e) {
          // Deleted between the check and the update: start a new one below.
          if (e.code !== 'rest_post_invalid_id') throw e;
        }
      }
      recreated = !post;
    }
    if (!post && summaryPage) {
      // Created as a draft with its title and body, then given its fields and real status (this site
      // drops "acf" sent with a create). If WordPress refuses the fields, the empty post is deleted
      // outright, so no blank page is left behind and its address isn't taken for the next try.
      const created = await wpRequest('POST', slug, { slug, json: { title, status: 'draft', ...content } });
      try {
        post = await wpRequest('PUT', `${slug}/${created.id}`, { slug, json: { acf, status: 'publish' } });
      } catch (e) {
        try {
          await wpRequest('DELETE', `${slug}/${created.id}?force=true`, { slug });
        } catch (cleanupError) {
          console.error(`[wordpress] couldn't delete the empty ${slug} ${created.id} after a failed publish: ${cleanupError.message}`);
        }
        throw e;
      }
    }
    if (!post) {
      const created = await wpRequest('POST', slug, { slug, json: { title, status: 'draft', ...featured } });
      try {
        post = await fill(created.id);
      } catch (e) {
        e.wordpressPostId = created.id;
        e.message = `${e.message} (A draft page was created in WordPress, ID ${created.id}, but not made live; publishing again updates it.)`;
        throw e;
      }
    }

    if (skipped.length) console.warn(`[wordpress] published ${slug} ${post.id}; not sent: ${skipped.join('; ')}`);
    // acf and linkedIds: what WordPress now holds, for the chatbot's copy (see chatbotSync.js).
    return { id: post.id, link: post.link, status: post.status, skipped, recreated, acf, linkedIds: linked.ids, images: pictures.results, imageWarnings: pictures.warnings };
  } catch (e) {
    // The media items were made (or found) all the same: the caller remembers them for next time.
    e.imageResults = pictures.results;
    throw e;
  }
}

// Which site this is: { host, staging }; the one pages go to, unless told otherwise. Only an address that says so counts as staging - any
// other is taken for the live site, the safer mistake to make on a publish button.
export function wordpressSite(siteUrl = config.wordpress.siteUrl) {
  const host = siteUrl.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  // Never by its ending: degreebaba.dev could well be a live site.
  return { host, staging: /(^|[.-])(staging|stage|stg|test|dev|sandbox|preview)[.-]/i.test(host) || /^(localhost|127\.)/i.test(host) };
}

// Where a new page will be. WordPress makes the address from the title when it's published; the part
// before it is taken from pages of that type already on the site. null when those don't agree (or
// there are none to go by): better no address than a wrong one.
async function expectedAddress(slug, name) {
  const samples = await wpRequest('GET', `${slug}?status=publish&per_page=5&_fields=link,slug`, { slug });
  const bases = new Set((Array.isArray(samples) ? samples : []).map(p => {
    const m = /^(.*\/)([^/]+)\/?$/.exec(String(p?.link || ''));
    return m && m[2] === p.slug ? m[1] : null;
  }));
  const [base] = bases;
  return bases.size === 1 && base ? `${base}${name}/` : null;
}

// What publishing this draft would do, asked before the Admin taps Publish. Reads only:
//   { mode: 'new', url }       a page that isn't there yet (url: the expected address, or null)
//   { mode: 'update', url, changes }  the page this draft made earlier; `changes`: the WordPress fields
//                              that would be different ('title' included)
//   { mode: 'taken', url, taken }  another page already has this address, not made from this draft:
//                              { id, title, status }. Publishing would put a second page next to it.
// `recreated`: the page made earlier is gone (deleted or in Trash), so publishing makes a new one.
export async function checkBeforePublish({ pageType, title, acfFields, existingPostId }) {
  assertWordpressConfigured();
  const slug = postTypeSlug(pageType);
  let earlier = null;
  if (existingPostId) {
    try {
      earlier = await wpRequest('GET', `${slug}/${existingPostId}?context=edit&_fields=id,status,link,title,acf`, { slug });
    } catch (e) {
      if (e.code !== 'rest_post_invalid_id') throw e;
    }
  }
  if (earlier?.status === 'publish') {
    const { conformed } = await fieldsToSend(pageType, acfFields);
    const live = earlier.acf && typeof earlier.acf === 'object' && !Array.isArray(earlier.acf) ? earlier.acf : {};
    const changes = Object.keys(conformed.fields).filter(key => !sameOnPage(conformed.fields[key], live[key]));
    if (!sameOnPage(title, earlier.title?.raw ?? earlier.title?.rendered)) changes.unshift('title');
    return { mode: 'update', url: earlier.link || null, changes, recreated: false };
  }

  const recreated = !!existingPostId && (!earlier || earlier.status === 'trash');
  const name = wordpressSlug(title);
  const found = await wpRequest('GET', `${slug}?slug=${encodeURIComponent(name)}&status=publish,future,draft,pending,private&context=edit&_fields=id,link,status,title`, { slug });
  const other = (Array.isArray(found) ? found : []).find(p => Number(p.id) !== Number(existingPostId));
  if (other) {
    return { mode: 'taken', url: other.link || null, taken: { id: other.id, title: htmlToText(other.title?.raw ?? other.title?.rendered), status: other.status }, recreated };
  }
  return { mode: 'new', url: await expectedAddress(slug, name), recreated };
}

// A Linked University / Linked Course value as WordPress returns it (an ID, a post object, or a list
// of either) -> the linked page's ID, or null.
function linkedIdOf(v) {
  const one = Array.isArray(v) ? v[0] : v;
  const id = one && typeof one === 'object' ? one.ID ?? one.id : one;
  return Number(id) > 0 ? Number(id) : null;
}

// Updates a few fields of a page that's live on the site, leaving the rest as it is (WordPress keeps
// any ACF field a request doesn't name). `changesFor(liveAcf)` returns { field: value } - worked out
// from what the page holds now - or {} for nothing to do. A page that's gone, in Trash, or not
// published is left alone. Returns { status: 'updated', fields, post } | { status: 'unchanged' } |
// { status: 'not-live', pageStatus } (pageStatus null: deleted). `post` is shaped like
// publishDraftToWordPress's result, for the chatbot's copy.
export async function updateLivePageFields(pageType, postId, changesFor) {
  assertWordpressConfigured();
  const slug = postTypeSlug(pageType);
  let post;
  try {
    post = await wpRequest('GET', `${slug}/${postId}?context=edit&_fields=id,status,acf`, { slug });
  } catch (e) {
    if (e.code === 'rest_post_invalid_id') return { status: 'not-live', pageStatus: null };
    throw e;
  }
  if (post?.status !== 'publish') return { status: 'not-live', pageStatus: post?.status || null };
  const liveAcf = post.acf && typeof post.acf === 'object' && !Array.isArray(post.acf) ? post.acf : {};
  const changes = changesFor(liveAcf);
  if (!Object.keys(changes).length) return { status: 'unchanged' };
  const updated = await wpRequest('PUT', `${slug}/${postId}`, { slug, json: { acf: changes } });
  const acf = updated?.acf && typeof updated.acf === 'object' && !Array.isArray(updated.acf) ? updated.acf : { ...liveAcf, ...changes };
  const linkedIds = {};
  for (const key of Object.keys(LINKED_FIELDS[pageType] || {})) if (linkedIdOf(acf[key])) linkedIds[key] = linkedIdOf(acf[key]);
  return { status: 'updated', fields: Object.keys(changes), post: { id: updated?.id ?? Number(postId), link: updated?.link, acf, linkedIds } };
}

// Every post of one type that a query finds, 100 per request, oldest first.
async function listPosts(pageType, query) {
  assertWordpressConfigured();
  const slug = postTypeSlug(pageType);
  const posts = [];
  for (let page = 1; page <= 50; page++) {
    let batch;
    try {
      batch = await wpRequest('GET', `${slug}?${query}&per_page=100&page=${page}&orderby=id&order=asc`, { slug });
    } catch (e) {
      if (e.code === 'rest_post_invalid_page_number') break; // past the last page
      throw e;
    }
    if (!Array.isArray(batch)) break;
    posts.push(...batch);
    if (batch.length < 100) break;
  }
  return posts;
}

const modifiedOf = (post) => (post.modified_gmt ? `${post.modified_gmt.replace(/\.\d+$/, '')}Z` : undefined);

// Every published page of one type, as the chatbot's copy needs it: { id, link, modified, acf,
// linkedIds }. For resending the whole catalog to the chatbot (chatbotSync.js), so it includes pages
// made by hand in WordPress, not only ones published from here.
export async function listPublishedPages(pageType) {
  return (await listPosts(pageType, 'status=publish&_fields=id,link,modified_gmt,acf')).map(post => {
    const acf = post.acf && typeof post.acf === 'object' && !Array.isArray(post.acf) ? post.acf : {};
    const linkedIds = {};
    for (const key of Object.keys(LINKED_FIELDS[pageType] || {})) if (linkedIdOf(acf[key])) linkedIds[key] = linkedIdOf(acf[key]);
    return { id: post.id, link: post.link, modified: modifiedOf(post), acf, linkedIds };
  });
}

// Every published page of one type, by name only: { title, link }. For the knowledge base (kb/livePages.js).
// A category page only counts once it has a text of its own: before that, it's live with nothing but the website's forms.
// WordPress makes the excerpt out of that text, and it's a small part of it.
export async function listLiveTitles(pageType) {
  const needsText = pageType === 'category';
  const posts = await listPosts(pageType, `status=publish&_fields=title,link${needsText ? ',excerpt' : ''}`);
  return posts.filter(post => !needsText || htmlToText(post.excerpt?.rendered)).map(post => ({ title: decodeText(htmlToText(post.title?.rendered)), link: post.link }));
}

// Pages of one type that are no longer live - in Trash, back to draft, or pending review - so the
// chatbot can drop its copy (chatbotSync.js resendAllToChatbot). The three statuses the chatbot
// takes as "not published". { id, slug, status, modified } each.
export async function listUnpublishedPages(pageType) {
  return (await listPosts(pageType, 'status=trash,draft,pending&context=edit&_fields=id,slug,status,modified_gmt'))
    .map(post => ({ id: post.id, slug: post.slug || String(post.id), status: post.status, modified: modifiedOf(post) }));
}
