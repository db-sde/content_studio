// Writes the automated blogs' own folders and Google Docs (server/blogDocs/sync.js), and reads those Docs back.
//
// This asks Google for permission to change files. Which files that can be is decided by what's shared with the
// login: it's a Content manager of the "Automated blogs" shared drive only, and a Viewer of the content folders. (It's an
// Editor of the content sheet, for googleSheets.js.) Nothing here deletes or shares anything.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { DOC, FOLDER, callGoogle, drive } from './googleDrive.js';

const scope = 'https://www.googleapis.com/auth/drive';
const JSON_TYPE = 'application/json; charset=UTF-8';
const HTML_TYPE = 'text/html; charset=UTF-8';
const ANY_DRIVE = { supportsAllDrives: 'true' };
// `lastModifyingUser.me`: the last change was made with this login.
const FIELDS = 'id,name,modifiedTime,trashed,lastModifyingUser(displayName,me)';

const quoted = (text) => `'${String(text).replace(/[\\']/g, '\\$&')}'`;
const upload = (path, params) => `${config.google.uploadUrl}/${path}?${new URLSearchParams({ uploadType: 'multipart', fields: FIELDS, ...ANY_DRIVE, ...params })}`;

// What a file is called and so on, together with its text, as Google wants them in one request.
function multipart(about, html) {
  const boundary = crypto.randomUUID();
  const lines = [`--${boundary}`, `Content-Type: ${JSON_TYPE}`, '', JSON.stringify(about), `--${boundary}`, `Content-Type: ${HTML_TYPE}`, '', html, `--${boundary}--`, ''];
  return { type: `multipart/related; boundary=${boundary}`, body: lines.join('\r\n') };
}

// The folder the blogs go in: { driveId, mayWrite }.
export async function openFolder(id) {
  const folder = await callGoogle(drive(`files/${encodeURIComponent(id)}`, { fields: 'id,driveId,capabilities(canAddChildren)', ...ANY_DRIVE }), { scope });
  return { driveId: folder.driveId || folder.id, mayWrite: !!folder.capabilities?.canAddChildren };
}

async function listFiles(params) {
  const files = [];
  let pageToken = '';
  do {
    const page = await callGoogle(drive('files', {
      fields: `nextPageToken,files(${FIELDS})`, pageSize: '1000', includeItemsFromAllDrives: 'true', ...ANY_DRIVE, ...params, ...(pageToken ? { pageToken } : {})
    }), { scope });
    files.push(...(page.files || []));
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  return files;
}

// Every Google Doc in a shared drive that isn't in its trash.
export const listDocs = (driveId) => listFiles({ corpora: 'drive', driveId, q: `mimeType = ${quoted(DOC)} and trashed = false` });

// A file as Drive has it, or null when it's gone (or was moved to where the login can't see it).
export async function findFile(id) {
  try {
    return await callGoogle(drive(`files/${encodeURIComponent(id)}`, { fields: FIELDS, ...ANY_DRIVE }), { scope });
  } catch (e) {
    if (e.kind === 'missing') return null;
    throw e;
  }
}

// An id for a folder that isn't made yet. Making it twice is impossible then: Google says the id is taken.
export async function newFileId() {
  const { ids } = await callGoogle(drive('files/generateIds', { count: '1', space: 'drive', type: 'files' }), { scope });
  return ids[0];
}

export async function makeFolder({ id, name, parent }) {
  try {
    await callGoogle(drive('files', { fields: 'id', ...ANY_DRIVE }), { scope, method: 'POST', type: JSON_TYPE, body: JSON.stringify({ id, name, parents: [parent], mimeType: FOLDER }) });
  } catch (e) {
    if (e.kind !== 'exists') throw e;
  }
}

export const renameFile = (id, name) =>
  callGoogle(drive(`files/${encodeURIComponent(id)}`, { fields: 'id', ...ANY_DRIVE }), { scope, method: 'PATCH', type: JSON_TYPE, body: JSON.stringify({ name }) });

// Google doesn't let a Doc's id be chosen beforehand, so making one isn't tried again by itself, and it gets a label
// to find it by if the answer gets lost. `label`: { name: value }.
export const makeDoc = ({ name, html, parent, label }) =>
  callGoogle(upload('files'), { scope, method: 'POST', once: true, ...multipart({ name, parents: [parent], mimeType: DOC, properties: label }, html) });

export async function findLabelled(folderId, label) {
  const [[key, value]] = Object.entries(label);
  const files = await listFiles({ q: `${quoted(folderId)} in parents and trashed = false and properties has { key=${quoted(key)} and value=${quoted(value)} }` });
  return files[0] || null;
}

// Puts a new text in a Doc's place. Answers with the file as it is then. Not tried again by itself: when only the answer
// got lost, someone may have gone on writing in the Doc by then.
export const replaceDoc = (id, { name, html }) =>
  callGoogle(upload(`files/${encodeURIComponent(id)}`), { scope, method: 'PATCH', once: true, ...multipart({ name, mimeType: DOC }, html) });

// Whether a list has bullets (a glyphSymbol) or numbers (a glyphType) is left open for the lists of a Doc that was made
// from HTML. The Doc as a web page does say it: <ol class="… lst-kix_list_3-0 start" start="1"> is the outer level (0)
// of the list "kix.list.3", and it's numbered.
const isUnclear = ({ glyphType, glyphSymbol }) => !glyphSymbol && (!glyphType || glyphType === 'GLYPH_TYPE_UNSPECIFIED');

async function clearUpLists(id, lists) {
  const levels = Object.entries(lists).flatMap(([listId, { listProperties }]) =>
    (listProperties?.nestingLevels || []).map((level, depth) => ({ level, name: `${listId.replace(/\W/g, '_')}-${depth}` })));
  if (!levels.some(({ level }) => isUnclear(level))) return;

  const page = await callGoogle(drive(`files/${encodeURIComponent(id)}/export`, { mimeType: 'text/html' }), { scope, read: res => res.text() });
  const listTags = new Map();
  for (const [tag] of page.matchAll(/<[ou]l\b[^>]*>/g)) {
    const name = /\blst-([\w-]+)/.exec(tag)?.[1];
    if (name && !listTags.has(name)) listTags.set(name, tag);
  }
  for (const { level, name } of levels) {
    if (!isUnclear(level) || !listTags.get(name)?.startsWith('<ol')) continue;
    level.glyphType = 'DECIMAL';
    level.startNumber = Number(/\bstart="(\d+)"/.exec(listTags.get(name))?.[1]) || level.startNumber;
  }
}

const docUrl = (id, params) => `${config.google.docsUrl}/documents/${encodeURIComponent(id)}?${new URLSearchParams(params)}`;

// What readDoc leaves out, and a new text would take away: suggestions that nobody has accepted or rejected yet, and the
// tabs after the first one.
export async function findUnread(id) {
  const { tabs = [] } = await callGoogle(docUrl(id, { suggestionsViewMode: 'SUGGESTIONS_INLINE', includeTabsContent: 'true', fields: 'tabs' }), { scope });
  return {
    suggestions: /"suggested(Insertion|Deletion)Ids":\["/.test(JSON.stringify(tabs)),
    moreTabs: tabs.length > 1 || !!tabs[0]?.childTabs?.length
  };
}

// A Doc's text with its formatting (developers.google.com/workspace/docs/api/reference/rest/v1/documents), as it is
// without the suggestions nobody has accepted yet.
export async function readDoc(id) {
  const doc = await callGoogle(docUrl(id, { suggestionsViewMode: 'PREVIEW_WITHOUT_SUGGESTIONS', fields: 'body,lists,footnotes' }), { scope });
  await clearUpLists(id, doc.lists || {});
  return doc;
}
