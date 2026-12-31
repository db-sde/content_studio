// Keeps a row of every blog that has a Google Doc in the "Blogs" tab of the team's content sheet: its name, the link to its
// folder, and where it is ("Senior review"). Runs as a part of the job at Google (server/kb/job.js), after the Docs. Off
// unless BLOG_SHEET_ROWS is set.
//
// The tab is the team's own list, so only the blogs' own rows are written to. A row is known by its folder's link: it may be
// moved or sorted. One that a person took out isn't added again, and what a person changed in it stays until that changes in
// Content Studio, too.
import { config } from '../config.js';
import { GoogleError } from '../integrations/googleDrive.js';
import { changeSheet, readTab } from '../integrations/googleSheets.js';
import { explainError } from '../kb/errors.js';
import { claimSheetRows, saveBlogDoc } from '../repositories/blogDocsRepo.js';
import { isoAfter } from '../utils/time.js';
import { BLOG_STAGES } from '../../src/config/blogs.js';

const TAB = 'Blogs';
const STATUS = 'Status';
// A run that was stopped halfway has the blogs for no longer than this.
const CLAIM_MS = 10 * 60 * 1000;

const TEXT = 'userEnteredValue';
const TEXT_AND_LINK = `${TEXT},userEnteredFormat.textFormat.link`;
const textCell = (text) => ({ userEnteredValue: { stringValue: text } });
const linkCell = (url) => ({ ...textCell(url), userEnteredFormat: { textFormat: { link: { uri: url } } } });

const folderUrl = (folderId) => `https://drive.google.com/drive/folders/${folderId}`;
const textOf = (cell) => (cell?.formattedValue || '').trim();

async function openTab(sheetId) {
  try {
    return await readTab(sheetId, TAB);
  } catch (e) {
    if (e.kind === 'missing') throw new GoogleError('Content Studio can\'t open the content sheet: it was deleted, or it isn\'t shared with Content Studio\'s Google login.', 'missing');
    if (/unable to parse range/i.test(e.message)) throw new GoogleError(`The content sheet has no tab called "${TAB}".`, 'refused');
    throw e;
  }
}

// Which column has what, by the headings in the first row, so moving one doesn't matter. Without a "Status" the first
// column that's empty all the way down becomes it (`isNew`).
function columnsOf(rows) {
  const headings = (rows[0] || []).map(textOf);
  const link = headings.findIndex(heading => /\blinks?\b/i.test(heading));
  const name = headings.findIndex((heading, i) => i !== link && /\bnames?\b/i.test(heading));
  if (name < 0 || link < 0) throw new GoogleError(`The first row of the "${TAB}" tab in the content sheet needs a heading with the word "name" and one with the word "link".`, 'refused');
  const status = headings.findIndex(heading => heading.toLowerCase() === STATUS.toLowerCase());
  const width = Math.max(...rows.map(row => row.findLastIndex(textOf) + 1));
  return { name, link, status: status < 0 ? width : status, isNew: status < 0 };
}

const change = (tabId, rowIndex, columnIndex, cell, fields = TEXT) =>
  ({ updateCells: { start: { sheetId: tabId, rowIndex, columnIndex }, rows: [{ values: [cell] }], fields } });

function headingFor({ tabId, columnCount, columns: { link, status } }) {
  const heading = (column) => ({ sheetId: tabId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: column, endColumnIndex: column + 1 });
  return [
    ...(status === columnCount ? [{ appendDimension: { sheetId: tabId, dimension: 'COLUMNS', length: 1 } }] : []),
    change(tabId, 0, status, textCell(STATUS)),
    // It looks like the one of the links.
    { copyPaste: { source: heading(link), destination: heading(status), pasteType: 'PASTE_FORMAT' } }
  ];
}

// What has to be done for one blog: { changes } to its row, or a row to { add }.
function workFor(blog, { tabId, rows, columns }) {
  // The folder may have been made again since. And the link may have become a "chip", or a link behind other words: Google
  // then has the address in another place.
  const folders = [blog.sheet_folder_id, blog.folder_id].filter(Boolean);
  const at = rows.findIndex(row => folders.some(id => JSON.stringify(row).includes(id)));
  const status = BLOG_STAGES[blog.stage].label;
  if (at < 0) {
    if (blog.sheet_folder_id) return { changes: [] }; // a person took it out
    const cells = { [columns.name]: textCell(blog.name), [columns.link]: linkCell(folderUrl(blog.folder_id)), [columns.status]: textCell(status) };
    const values = Array.from({ length: Math.max(columns.name, columns.link, columns.status) + 1 }, (_, i) => cells[i] || {});
    return { changes: [], add: { values } };
  }
  // A row that isn't in our records was added by a run that never heard back: whatever is different in it is due.
  const known = !!blog.sheet_folder_id;
  const isDue = (before, now, column, text) => (!known || before !== now) && textOf(rows[at][column]) !== text;
  return {
    changes: [
      isDue(blog.sheet_name, blog.name, columns.name, blog.name) && change(tabId, at, columns.name, textCell(blog.name)),
      known && blog.sheet_folder_id !== blog.folder_id && change(tabId, at, columns.link, linkCell(folderUrl(blog.folder_id)), TEXT_AND_LINK),
      isDue(blog.sheet_stage, blog.stage, columns.status, status) && change(tabId, at, columns.status, textCell(status))
    ].filter(Boolean)
  };
}

// Returns how many blogs had something to write.
async function writeRows(sheetId, blogs) {
  const opened = await openTab(sheetId);
  const tab = { ...opened, columns: columnsOf(opened.rows) };
  const work = blogs.map(blog => workFor(blog, tab));
  const added = work.flatMap(({ add }) => add || []);
  const requests = [
    ...work.flatMap(({ changes }) => changes),
    ...(added.length ? [{ appendCells: { sheetId: tab.tabId, rows: added, fields: TEXT_AND_LINK } }] : [])
  ];
  if (!requests.length) return 0;
  try {
    await changeSheet(sheetId, [...(tab.columns.isNew ? headingFor(tab) : []), ...requests]);
  } catch (e) {
    if (e.kind === 'missing') throw new GoogleError('Content Studio may only look at the content sheet. Its Google login has to be an Editor of it.', 'refused');
    throw e;
  }
  return work.filter(({ changes, add }) => add || changes.length).length;
}

// Returns what to write in the job's log, or '' when there was nothing to do.
export async function syncBlogRows() {
  const { sheetId } = config.knowledgeBase;
  if (!config.blogs.sheetRows || !config.blogs.folderId || !sheetId) return '';
  const blogs = await claimSheetRows(isoAfter(CLAIM_MS));
  if (!blogs.length) return '';
  const finish = (patchOf) => Promise.all(blogs.map(blog => saveBlogDoc(blog.blog_id, { ...patchOf(blog), busy_until: null })));
  let written;
  try {
    written = await writeRows(sheetId, blogs);
  } catch (e) {
    const problem = explainError(e, 'the blogs\' rows in the content sheet');
    await finish(() => ({ sheet_problem: problem }));
    return `Blogs not up to date in the content sheet: ${problem}`;
  }
  await finish(blog => ({ sheet_folder_id: blog.folder_id, sheet_name: blog.name, sheet_stage: blog.stage, sheet_problem: null }));
  return written ? `Blogs brought up to date in the content sheet: ${written}.` : '';
}
