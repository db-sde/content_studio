// Every written blog has a folder and a Google Doc in the "Automated blogs" shared drive (server/blogDocs). A blog
// never gets a second Doc, and what someone writes in the Doc itself is never written over: a person pulls it in.
// Google Drive and Docs are a stand-in on this machine.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers/testApp.js';
import { startGoogleDocs, toDocument } from './helpers/googleDocsStub.js';
import { config } from '../server/config.js';
import { docHtmlOf, protectAgain, readDocContent } from '../server/blogDocs/content.js';
import { syncBlogDocs } from '../server/blogDocs/sync.js';

let t, google, intern, senior, admin;
before(async () => {
  t = await startTestApp();
  google = await startGoogleDocs();
  intern = await t.createUser('Intern Doc', 'intern');
  senior = await t.createUser('Senior Doc', 'senior');
  admin = await t.createUser('Admin Doc', 'admin');
});
after(async () => { await google.close(); await t.close(); });
beforeEach(async () => {
  await t.query('DELETE FROM blogs');
  google.reset();
});

const BODY = [
  '<h2>What it costs</h2>',
  '<p>The total is <span data-locked="fact">₹1,10,000</span> for <strong>two</strong> <em>years</em>, see <a href="https://degreebaba.com/mba/?a=1&amp;b=2">our page</a>.</p>',
  '<ul><li><p>Fees</p><ul><li><p>Per year</p></li></ul></li><li><p>Exams</p></li></ul>',
  '<ol><li><p>Apply</p></li><li><p>Pay</p></li></ol>',
  '<table><tbody><tr><th><p>University</p></th><th><p>Fee</p></th></tr><tr><td><p>NMIMS &amp; more</p></td><td><p>₹1,10,000</p></td></tr></tbody></table>',
  '<h3>Is it worth it?</h3><p>Yes, if a &lt; b.</p>'
].join('');
const FIELDS = {
  title: 'Online MBA: the "real" cost', body: BODY, seo_title: 'Online MBA cost', meta_description: 'What an online MBA costs.', summary: 'Short.\n\nAnd clear.',
  faq: [{ question: 'Is it valid?', answer: 'Yes.\n\nUGC says so.' }, { question: 'How long?', answer: 'Two years.' }]
};

const get = async (id, path = '') => (await t.api(admin, 'GET', `/api/blogs/${id}${path}`)).body;
const read = async (id) => (await get(id)).blog;
const save = async (id, changes, user = senior) => {
  const r = await t.api(user, 'PUT', `/api/blogs/${id}`, { version: (await read(id)).version, changes });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};
const act = async (id, action, user = senior, message = '') => {
  const r = await t.api(user, 'POST', `/api/blogs/${id}/actions`, { action, version: (await read(id)).version, message });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};
const pull = async (id, { key, version, user = senior } = {}) => {
  const blog = await read(id);
  return t.api(user, 'POST', `/api/blogs/${id}/pull`, { version: version ?? blog.version, key: key ?? blog.doc.changed.key });
};
let slugNo = 0;
async function writtenBlog(fields = {}) {
  const { id } = (await t.api(senior, 'POST', '/api/blogs', { topic: 'What an online MBA costs', keyword: 'online mba' })).body.blog;
  await save(id, { angle: 'Every rupee' });
  await act(id, 'approve_topic');
  await act(id, 'start_writing');
  await save(id, { ...FIELDS, slug: `online-mba-cost-${++slugNo}`, ...fields });
  return id;
}
const writes = () => google.calls.filter(call => !call.startsWith('GET')).length;

// ---------------------------------------------------------------- a blog as a Doc, and back
test('a blog comes back from its Doc as it was: headings, lists, tables, links, questions and SEO details', () => {
  const blog = { ...FIELDS, topic: 'The topic', slug: 'online-mba-cost' };
  const { pictures, ...back } = readDocContent(toDocument(docHtmlOf(blog)));
  assert.deepEqual({ ...back, body: protectAgain(BODY, back.body) }, { ...FIELDS, slug: 'online-mba-cost' });
  assert.equal(pictures, 0);
  assert.doesNotMatch(back.body, /data-locked/, 'the Doc itself doesn\'t know what is protected');

  // Google makes a paragraph of its own of a new line.
  const plain = { topic: 'Only a topic', title: '', body: '<p>Text.<br />More.</p>', faq: [], seo_title: '', meta_description: '', slug: '', summary: '' };
  assert.deepEqual(readDocContent(toDocument(docHtmlOf(plain))), { title: 'Only a topic', body: '<p>Text.</p><p>More.</p>', faq: [], seo_title: '', meta_description: '', slug: '', summary: '', pictures: 0 });
});

test('whatever a person does to a Doc, no words get lost', () => {
  const doc = (html) => { const { body, faq, pictures, title } = readDocContent(toDocument(html)); return { body, faq, pictures, title }; };
  assert.deepEqual(doc('<h1>New title</h1><p>One</p><h1>A big heading</h1><p>Two</p>'), { title: 'New title', body: '<p>One</p><h2>A big heading</h2><p>Two</p>', faq: [], pictures: 0 });
  assert.deepEqual(doc('<p>No title</p><h2><strong>Bold heading</strong></h2>'), { title: undefined, body: '<p>No title</p><h2>Bold heading</h2>', faq: [], pictures: 0 });
  assert.equal(doc('<h1>T</h1><p>A new line\u000btyped in the Doc</p>').body, '<p>A new line<br />typed in the Doc</p>');
  // Text below the SEO details, and questions with lists or without a heading.
  const seo = '<h1>SEO details</h1><table><tr><td>SEO title</td><td>T</td></tr><tr><td>Summary</td><td>S</td></tr></table>';
  assert.equal(doc(`<h1>T</h1><p>One</p>${seo}<p>Added at the end</p>`).body, '<p>One</p><p>Added at the end</p>');
  assert.equal(doc('<h1>T</h1><table><tr><td>Summary</td><td>S</td></tr></table>').body, '<table><tbody><tr><td><p>Summary</p></td><td><p>S</p></td></tr></tbody></table>');
  assert.deepEqual(doc('<h1>T</h1><h1>Frequently asked questions</h1><p>Hello</p><h3>Why?</h3><p>Because</p><ul><li>a</li><li>b</li></ul>').faq,
    [{ question: '', answer: 'Hello' }, { question: 'Why?', answer: 'Because\n\n- a\n- b' }]);

  // Rows that people add to the SEO details, labels typed a little differently, and footnotes.
  const { body: withRow, seo_title, summary } = readDocContent(toDocument('<h1>T</h1><p>One</p><h1>SEO details</h1><table><tr><td>SEO title:</td><td>S</td></tr><tr><td>summary</td><td>Short</td></tr><tr><td>Notes</td><td>Ask Meera</td></tr></table>'));
  assert.deepEqual([withRow, seo_title, summary], ['<p>One</p><table><tbody><tr><td><p>Notes</p></td><td><p>Ask Meera</p></td></tr></tbody></table>', 'S', 'Short']);
  const noted = toDocument('<h1>T</h1><p>One</p>');
  noted.footnotes = { f1: { content: [{ paragraph: { elements: [{ textRun: { content: ' UGC says so.\n' } }] } }] } };
  noted.body.content.at(-1).paragraph.elements.push({ footnoteReference: { footnoteId: 'f1' } });
  assert.equal(readDocContent(noted).body, '<p>One (UGC says so.)</p>');

  // A numbered list goes on after a paragraph; a picture is counted, a link chip kept.
  const list = toDocument('<h1>T</h1><ol><li>One</li><li>Two</li></ol>');
  const [first] = list.body.content.filter(c => c.paragraph?.bullet);
  list.body.content.push({ paragraph: { elements: [{ textRun: { content: 'Text\n' } }, { inlineObjectElement: { inlineObjectId: 'x' } }] } }, structuredClone(first));
  list.body.content.push({ paragraph: { elements: [{ richLink: { richLinkProperties: { title: 'A page', uri: 'https://x.test/' } } }, { textRun: { content: '\n' } }] } });
  assert.deepEqual(readDocContent(list), {
    title: 'T', body: '<ol><li><p>One</p></li><li><p>Two</p></li></ol><p>Text</p><ol start="3"><li><p>One</p></li></ol><p><a href="https://x.test/">A page</a></p>', faq: [], pictures: 1
  });
});

test('merged cells, whether or not Google lists the cells they cover', () => {
  const html = '<table><tr><td colspan="2">Fees</td></tr><tr><td rowspan="2">NMIMS</td><td>1</td></tr><tr><td>2</td></tr></table>';
  const expected = '<table><tbody><tr><td colspan="2"><p>Fees</p></td></tr><tr><td rowspan="2"><p>NMIMS</p></td><td><p>1</p></td></tr><tr><td><p>2</p></td></tr></tbody></table>';
  const document = toDocument(html);
  assert.equal(readDocContent(document).body, expected);
  const empty = { content: [{ paragraph: { elements: [{ textRun: { content: '\n' } }] } }], tableCellStyle: {} };
  const { tableRows } = document.body.content.find(c => c.table).table;
  tableRows[0].tableCells.push(empty);
  tableRows[2].tableCells.unshift(empty);
  assert.equal(readDocContent(document).body, expected);
});

test('protected parts are protected again, the same ones', () => {
  const fact = (text) => `<span data-locked="fact">${text}</span>`;
  const again = (old, body) => protectAgain(old, body);
  assert.equal(again(`<p>Fee ${fact('10,000')} now</p>`, '<p>Not 1,10,000 or 10,000.50 but 10,000.</p>'), `<p>Not 1,10,000 or 10,000.50 but ${fact('10,000')}.</p>`);
  assert.equal(again(`<p>MBA, ${fact('MBA')}, MBA</p>`, '<h2>MBA</h2><p>MBA and MBAs</p>'), `<h2>MBA</h2><p>${fact('MBA')} and MBAs</p>`, 'the second one');
  assert.equal(again(`<p>Fee ${fact('₹5')} now</p>`, '<p>Fee ₹6 now</p>'), '<p>Fee ₹6 now</p>');
  assert.equal(again('<p>A <span data-locked="keyword">b &amp; c</span></p>', '<p><strong>b &amp; c</strong></p>'), '<p><strong><span data-locked="keyword">b &amp; c</span></strong></p>');
});

// ---------------------------------------------------------------- the job
test('a written blog gets one folder with one Doc, and later saves go to the same Doc', async () => {
  const id = await writtenBlog();
  await t.api(senior, 'POST', '/api/blogs', { topic: 'Only a topic' });
  assert.equal((await read(id)).doc, null);

  assert.equal(await syncBlogDocs(), 'Blogs saved to Google Drive: 1.');
  const [folder] = google.folders();
  const [doc] = google.docs();
  assert.deepEqual([google.folders().length, google.docs().length], [1, 1], 'none for the topic');
  assert.deepEqual([folder.name, folder.parents, doc.name, doc.parents], [FIELDS.title, ['blogs-drive'], FIELDS.title, [folder.id]]);
  assert.match(google.textOf(doc), /What it costs\nThe total is ₹1,10,000 for two years[^]*Is it valid\?\nYes\.[^]*Online MBA cost/);
  let blog = await read(id);
  assert.equal(blog.doc.url, `https://docs.google.com/document/d/${doc.id}/edit`);
  assert.deepEqual([blog.doc.syncedVersion, blog.doc.problem, blog.doc.changed], [blog.version, null, null]);
  assert.deepEqual((await get(id, '/doc')).doc, blog.doc);

  google.calls = [];
  assert.equal(await syncBlogDocs(), '');
  assert.deepEqual(google.calls, ['GET /drive/files/blogs-drive', 'GET /drive/files'], 'nothing changed: two questions for all blogs together');

  await save(id, { title: 'What an online MBA really costs', body: '<p>All new.</p>' });
  assert.equal(await syncBlogDocs(), 'Blogs saved to Google Drive: 1.');
  assert.equal(google.docs().length, 1);
  assert.match(google.textOf(doc), /^What an online MBA really costs\nAll new\./);
  assert.deepEqual([folder.name, doc.name], Array(2).fill('What an online MBA really costs'));

  google.calls = [];
  await act(id, 'send_to_admin');
  assert.equal(await syncBlogDocs(), '');
  assert.equal(writes(), 0, 'moving a blog on changes nothing in its Doc');
  blog = await read(id);
  assert.equal(blog.doc.syncedVersion, blog.version);
});

test('without the setting, nothing goes to Google', async () => {
  await writtenBlog();
  config.blogs.folderId = '';
  assert.equal(await syncBlogDocs(), '');
  assert.deepEqual(google.calls, []);
});

test('a lost answer never leads to a second folder or Doc', async () => {
  const id = await writtenBlog();
  google.failures = [{ on: /^POST \/drive\/files/, status: 503, afterwards: true }];
  assert.equal(await syncBlogDocs(), 'Blogs saved to Google Drive: 1.', 'the folder was made after all');

  await writtenBlog();
  google.failures = [{ on: /^POST \/upload/, status: 503, afterwards: true }];
  assert.equal(await syncBlogDocs(), 'Blogs not saved, with a problem: 1.');
  assert.equal(await syncBlogDocs(), 'Blogs saved to Google Drive: 1.');
  assert.deepEqual([google.folders().length, google.docs().length], [2, 2]);

  // Stopped right after writing: the Doc's new text is our own, not someone's edit.
  await save(id, { body: '<ol><li><p>Second version.</p></li></ol>' });
  google.failures = [{ on: /\/export$/, status: 403, reason: 'other' }];
  assert.equal(await syncBlogDocs(), 'Blogs not saved, with a problem: 1.');
  assert.match((await read(id)).doc.problem, /Google refused/);
  assert.equal(await syncBlogDocs(), 'Blogs saved to Google Drive: 1.');
  const { doc } = await read(id);
  assert.deepEqual([doc.changed, doc.problem], [null, null]);
});

test('two runs at the same time make one Doc', async () => {
  await writtenBlog();
  await Promise.all([syncBlogDocs(), syncBlogDocs()]);
  await syncBlogDocs();
  assert.deepEqual([google.folders().length, google.docs().length], [1, 1]);
});

// ---------------------------------------------------------------- changed in Drive
test('what someone writes in the Doc is never written over, and can be pulled in', async () => {
  const id = await writtenBlog();
  await syncBlogDocs();
  const [doc] = google.docs();
  google.edit(doc, 'Apply', 'Apply before <June>');
  await save(id, { summary: 'Changed here in the meantime.' });
  google.calls = [];
  assert.equal(await syncBlogDocs(), 'Blogs changed there by someone: 1.');
  assert.equal(await syncBlogDocs(), '');
  assert.equal(writes(), 0);

  const blog = await read(id);
  assert.deepEqual([blog.doc.changed.by, blog.doc.changed.at], ['Priya', doc.modifiedTime]);
  assert.match(blog.body, /Apply<\/p>/, 'the blog is as it was');
  const listed = (await t.api(intern, 'GET', '/api/blogs')).body.blogs.find(b => b.id === id);
  assert.deepEqual([listed.doc_changed, listed.doc_problem], [true, null]);

  const { version, pictures, key } = await get(id, '/drive-version');
  assert.equal(version.body, BODY.replace('Apply', 'Apply before &lt;June&gt;'), 'protected parts included');
  assert.deepEqual([version.summary, version.title, pictures, key], [FIELDS.summary, FIELDS.title, 0, blog.doc.changed.key]);

  const r = await pull(id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.blog.body, version.body);
  assert.deepEqual([r.body.blog.summary, r.body.blog.version, r.body.blog.updated_by_name], [FIELDS.summary, blog.version + 1, 'Senior Doc']);
  assert.deepEqual([r.body.blog.doc.changed, r.body.blog.doc.syncedVersion], [null, blog.version + 1]);
  google.calls = [];
  assert.equal(await syncBlogDocs(), '');
  assert.equal(writes(), 0, 'the Doc has that text already');

  await save(id, { summary: 'And on we go.' });
  assert.equal(await syncBlogDocs(), 'Blogs saved to Google Drive: 1.');
  assert.match(google.textOf(doc), /Apply before <June>[^]*And on we go\./);
});

test('what someone types while the job is busy with that very Doc isn\'t lost either', async () => {
  const id = await writtenBlog();
  await syncBlogDocs();
  const [doc] = google.docs();

  // Just before our text would go in...
  await save(id, { summary: 'Newer here.' });
  google.calls = [];
  google.moments = [{ on: /^GET \/docs/, then: () => google.edit(doc, 'Exams', 'Tests') }];
  assert.equal(await syncBlogDocs(), '');
  assert.equal(writes(), 0);
  assert.equal(await syncBlogDocs(), 'Blogs changed there by someone: 1.');
  assert.equal((await pull(id)).status, 200);

  // ...and just after it went in, before the job read it back.
  await save(id, { summary: 'Newer again.' });
  google.moments = [{ on: /^PATCH \/upload/ }, { on: /^GET \/docs/, then: () => google.edit(doc, 'Tests', 'Papers') }];
  assert.equal(await syncBlogDocs(), 'Blogs saved to Google Drive: 1.');
  assert.equal(await syncBlogDocs(), 'Blogs changed there by someone: 1.');
  const { version } = await get(id, '/drive-version');
  assert.match(version.body, /Papers/);
  assert.equal(version.summary, 'Newer again.');
});

test('suggestions and more tabs, which can\'t be read, are never written over', async () => {
  const id = await writtenBlog();
  await syncBlogDocs();
  const [doc] = google.docs();
  doc.suggestion = 'Better words';
  google.edit(doc);
  assert.equal(await syncBlogDocs(), '');
  assert.equal((await read(id)).doc.problem, null, 'no problem while there\'s nothing to write');

  await save(id, { summary: 'Newer here.' });
  google.calls = [];
  assert.equal(await syncBlogDocs(), 'Blogs not saved, with a problem: 1.');
  assert.match((await read(id)).doc.problem, /suggestions that nobody has accepted/);
  doc.suggestion = '';
  doc.secondTab = true;
  google.edit(doc);
  assert.equal(await syncBlogDocs(), 'Blogs not saved, with a problem: 1.');
  assert.match((await read(id)).doc.problem, /more than one tab/);
  assert.equal(writes(), 0);

  doc.secondTab = false;
  google.edit(doc);
  assert.equal(await syncBlogDocs(), 'Blogs saved to Google Drive: 1.');
  assert.match(google.textOf(doc), /Newer here\./);
});

test('a Doc with a text that\'s too long isn\'t cut: the person hears which one it is', async () => {
  const id = await writtenBlog();
  await syncBlogDocs();
  google.edit(google.docs()[0], 'UGC says so.', 'x'.repeat(3001));
  await syncBlogDocs();
  for (const r of [await t.api(senior, 'GET', `/api/blogs/${id}/drive-version`), await pull(id)]) {
    assert.equal(r.status, 409);
    assert.match(r.body.error, /The answer to “Is it valid\?” is too long: at most 3,000 characters\./);
  }
});

test('Google gives a Doc another time by itself: it isn\'t written again, and nobody is told that someone changed it', async () => {
  const id = await writtenBlog();
  await syncBlogDocs();
  const [doc] = google.docs();
  google.touch(doc); // long after the job looked, too
  google.calls = [];
  assert.equal(await syncBlogDocs(), '');
  assert.equal(writes(), 0);
  assert.equal((await read(id)).doc.changed, null);

  // What a person writes right after that is still theirs.
  google.edit(doc, 'Exams', 'Tests');
  assert.equal(await syncBlogDocs(), 'Blogs changed there by someone: 1.');
});

test('a comment is no change, and a change that is put back is none either', async () => {
  const id = await writtenBlog();
  await syncBlogDocs();
  const [doc] = google.docs();
  google.edit(doc);
  assert.equal(await syncBlogDocs(), '');
  google.edit(doc, 'Exams', 'Tests');
  await syncBlogDocs();
  assert.ok((await read(id)).doc.changed);
  google.edit(doc, 'Tests', 'Exams');
  await syncBlogDocs();
  assert.equal((await read(id)).doc.changed, null);
});

test('pulling: only who may change the blog, only over the version they saw, and only the Doc they saw', async () => {
  const id = await writtenBlog();
  assert.equal((await t.api(senior, 'GET', `/api/blogs/${id}/drive-version`)).status, 409, 'nothing to pull');
  await syncBlogDocs();
  const [doc] = google.docs();
  google.edit(doc, 'Exams', 'Tests');
  await syncBlogDocs();
  const { key } = (await read(id)).doc.changed;

  assert.equal((await pull(id, { user: intern })).status, 403);
  assert.equal((await pull(id, { version: 1 })).body.code, 'changed_elsewhere');
  google.edit(doc, 'Tests', 'Papers');
  await syncBlogDocs();
  assert.equal((await pull(id, { key })).body.code, 'doc_changed');
  await act(id, 'send_to_admin');
  assert.equal((await pull(id)).status, 403, 'the Admin has it now');
  assert.match((await read(id)).body, /Exams/, 'none of these changed the blog');

  // A web address that another blog has.
  const other = await read(await writtenBlog());
  google.edit(doc, 'Papers', 'Exams');
  google.edit(doc, (await read(id)).slug, other.slug);
  await syncBlogDocs();
  const r = await pull(id, { user: admin });
  assert.deepEqual([r.status, r.body.code], [409, 'slug_taken']);
  assert.ok((await read(id)).doc.changed, 'still waiting');
});

// ---------------------------------------------------------------- when something is wrong
test('a Doc in the trash is a problem to solve; one deleted for good is made again', async () => {
  const id = await writtenBlog();
  await syncBlogDocs();
  const [doc] = google.docs();
  const [folder] = google.folders();
  folder.trashed = true;
  assert.equal(await syncBlogDocs(), 'Blogs not saved, with a problem: 1.');
  assert.match((await read(id)).doc.problem, /in the trash/);
  folder.trashed = false;
  assert.equal(await syncBlogDocs(), '');
  assert.equal((await read(id)).doc.problem, null);

  google.files.delete(doc.id);
  assert.equal(await syncBlogDocs(), 'Blogs saved to Google Drive: 1.');
  assert.deepEqual(google.docs().map(d => d.parents), [[folder.id]], 'in the folder it had');
  google.files.delete(google.docs()[0].id);
  google.files.delete(folder.id);
  await syncBlogDocs();
  assert.deepEqual([google.folders().length, google.docs().length], [1, 1]);
});

test('when Drive can\'t be opened, the board says so until it works again', async () => {
  const id = await writtenBlog();
  const problem = async () => (await t.api(intern, 'GET', '/api/blogs')).body.blogs.find(b => b.id === id).doc_problem;
  google.member = false;
  assert.match(await syncBlogDocs(), /^Blogs not saved to Google Drive: .*as Content manager/);
  assert.match(await problem(), /has to be a member/);
  Object.assign(google, { member: true, mayWrite: false });
  await syncBlogDocs();
  assert.match(await problem(), /may only look at/);
  google.mayWrite = true;
  google.failures = [1, 2, 3].map(() => ({ on: /^GET/, status: 503 }));
  await syncBlogDocs();
  assert.match(await problem(), /Google is busy/);
  assert.equal(await syncBlogDocs(), 'Blogs saved to Google Drive: 1.');
  assert.equal(await problem(), null);
});
