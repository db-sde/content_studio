// The only file that talks to Google Drive and Sheets, for the knowledge base (server/kb/).
//
// It signs in as a service account - a Google login for programs, not a person's - that sees only the
// folders and the sheet shared with it, and it asks Google for read-only permission: nothing here can
// change, share or delete a document.
import { config } from '../config.js';
import { withRetries } from '../utils/retry.js';

// Reading files; this also covers reading the content sheet.
const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

export const DOC = 'application/vnd.google-apps.document';
export const FOLDER = 'application/vnd.google-apps.folder';
export const SHORTCUT = 'application/vnd.google-apps.shortcut';
export const WORD_FILES = ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword'];

// `kind`: signin (Google didn't accept the login), missing (deleted, or not shared with the login),
// too_big, unavailable (Google is busy or can't be reached - worth trying again later), refused.
export class GoogleError extends Error {
  constructor(message, kind) {
    super(message);
    this.name = 'GoogleError';
    this.kind = kind;
  }
}

// A sign-in that never answers must not hold everything up.
function withDeadline(promise, ms) {
  let timer;
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('no answer in time')), ms); });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

// Loaded only when it's needed: the knowledge base may be off. The library keeps the token and gets a
// new one when it runs out (after an hour).
let auth = null;
async function googleAccessToken() {
  const { GoogleAuth } = await import('google-auth-library');
  auth ||= new GoogleAuth({ scopes: [SCOPE] });
  return auth.getAccessToken();
}
let accessToken = googleAccessToken;

async function signIn() {
  try {
    const token = await withDeadline(accessToken(), config.limits.googleTimeoutMs);
    if (!token) throw new Error('no token came back');
    return token;
  } catch (e) {
    throw new GoogleError(`Content Studio couldn't sign in to Google (${e.message}).`, 'signin');
  }
}

const RETRY_DELAYS_MS = [1000, 4000, 15000];
let retryDelaysMs = RETRY_DELAYS_MS;
export function __setGoogleForTests({ token, retryDelays } = {}) {
  accessToken = token || googleAccessToken;
  retryDelaysMs = retryDelays || RETRY_DELAYS_MS;
}

async function explain(res) {
  let error = {};
  try { error = (await res.json())?.error || {}; } catch { /* not JSON */ }
  const reason = error.errors?.[0]?.reason || error.details?.find(d => d.reason)?.reason || error.status || '';
  if (res.status === 429 || res.status >= 500 || /rateLimitExceeded/i.test(reason)) {
    return new GoogleError(`Google is busy (${res.status}).`, 'unavailable');
  }
  if (res.status === 401) return new GoogleError('Google didn\'t accept Content Studio\'s login.', 'signin');
  if (reason === 'exportSizeLimitExceeded') {
    return new GoogleError('The doc is too big for Google to hand over (more than 10 MB), usually because of large pictures. Make the pictures smaller or take them out.', 'too_big');
  }
  if (res.status === 404 || ['insufficientFilePermissions', 'forbidden', 'PERMISSION_DENIED'].includes(reason)) {
    return new GoogleError('Content Studio can\'t open it: it was deleted, or it isn\'t shared with Content Studio\'s Google login.', 'missing');
  }
  return new GoogleError(`Google refused (${res.status}): ${String(error.message || 'no reason given').slice(0, 300)}`, 'refused');
}

// One read. When Google is busy or can't be reached it's tried again, waiting longer each time.
function get(url, read) {
  return withRetries(async () => {
    const token = await signIn();
    let res;
    try {
      res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(config.limits.googleTimeoutMs) });
      if (res.ok) return await read(res);
    } catch (e) {
      throw new GoogleError(e.name === 'TimeoutError' ? 'Google didn\'t answer in time.' : `Google couldn't be reached (${e.message}).`, 'unavailable');
    }
    throw await explain(res);
  }, { delaysMs: retryDelaysMs, canRetry: e => e.kind === 'unavailable' });
}

const drive = (path, params) => `${config.google.driveUrl}/${path}?${new URLSearchParams(params)}`;
const asJson = (res) => res.json();
const FILE_FIELDS = 'id,name,mimeType,modifiedTime,trashed,shortcutDetails(targetId,targetMimeType)';

export function getFile(id) {
  return get(drive(`files/${encodeURIComponent(id)}`, { fields: FILE_FIELDS, supportsAllDrives: 'true' }), asJson);
}

// Everything directly inside a folder. Google answers with an empty list, not an error, for a folder
// it won't show, so callers check the folder with getFile first.
export async function listFolder(id) {
  const files = [];
  let pageToken = '';
  do {
    const page = await get(drive('files', {
      q: `'${String(id).replace(/[\\']/g, '\\$&')}' in parents and trashed = false`,
      fields: `nextPageToken,files(${FILE_FIELDS})`,
      pageSize: '1000',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      ...(pageToken ? { pageToken } : {})
    }), asJson);
    files.push(...(page.files || []));
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  return files;
}

// A Google Doc as text with its headings and tables marked (Markdown).
export function exportMarkdown(id) {
  return get(drive(`files/${encodeURIComponent(id)}/export`, { mimeType: 'text/markdown' }), res => res.text());
}

// The rows of a sheet's range, each an array of cell texts.
export async function readSheet(id, range) {
  const body = await get(`${config.google.sheetsUrl}/spreadsheets/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}`, asJson);
  return body.values || [];
}

// Drive keeps a list of everything that changes among the files this login can see. A page token is a place
// in that list; this is its end, now. (developers.google.com/workspace/drive/api/guides/manage-changes)
export async function getChangesToken() {
  const { startPageToken } = await get(drive('changes/startPageToken', { supportsAllDrives: 'true' }), asJson);
  return startPageToken;
}

// How many changes there have been since a token, and the token to go on from next time.
export async function countChanges(pageToken) {
  let count = 0;
  let next = pageToken;
  for (;;) {
    const page = await get(drive('changes', {
      pageToken: next,
      fields: 'nextPageToken,newStartPageToken,changes(fileId)',
      pageSize: '1000',
      includeRemoved: 'true',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true'
    }), asJson);
    count += (page.changes || []).length;
    if (!page.nextPageToken) return { count, pageToken: page.newStartPageToken || next };
    next = page.nextPageToken;
  }
}
