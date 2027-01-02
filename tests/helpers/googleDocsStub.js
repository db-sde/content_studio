// The "Automated blogs" shared drive as the blogs' Docs see it (server/integrations/googleDocs.js): folders, Google
// Docs made from HTML and read back as Google's own format, a person who edits them, and ways to make it misbehave.
import assert from 'node:assert/strict';
import express from 'express';
import { config } from '../../server/config.js';
import { DOC, FOLDER, __setGoogleForTests } from '../../server/integrations/googleDrive.js';

const WRITE = 'https://www.googleapis.com/auth/drive';
const STYLES = { h1: 'HEADING_1', h2: 'HEADING_2', h3: 'HEADING_3', p: 'NORMAL_TEXT' };
const words = (html) => html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

// What Google makes of our HTML, in the form its Docs API gives a document, as far as this machine tried it with the
// real one: every list, also one inside another, has an id of its own, and a <br> outside a list
// starts a new paragraph.
export function toDocument(html) {
  const lists = {};
  const body = { content: [{ sectionBreak: {} }] };
  const boxes = [body]; // the document, or the cell we're in
  const tables = [];
  const openLists = [];
  const style = {};
  let paragraph = null;
  let bullet = null;
  const start = (tag = 'p') => {
    paragraph = { elements: [], paragraphStyle: { namedStyleType: STYLES[tag] }, ...(bullet ? { bullet } : {}) };
    boxes.at(-1).content.push({ paragraph });
  };
  const write = (text) => {
    if (!paragraph) start();
    paragraph.elements.push({ textRun: { content: text, textStyle: { ...style } } });
  };
  const end = () => {
    if (!paragraph) return;
    if (paragraph.elements.length) paragraph.elements.at(-1).textRun.content += '\n';
    else write('\n');
    paragraph = null;
  };
  const set = (name, value) => { if (value) style[name] = value; else delete style[name]; };

  for (const piece of html.replace(/<head>.*<\/head>/s, '').split(/(<[^>]+>)/)) {
    const [, slash, tag] = /^<(\/?)(\w+)/.exec(piece) || [];
    const opens = !slash;
    if (!tag) { if (piece.trim() || paragraph) { if (piece) write(words(piece)); } }
    else if (STYLES[tag]) { end(); if (opens) start(tag); }
    else if (tag === 'br') { if (paragraph?.bullet) write('\u000b'); else { end(); start(); } }
    else if (tag === 'strong') set('bold', opens);
    else if (tag === 'em') set('italic', opens);
    else if (tag === 'a') set('link', opens && { url: words(/href="([^"]*)"/.exec(piece)[1]) });
    else if (['ul', 'ol'].includes(tag)) {
      end();
      if (!opens) { openLists.pop(); continue; }
      const listId = `kix.list.${Object.keys(lists).length + 1}`;
      const level = tag === 'ol' ? { glyphType: 'DECIMAL', startNumber: Number(/start="(\d+)"/.exec(piece)?.[1] || 1) } : { glyphSymbol: '●' };
      lists[listId] = { listProperties: { nestingLevels: [{ ...level }, { ...level }, { ...level }] } };
      openLists.push(listId);
    } else if (tag === 'li') {
      end();
      if (opens) {
        bullet = { listId: openLists.at(-1), ...(openLists.length > 1 ? { nestingLevel: openLists.length - 1 } : {}) };
        start();
        bullet = null;
      }
    } else if (tag === 'table') {
      end();
      if (opens) {
        tables.push({ tableRows: [], columns: 0 });
        boxes.at(-1).content.push({ table: tables.at(-1) });
      } else {
        tables.pop();
        start(); // there's always a line below a table
        end();
      }
    } else if (tag === 'tr' && opens) tables.at(-1).tableRows.push({ tableCells: [] });
    else if (tag === 'td') {
      end();
      if (opens) {
        const span = (name) => Number(new RegExp(`${name}="(\\d+)"`).exec(piece)?.[1] || 1);
        const cell = { content: [], tableCellStyle: { rowSpan: span('rowspan'), columnSpan: span('colspan') } };
        const row = tables.at(-1).tableRows.at(-1).tableCells;
        row.push(cell);
        tables.at(-1).columns = Math.max(tables.at(-1).columns, row.length);
        boxes.push(cell);
      } else {
        if (!boxes.at(-1).content.length) { start(); end(); }
        boxes.pop();
      }
    }
  }
  end();
  return { body, lists };
}

// The real Docs API leaves open whether a list made from HTML has bullets or numbers…
const withUnclearLists = ({ body, lists }) => ({
  body,
  lists: Object.fromEntries(Object.entries(lists).map(([id, { listProperties }]) =>
    [id, { listProperties: { nestingLevels: listProperties.nestingLevels.map(() => ({ glyphType: 'GLYPH_TYPE_UNSPECIFIED', startNumber: 1 })) } }]))
});
// …and the Doc as a web page says it.
const toWebPage = ({ lists }) => `<html><body>${Object.entries(lists).flatMap(([id, { listProperties }]) => listProperties.nestingLevels.map((level, depth) => {
  const tag = level.glyphType ? 'ol' : 'ul';
  return `<${tag} class="c1 lst-${id.replaceAll('.', '_')}-${depth} start" start="${level.startNumber || 1}"><li class="c2"><span>An item</span></li></${tag}>`;
})).join('')}</body></html>`;

function readUpload(req) {
  const boundary = /^multipart\/related; boundary=(.+)$/.exec(req.headers['content-type'])[1];
  const [, about, text] = req.body.split(`--${boundary}`).map(part => part.split('\r\n\r\n'));
  assert.match(about[0], /application\/json/);
  assert.match(text[0], /text\/html/);
  return { ...JSON.parse(about[1]), html: text[1] };
}

export async function startGoogleDocs() {
  // `failures`: [{ on: /^PATCH/, status, reason, afterwards }]: the next request like that fails, before or after it's done.
  // `moments`: [{ on: /^PATCH/, then }]: what happens in Drive just before the next request like that, one after the other.
  const google = { files: new Map(), calls: [], failures: [], moments: [], mayWrite: true, member: true };
  let clock = 0;
  let made = 0;
  const me = { displayName: 'content-studio-reader', me: true };
  const change = (file, by, changes) => Object.assign(file, changes, { modifiedTime: new Date(Date.UTC(2026, 11, 1) + ++clock * 1000).toISOString(), lastModifyingUser: by });
  const add = (file, by = me) => { google.files.set(file.id, change({ trashed: false, parents: [], properties: {}, ...file }, by)); return google.files.get(file.id); };
  const refuse = (res, status, reason) => res.status(status).json({ error: { code: status, message: 'No', errors: [{ reason }] } });
  const inTrash = (file) => file.trashed || file.parents.some(id => google.files.get(id)?.trashed);
  const asFile = (file) => ({ id: file.id, name: file.name, modifiedTime: file.modifiedTime, trashed: inTrash(file), lastModifyingUser: file.lastModifyingUser });

  const app = express();
  app.use(express.json());
  app.use(express.text({ type: 'multipart/related', limit: '10mb' }));
  app.use((req, res, next) => {
    const call = `${req.method} ${req.path}`;
    google.calls.push(call);
    if (req.headers.authorization !== `Bearer pass for ${WRITE}`) return refuse(res, 401, 'authError');
    if (!/^\/docs|\/generateIds$|\/export$/.test(req.path)) assert.equal(req.query.supportsAllDrives, 'true');
    if (google.moments[0]?.on.test(call)) google.moments.shift().then?.();
    const failure = google.failures[0]?.on.test(call) ? google.failures.shift() : null;
    if (!failure) return next();
    if (!failure.afterwards) return refuse(res, failure.status, failure.reason);
    res.json = () => { res.json = Object.getPrototypeOf(res).json.bind(res); return refuse(res, failure.status, failure.reason); };
    return next();
  });
  // As the real one does: right after a Doc got a text, its time changes once more, which the answer doesn't know yet.
  const answerFirst = (res, file) => { res.json(asFile(file)); google.touch(file); };
  const fileFor = (req, res) => {
    const file = google.member && google.files.get(req.params.id);
    if (!file) refuse(res, 404, 'notFound');
    return file;
  };
  app.get('/drive/files/generateIds', (req, res) => res.json({ ids: [`folder-${++made}`] }));
  app.get('/drive/files', (req, res) => {
    assert.equal(req.query.includeItemsFromAllDrives, 'true');
    let files = [...google.files.values()].filter(file => file.mimeType === DOC && !inTrash(file));
    if (req.query.corpora === 'drive') assert.equal(req.query.driveId, 'blogs-drive');
    else {
      const [, parent, key, value] = /^'(.+)' in parents and trashed = false and properties has { key='(.+)' and value='(.+)' }$/.exec(req.query.q);
      files = files.filter(file => file.parents.includes(parent) && file.properties[key] === value);
    }
    res.json({ files: files.map(asFile) });
  });
  app.get('/drive/files/:id', (req, res) => {
    const file = fileFor(req, res);
    if (file) res.json(file.id === 'blogs-drive' ? { id: file.id, driveId: file.id, capabilities: { canAddChildren: google.mayWrite } } : asFile(file));
  });
  app.get('/drive/files/:id/export', (req, res) => {
    assert.equal(req.query.mimeType, 'text/html');
    const file = fileFor(req, res);
    if (file) res.type('html').send(toWebPage(file.document));
  });
  app.post('/drive/files', (req, res) => {
    if (google.files.has(req.body.id)) return refuse(res, 409, 'fileIdInUse');
    return res.json({ id: add(req.body).id });
  });
  app.patch('/drive/files/:id', (req, res) => {
    const file = fileFor(req, res);
    if (file) res.json(asFile(change(file, me, req.body)));
  });
  app.post('/upload/files', (req, res) => {
    const { html, ...about } = readUpload(req);
    assert.equal(about.mimeType, DOC);
    answerFirst(res, add({ id: `doc-${++made}`, ...about, document: toDocument(html) }));
  });
  app.patch('/upload/files/:id', (req, res) => {
    const { html, name } = readUpload(req);
    const file = fileFor(req, res);
    if (file) answerFirst(res, change(file, me, { name, document: toDocument(html) }));
  });
  app.get('/docs/documents/:id', (req, res) => {
    const withTabs = req.query.includeTabsContent === 'true';
    assert.equal(req.query.suggestionsViewMode, withTabs ? 'SUGGESTIONS_INLINE' : 'PREVIEW_WITHOUT_SUGGESTIONS');
    const file = fileFor(req, res);
    if (!file) return;
    const { body, lists } = withUnclearLists(file.document);
    if (!withTabs) { res.json({ body, lists }); return; }
    const suggested = file.suggestion ? [{ paragraph: { elements: [{ textRun: { content: `${file.suggestion}\n`, suggestedInsertionIds: ['suggest.1'] } }] } }] : [];
    const first = { tabProperties: { tabId: 't.0' }, documentTab: { body: { content: [...body.content, ...suggested] }, lists } };
    res.json({ tabs: file.secondTab ? [first, { tabProperties: { tabId: 't.1' }, documentTab: { body: { content: [] } } }] : [first] });
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${server.address().port}`;

  google.docs = () => [...google.files.values()].filter(file => file.mimeType === DOC);
  google.folders = () => [...google.files.values()].filter(file => file.mimeType === FOLDER && file.id !== 'blogs-drive');
  // Everything a Doc says, in one line per paragraph.
  google.textOf = (file) => {
    const read = (content) => content.flatMap(({ paragraph, table }) => {
      if (table) return table.tableRows.flatMap(row => row.tableCells.flatMap(cell => read(cell.content)));
      return paragraph ? [paragraph.elements.map(e => e.textRun.content).join('').trim()] : [];
    });
    return read(file.document.body.content).filter(Boolean).join('\n');
  };
  // Google gives a Doc another time by itself: nothing in it changed.
  google.touch = (file) => change(file, me, {});
  // Someone changes a Doc in Drive: `from` becomes `to`, or nothing but its time changes (a comment).
  google.edit = (file, from, to, by = 'Priya') => {
    const document = from ? JSON.parse(JSON.stringify(file.document).replace(from, to)) : file.document;
    change(file, { displayName: by, me: false }, { document });
  };
  google.reset = () => {
    __setGoogleForTests({ token: async (scope) => `pass for ${scope}`, retryDelays: [1, 1] });
    Object.assign(config.google, { driveUrl: `${url}/drive`, uploadUrl: `${url}/upload`, docsUrl: `${url}/docs` });
    config.blogs.folderId = 'blogs-drive';
    Object.assign(google, { calls: [], failures: [], moments: [], mayWrite: true, member: true });
    google.files.clear();
    add({ id: 'blogs-drive', name: 'Automated blogs', mimeType: FOLDER });
  };
  google.close = () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); };
  return google;
}
