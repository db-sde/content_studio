// Google Drive and Sheets as the knowledge base sees them (server/integrations/googleDrive.js): files with a
// parent folder, one content sheet, and ways to make them misbehave.
import assert from 'node:assert/strict';
import express from 'express';
import { config } from '../../server/config.js';
import { DOC, FOLDER, __setGoogleForTests } from '../../server/integrations/googleDrive.js';

const TOKEN = 'test-google-token';
export const HEADINGS = ['No.', 'University / Scope', 'Course', 'Specialization', 'Page Type', 'Exact Page Name', 'Source Folder', 'Google Doc Link', 'File ID'];

export async function startGoogle() {
  const google = { files: new Map(), locked: new Set(), sheet: [], changes: [], calls: [], failures: [], pageSize: 1000 };
  const app = express();
  const notFound = (res) => res.status(404).json({ error: { code: 404, message: 'File not found', errors: [{ reason: 'notFound' }] } });
  const visible = (id) => google.files.has(id) && !google.locked.has(id);
  const asFile = ({ id, name, mimeType, modifiedTime, trashed = false, target }) => ({
    id, name, mimeType, modifiedTime, trashed, ...(target ? { shortcutDetails: { targetId: target, targetMimeType: google.files.get(target).mimeType } } : {})
  });
  app.use((req, res, next) => {
    google.calls.push(req.path);
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.status(401).json({ error: { code: 401, message: 'Invalid Credentials' } });
    const failure = google.failures.shift();
    return failure ? res.status(failure.status).json({ error: { code: failure.status, message: 'No', errors: [{ reason: failure.reason }] } }) : next();
  });
  // A token is how many changes there had been.
  app.get('/drive/changes/startPageToken', (req, res) => res.json({ startPageToken: String(google.changes.length) }));
  app.get('/drive/changes', (req, res) => {
    const from = Number(req.query.pageToken);
    const to = from + google.pageSize;
    res.json({
      changes: google.changes.slice(from, to).map(fileId => ({ fileId })),
      ...(to < google.changes.length ? { nextPageToken: String(to) } : { newStartPageToken: String(google.changes.length) })
    });
  });
  app.get('/drive/files', (req, res) => {
    const parent = /^'([^']+)' in parents and trashed = false$/.exec(req.query.q)[1];
    // Google shows an empty folder, not an error, when it won't show the folder.
    const inside = visible(parent) ? [...google.files.values()].filter(f => f.parent === parent && !f.trashed) : [];
    const from = Number(req.query.pageToken || 0);
    const to = from + google.pageSize;
    res.json({ files: inside.slice(from, to).map(asFile), ...(to < inside.length ? { nextPageToken: String(to) } : {}) });
  });
  app.get('/drive/files/:id', (req, res) => (visible(req.params.id) ? res.json(asFile(google.files.get(req.params.id))) : notFound(res)));
  app.get('/drive/files/:id/export', (req, res) => {
    if (!visible(req.params.id)) return notFound(res);
    assert.equal(req.query.mimeType, 'text/markdown');
    return res.type('text/markdown').send(google.files.get(req.params.id).text || '');
  });
  app.get('/sheets/spreadsheets/:id/values/:range', (req, res) => {
    assert.equal(req.params.range, "'University Course Map'!A:Z");
    res.json({ range: req.params.range, values: google.sheet });
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  config.google.driveUrl = `${url}/drive`;
  config.google.sheetsUrl = `${url}/sheets`;

  google.add = (id, { name = id, parent = null, mimeType = DOC, modifiedTime = '2026-12-01T10:00:00.000Z', ...rest } = {}) =>
    google.files.set(id, { id, name, parent, mimeType, modifiedTime, ...rest });
  // A row of the content sheet, and the document it links to.
  google.addPage = (id, { scope, course, specialization = 'Not applicable (course page)', pageType = 'Course Page', title, parent, text }) => {
    google.sheet.push([String(google.sheet.length), scope, course, specialization, pageType, title, 'General', `https://docs.google.com/document/d/${id}/edit`, id]);
    google.add(id, { name: title, parent, text });
  };
  // Someone changes a document. `noticed: false`: Drive leaves it out of its list of changes.
  let minute = 0;
  google.edit = (id, changes, { noticed = true } = {}) => {
    Object.assign(google.files.get(id), { modifiedTime: new Date(Date.UTC(2026, 11, 2, 0, ++minute)).toISOString(), ...changes });
    if (noticed) google.changes.push(id);
  };
  // Empty content folders, and the knowledge base switched on.
  google.reset = () => {
    __setGoogleForTests({ token: async () => TOKEN, retryDelays: [1, 1] });
    config.knowledgeBase.sheetId = 'sheet-1';
    config.knowledgeBase.folders = [{ pageType: 'course', id: 'courses' }, { pageType: 'specialization', id: 'specializations' }, { pageType: 'blog', id: 'blogs' }];
    config.gemini.apiKey = 'test-gemini-key';
    Object.assign(google, { changes: [], calls: [], failures: [], pageSize: 1000, sheet: [HEADINGS] });
    google.files.clear();
    google.locked.clear();
    for (const id of ['courses', 'specializations', 'blogs']) google.add(id, { mimeType: FOLDER });
  };
  google.close = () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); };
  return google;
}
