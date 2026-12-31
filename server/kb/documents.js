// The team's documents in Google Drive: which there are, what each one is (tagging.js), and their text.
//
// The list comes from two places. The content sheet's "University Course Map" tab names each course,
// specialization and category page with its university and program. The content folders hold the
// documents themselves, blogs and pages newer than the sheet included. Every document ends up in
// kb_pages: to be read, or with the reason it can't be.
import crypto from 'node:crypto';
import { config } from '../config.js';
import {
  GoogleError, DOC, FOLDER, SHORTCUT, WORD_FILES, getFile, listFolder, readSheet, exportMarkdown
} from '../integrations/googleDrive.js';
import { listUniversities, listAllPrograms } from '../repositories/universitiesRepo.js';
import { savePages, markPagesRemoved } from '../repositories/kbRepo.js';
import { runWithConcurrencyLimit } from '../utils/concurrency.js';
import { KnowledgeBaseError } from './errors.js';
import { KB_PAGE_TYPES, labelDocument } from './tagging.js';
import { cleanMarkdown } from './sections.js';

const AT_ONCE = 5; // requests to Google
const MAP_TAB = 'University Course Map';
const MAP_COLUMNS = {
  scope: 'University / Scope', course: 'Course', specialization: 'Specialization', pageType: 'Page Type',
  title: 'Exact Page Name', link: 'Google Doc Link', fileId: 'File ID'
};

export const knowledgeBaseConfigured = () => !!config.knowledgeBase.sheetId && config.knowledgeBase.folders.length > 0 && !!config.gemini.apiKey;

function assertConfigured() {
  if (!knowledgeBaseConfigured()) throw new KnowledgeBaseError('The knowledge base is off - set KB_SHEET_ID, KB_FOLDERS and GEMINI_API_KEY on the server.', 'settings');
  for (const { pageType, id } of config.knowledgeBase.folders) {
    if (!id || !KB_PAGE_TYPES.includes(pageType)) throw new KnowledgeBaseError(`KB_FOLDERS has "${pageType}:${id}" - each part must be a page type (${KB_PAGE_TYPES.join(', ')}), a colon and a folder ID.`, 'settings');
  }
}

async function readMapTab() {
  try {
    return readMap(await readSheet(config.knowledgeBase.sheetId, `'${MAP_TAB}'!A:Z`));
  } catch (e) {
    if (e.kind === 'missing') throw new GoogleError('Content Studio can\'t open the content sheet: it was deleted, or it isn\'t shared with Content Studio\'s Google login.', 'missing');
    throw e;
  }
}

// The sheet's rows as { title, fileId, scope, course, specialization, pageType }. Columns are found by
// their headings, so moving one doesn't matter. A sheet that isn't as expected stops everything here:
// taking it for an empty list would mark every page as removed.
export function readMap(values) {
  const header = (values[0] || []).map(cell => String(cell).trim());
  const missing = Object.values(MAP_COLUMNS).filter(name => !header.includes(name));
  if (missing.length) throw new KnowledgeBaseError(`The content sheet's "${MAP_TAB}" tab has no column called ${missing.map(m => `"${m}"`).join(', ')}.`, 'sheet');
  const rows = values.slice(1)
    .map(cells => Object.fromEntries(Object.entries(MAP_COLUMNS).map(([key, name]) => [key, String(cells[header.indexOf(name)] ?? '').trim()])))
    .filter(row => row.title || row.fileId || row.link)
    .map(({ link, ...row }) => ({ ...row, fileId: row.fileId || /\/d\/([\w-]+)/.exec(link)?.[1] || '' }));
  if (!rows.length) throw new KnowledgeBaseError(`The content sheet's "${MAP_TAB}" tab is empty.`, 'sheet');
  return rows;
}

// A fingerprint of the sheet's list: the rest of the sheet can change without it.
const hashOf = (rows) => crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
export const readMapHash = async () => hashOf(await readMapTab());

const WORD_FILE = 'It\'s a Word file, not a Google Doc. Open it in Google Drive and choose File > Save as Google Docs.';

// A file as { fileId, title, revision, problem }, or null when it isn't a document (a picture, a sheet).
function asDocument(file) {
  const doc = { fileId: file.id, title: file.name, revision: file.modifiedTime || null, problem: null };
  if (file.trashed) return { ...doc, problem: 'It\'s in Google Drive\'s bin.' };
  if (file.mimeType === DOC) return doc;
  return WORD_FILES.includes(file.mimeType) ? { ...doc, problem: WORD_FILE } : null;
}

// Every document in the content folders and the folders inside them, by file ID, each with the type of
// page its folder is for. A folder Content Studio can't open is reported, and the others still read.
async function listFolderDocuments(roots) {
  const found = new Map();
  const lockedFolders = [];
  const shortcuts = new Map(); // a shortcut has its own name and date; the document it leads to is read later
  for (const root of roots) {
    try {
      await getFile(root.id);
    } catch (e) {
      if (e.kind !== 'missing') throw e;
      lockedFolders.push(root);
      continue;
    }
    const seen = new Set([root.id]);
    let level = [root.id];
    while (level.length) {
      const next = [];
      const addFolder = (id) => { if (!seen.has(id)) { seen.add(id); next.push(id); } };
      for (const files of await runWithConcurrencyLimit(level, listFolder, AT_ONCE)) {
        for (const file of files) {
          if (file.mimeType === FOLDER) addFolder(file.id);
          else if (file.mimeType === SHORTCUT) {
            const { targetId, targetMimeType } = file.shortcutDetails || {};
            if (targetMimeType === FOLDER) addFolder(targetId);
            else if ([DOC, ...WORD_FILES].includes(targetMimeType) && !shortcuts.has(targetId)) shortcuts.set(targetId, root.pageType);
          } else if (!found.has(file.id)) {
            const doc = asDocument(file);
            if (doc) found.set(file.id, { ...doc, folderType: root.pageType });
          }
        }
      }
      level = next;
    }
  }
  return { found, shortcuts, lockedFolders };
}

// A document that wasn't in the folders: the sheet has it, or a shortcut leads to it.
async function lookUp({ fileId, title }) {
  const unreadable = (problem) => ({ fileId, title: title || fileId, revision: null, problem });
  try {
    return asDocument(await getFile(fileId)) || unreadable('It isn\'t a Google Doc.');
  } catch (e) {
    if (!['missing', 'refused'].includes(e.kind)) throw e;
    return unreadable(e.message);
  }
}

// Brings kb_pages in line with the content sheet and folders. Reads no document's text. Returns
// {
//   total, byType: { course: n, ... }, added, changed, removed,
//   unopened, skipped, unlabelled: how many can't be opened, aren't pages, or have a label problem
//   lockedFolders: [{ pageType, id }]
//   leftOut: [{ title, reason }] - rows that can't be saved at all
//   mapHash: what readMapHash gives while the sheet's list stays the same
// }
export async function syncDocumentList() {
  assertConfigured();
  const { folders } = config.knowledgeBase;
  const [rows, universities, programs] = await Promise.all([
    readMapTab(), listUniversities(), listAllPrograms()
  ]);
  const { found, shortcuts, lockedFolders } = await listFolderDocuments(folders);

  const leftOut = [];
  const rowsById = new Map();
  for (const row of rows) {
    if (!row.fileId) leftOut.push({ title: row.title, reason: 'The content sheet has no link for it.' });
    else if (!rowsById.has(row.fileId)) rowsById.set(row.fileId, row);
  }
  const elsewhere = new Map([...shortcuts.keys()].map(id => [id, { fileId: id }]));
  for (const row of rowsById.values()) elsewhere.set(row.fileId, { fileId: row.fileId, title: row.title });
  for (const id of found.keys()) elsewhere.delete(id);
  for (const doc of await runWithConcurrencyLimit([...elsewhere.values()], lookUp, AT_ONCE)) {
    found.set(doc.fileId, { ...doc, folderType: shortcuts.get(doc.fileId) || null });
  }

  const docs = [];
  for (const doc of found.values()) {
    const row = rowsById.get(doc.fileId);
    const { skipped, ...label } = labelDocument({ title: doc.title, row, folderType: doc.folderType }, { universities, programs });
    if (!label.pageType) {
      leftOut.push({ title: doc.title, reason: `The content sheet has "${row?.pageType || ''}" as its page type, which Content Studio doesn't know.` });
      continue;
    }
    const error = skipped || doc.problem;
    docs.push({
      id: doc.fileId,
      title: doc.title,
      ...label,
      // Without a revision, a document that can be opened again later counts as edited, so it's read.
      revision: error ? null : doc.revision,
      status: skipped ? 'skipped' : error ? 'failed' : 'pending',
      error
    });
  }

  const { added, changed } = await savePages('drive', docs);
  // Blogs are known only from their folder: while a folder can't be opened, "not there" proves nothing.
  const removed = lockedFolders.length ? 0 : await markPagesRemoved('drive', docs.map(d => d.id));

  const byType = {};
  for (const { pageType } of docs) byType[pageType] = (byType[pageType] || 0) + 1;
  const count = (test) => docs.filter(test).length;
  return {
    total: docs.length, byType, added, changed, removed,
    unopened: count(d => d.status === 'failed'),
    skipped: count(d => d.status === 'skipped'),
    unlabelled: count(d => d.labelProblem),
    lockedFolders, leftOut, mapHash: hashOf(rows)
  };
}

// One document's text.
export async function readDocument(fileId) {
  const text = cleanMarkdown(await exportMarkdown(fileId));
  if (!/[\p{L}\p{N}]/u.test(text)) throw new GoogleError('The doc is empty.', 'empty');
  return text;
}
