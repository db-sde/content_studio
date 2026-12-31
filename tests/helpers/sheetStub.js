// The "Blogs" tab of the content sheet as the blogs' rows see it (server/integrations/googleSheets.js): a grid of cells
// that is read and changed the way Google's Sheets API does it, people who work in it, and ways to make it misbehave.
import assert from 'node:assert/strict';
import express from 'express';
import { config } from '../../server/config.js';

const WRITE = 'https://www.googleapis.com/auth/drive';
const TAB_ID = 77;

const cellOf = (text, link) => ({ formattedValue: text, ...(link ? { hyperlink: link } : {}) });

export async function startSheet() {
  // `rows`: lists of { formattedValue, hyperlink, chipRuns }. `failures`: [{ on: /batchUpdate/, status, reason, message, afterwards }]:
  // the next request like that fails, before or after it's done.
  const sheet = { rows: [], calls: [], failures: [], mayWrite: true, shared: true, columnCount: 26 };
  const refuse = (res, status, reason, message = 'No') => res.status(status).json({ error: { code: status, message, status: reason } });

  const write = ({ rowIndex, columnIndex }, cells, fields) => {
    assert.ok(columnIndex + cells.length <= sheet.columnCount, 'beyond the last column');
    const row = (sheet.rows[rowIndex] ||= []);
    cells.forEach((cell, i) => {
      if (!('userEnteredValue' in cell)) return;
      assert.deepEqual(Object.keys(cell.userEnteredValue), ['stringValue'], 'never a formula');
      const link = fields.includes('link') ? cell.userEnteredFormat?.textFormat.link.uri : row[columnIndex + i]?.hyperlink;
      row[columnIndex + i] = cellOf(cell.userEnteredValue.stringValue, link);
    });
    for (let i = 0; i < row.length; i++) row[i] ||= {};
  };
  const DO = {
    updateCells: ({ start, rows, fields }) => { assert.equal(start.sheetId, TAB_ID); write(start, rows[0].values, fields); },
    appendCells: ({ sheetId, rows, fields }) => {
      assert.equal(sheetId, TAB_ID);
      const last = sheet.rows.findLastIndex(row => row.some(cell => cell.formattedValue));
      rows.forEach(({ values }, i) => write({ rowIndex: last + 1 + i, columnIndex: 0 }, values, fields));
    },
    appendDimension: ({ sheetId, dimension, length }) => { assert.deepEqual([sheetId, dimension], [TAB_ID, 'COLUMNS']); sheet.columnCount += length; },
    copyPaste: ({ pasteType }) => assert.equal(pasteType, 'PASTE_FORMAT')
  };

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const call = `${req.method} ${req.path}`;
    sheet.calls.push(call);
    if (req.headers.authorization !== `Bearer pass for ${WRITE}`) return refuse(res, 401, 'UNAUTHENTICATED');
    if (!sheet.shared) return refuse(res, 403, 'PERMISSION_DENIED', 'The caller does not have permission');
    const failure = sheet.failures[0]?.on.test(call) ? sheet.failures.shift() : null;
    if (!failure) return next();
    if (!failure.afterwards) return refuse(res, failure.status, failure.reason, failure.message);
    res.json = () => { res.json = Object.getPrototypeOf(res).json.bind(res); return refuse(res, failure.status, failure.reason, failure.message); };
    return next();
  });
  app.get('/spreadsheets/:id', (req, res) => {
    assert.equal(req.params.id, 'content-sheet');
    assert.equal(req.query.ranges, "'Blogs'");
    res.json({ sheets: [{ properties: { sheetId: TAB_ID, gridProperties: { columnCount: sheet.columnCount } }, data: [{ rowData: sheet.rows.map(row => (row.length ? { values: row } : {})) }] }] });
  });
  app.post('/spreadsheets/:file', (req, res) => {
    assert.equal(req.params.file, 'content-sheet:batchUpdate');
    if (!sheet.mayWrite) return refuse(res, 403, 'PERMISSION_DENIED', 'The caller does not have permission');
    for (const request of req.body.requests) for (const [kind, details] of Object.entries(request)) DO[kind](details);
    return res.json({ replies: [] });
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });

  // What a person sees, one list of texts per row.
  sheet.texts = () => sheet.rows.map(row => row.map(cell => cell?.formattedValue || ''));
  sheet.addRow = (...texts) => sheet.rows.push(texts.map(text => (text ? cellOf(text, text.startsWith('https://') ? text : null) : {})));
  sheet.writes = () => sheet.calls.filter(call => call.startsWith('POST')).length;
  // The team's list as it is before Content Studio writes in it.
  sheet.reset = () => {
    config.google.sheetsUrl = `http://127.0.0.1:${server.address().port}`;
    config.knowledgeBase.sheetId = 'content-sheet';
    Object.assign(sheet, { rows: [], calls: [], failures: [], mayWrite: true, shared: true, columnCount: 26 });
    sheet.addRow('Complete list of all blog names', 'Drive links for all blogs');
    sheet.addRow('Is Online BBA Worth It in 2026', 'https://drive.google.com/drive/folders/the-teams-own-folder?usp=sharing');
    sheet.addRow('mba after bcom');
  };
  sheet.close = () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); };
  return sheet;
}
