// The Admin's phone screens: what's waiting, one page to read, what publishing would do, the team's
// activity (server/routes/review.js), and the rules the screens themselves follow (src/phone).
import './helpers/env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import { startTestApp, completeSpecializationFormData } from './helpers/testApp.js';
import { config } from '../server/config.js';
import { __clearWordPressCachesForTests, wordpressSite } from '../server/integrations/wordpressClient.js';
import { sameOnPage, wordpressSlug } from '../server/integrations/wordpressAcf.js';
import {
  activityLine, addQuickNote, dayLabel, groupActivity, heroChips, isPhoneScreen, notSentLine, parseRoute, pathOfItem, publishPlan,
  safeUrl, sendBackTargets, timeAgo, typeChips, wentLive
} from '../src/phone/phoneLogic.js';

const ACF = JSON.parse(fs.readFileSync(new URL('./fixtures/wp-specialization-acf-schema.json', import.meta.url)));
const SITE = 'https://site.test/specialization';
let t, intern, senior, admin, server;
const posts = new Map();
let nextId = 700;
const addPost = (post) => { const id = nextId++; posts.set(id, { id, type: 'specialization', status: 'publish', acf: {}, link: `${SITE}/${post.slug}/`, ...post }); return posts.get(id); };

before(async () => {
  // A stand-in WordPress: keeps what it's sent, and finds pages by address.
  const app = express();
  app.use(express.json());
  const shown = p => ({ id: p.id, status: p.status, slug: p.slug, link: p.link, title: { raw: p.title, rendered: p.title }, acf: p.acf });
  app.use((req, res) => {
    const m = /^\/wp-json\/wp\/v2\/([a-z-]+)(?:\/(\d+))?$/.exec(req.path);
    // No "institution" tags on this site, so none are looked up or made.
    if (!m || !['university', 'course', 'specialization'].includes(m[1])) return res.status(404).json({ code: 'rest_no_route', message: 'No route' });
    const [, type, id] = m;
    if (req.method === 'OPTIONS') return res.json({ schema: { properties: { acf: ACF } } });
    const post = id && posts.get(Number(id));
    if (id && !post) return res.status(404).json({ code: 'rest_post_invalid_id', message: 'Invalid post ID.' });
    if (req.method === 'GET' && id) return res.json(shown(post));
    if (req.method === 'GET') {
      const { slug, search, status = 'publish' } = req.query;
      return res.json([...posts.values()].filter(p => p.type === type && status.split(',').includes(p.status)
        && (!slug || p.slug === slug) && (!search || p.title.toLowerCase().includes(search.toLowerCase()))).map(shown));
    }
    if (req.method === 'POST' && !id) return res.status(201).json(shown(addPost({ type, status: req.body.status, title: req.body.title, slug: wordpressSlug(req.body.title) })));
    Object.assign(post, { status: req.body.status ?? post.status, title: req.body.title ?? post.title, acf: { ...post.acf, ...req.body.acf } });
    return res.json(shown(post));
  });
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  Object.assign(config.wordpress, { siteUrl: `http://127.0.0.1:${server.address().port}`, appUser: 'editor', appPassword: 'abcd efgh ijkl mnop qrst uvwx' });
  __clearWordPressCachesForTests();
  addPost({ slug: 'some-other-page', title: 'Some other page' });

  t = await startTestApp();
  intern = await t.createUser('Intern Phone', 'intern');
  senior = await t.createUser('Senior Phone', 'senior');
  admin = await t.createUser('Admin Phone', 'admin');
});

after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  assert.deepEqual(globalThis.__blockedRequests, [], 'a test tried to reach an outside service');
  await t.close();
});

const queue = async () => (await t.api(admin, 'GET', '/api/review/queue')).body.items;
const act = async (user, id, action, message) => {
  const r = await t.api(user, 'PATCH', `/api/drafts/${id}/status`, { action, message });
  assert.equal(r.status, 200, `${action}: ${JSON.stringify(r.body)}`);
};

// A page an intern wrote and the Senior sent to the Admin; `edits`: what the Senior changed in between.
async function pageForAdmin(overrides, { edits, note } = {}) {
  const formData = await completeSpecializationFormData(overrides);
  const { body } = await t.api(intern, 'POST', '/api/drafts', { pageType: 'specialization' });
  const id = body.draft.id;
  // An intern can't save the AI-written fields: put there as if the AI had written them.
  await t.query('UPDATE drafts SET form_data_json = $1 WHERE id = $2', [JSON.stringify(formData), id]);
  await act(intern, id, 'send-to-senior');
  if (edits) assert.equal((await t.api(senior, 'PUT', `/api/drafts/${id}`, { formData: { ...formData, ...edits } })).status, 200);
  await act(senior, id, 'send-to-admin', note);
  return id;
}

test('only the Admin can read these', async () => {
  for (const path of ['queue', 'blogs', 'activity', 'pages/draft_1', 'pages/draft_1/publish-check']) {
    assert.equal((await t.api(senior, 'GET', `/api/review/${path}`)).status, 403, path);
    assert.equal((await t.api(null, 'GET', `/api/review/${path}`)).status, 401, path);
  }
  assert.equal((await t.api(admin, 'GET', '/api/review/pages/draft_1')).status, 404);
  assert.equal((await t.api(admin, 'GET', '/api/review/pages/nonsense')).status, 404);
});

test('a page from review to published: queue, edits in review, approval, address, live', async () => {
  const id = await pageForAdmin({ about_content: 'Written by the intern.', eligibility_content: 'Any degree.' }, {
    // One real change, and one of formatting only (what opening a page in the editor does).
    edits: { about_content: '<p>Rewritten by the Senior.</p>', eligibility_content: '<p>Any degree.</p>' },
    note: 'Please check the About section.'
  });

  const [waiting] = await queue();
  assert.equal(waiting.id, id);
  assert.equal(waiting.status, 'admin_review');
  assert.equal(waiting.title, 'Test University Online MBA in Marketing Management');
  assert.equal(waiting.university, null, 'the title already names it');
  assert.equal(waiting.sentBy, 'Senior Phone');
  assert.equal(waiting.hasNote, true);
  assert.equal(waiting.missing, 0);

  const { body: review } = await t.api(admin, 'GET', `/api/review/pages/${id}`);
  const fields = new Map(review.page.sections.flatMap(s => s.fields).map(f => [f.key, f]));
  assert.equal(review.writer, 'Intern Phone');
  assert.equal(review.reviewer, 'Senior Phone');
  assert.equal(review.note.message, 'Please check the About section.');
  assert.equal(review.note.role, 'senior');
  assert.equal(review.approval, null);
  assert.equal(review.page.filled, review.page.required);
  assert.deepEqual([...fields.values()].filter(f => f.edited).map(f => f.key), ['about_content']);

  assert.equal((await t.api(admin, 'GET', `/api/review/pages/${id}/publish-check`)).status, 409, 'not approved yet');
  await act(admin, id, 'approve');
  const [approved] = await queue();
  assert.equal(approved.status, 'approved');
  assert.equal(approved.approvedBy, 'Admin Phone');
  assert.equal((await t.api(admin, 'GET', `/api/review/pages/${id}`)).body.approval.byMe, true);

  const check = (await t.api(admin, 'GET', `/api/review/pages/${id}/publish-check`)).body;
  assert.equal(check.mode, 'new');
  assert.equal(check.url, `${SITE}/test-university-online-mba-in-marketing-management/`);
  assert.equal(check.site.staging, true);
  const before = posts.size;
  assert.equal(before, 1, 'checking makes nothing on WordPress');

  const published = await t.api(admin, 'POST', `/api/drafts/${id}/publish-to-wordpress`);
  assert.equal(published.status, 200, JSON.stringify(published.body));
  assert.equal(published.body.draft.wordpress_url, check.url, 'the expected address was right');
  assert.deepEqual(await queue(), [], 'nothing left to do');
  const after = (await t.api(admin, 'GET', `/api/review/pages/${id}`)).body;
  assert.equal(after.published.url, check.url);
  assert.ok(after.published.at);

  // Published again: an update, naming what would change on the live page.
  assert.deepEqual((await t.api(admin, 'GET', `/api/review/pages/${id}/publish-check`)).body.changes, []);
  posts.get(published.body.draft.wordpress_post_id).acf.about_content = '<p>Typed into WordPress.</p>';
  const update = (await t.api(admin, 'GET', `/api/review/pages/${id}/publish-check`)).body;
  assert.equal(update.mode, 'update');
  assert.equal(update.url, check.url);
  assert.deepEqual(update.changes, ['About Content']);

  // Reopened and approved again: it's back under To publish until it goes up again.
  await act(admin, id, 'reopen');
  await act(admin, id, 'approve');
  const [again] = await queue();
  assert.equal(again.id, id);
  assert.equal(again.onWordPress, true);
  assert.equal((await t.api(admin, 'POST', `/api/drafts/${id}/publish-to-wordpress`)).status, 200);
  assert.deepEqual(await queue(), []);
});

test('activity: everyone\'s hand-offs, approvals and publishes, seen from the Admin', async () => {
  const { activity } = (await t.api(admin, 'GET', '/api/review/activity')).body;
  const of = type => activity.find(a => a.type === type);
  assert.equal(of('sent_to_senior').direction, 'other');
  assert.equal(of('sent_to_admin').direction, 'received');
  assert.equal(of('sent_to_admin').note, 'Please check the About section.');
  assert.equal(of('approved').direction, 'sent');
  assert.equal(of('published').url, `${SITE}/test-university-online-mba-in-marketing-management/`);
  assert.equal(of('published').title, 'Test University Online MBA in Marketing Management');
});

test('someone else\'s page at the address: said, and never offered as a new page', async () => {
  const id = await pageForAdmin({ spec_name: 'Online MBA in Finance' });
  await act(admin, id, 'approve');
  const other = addPost({ slug: 'test-university-online-mba-in-finance', title: 'MBA Finance (old)' });
  const check = (await t.api(admin, 'GET', `/api/review/pages/${id}/publish-check`)).body;
  assert.equal(check.mode, 'taken');
  assert.deepEqual(check.taken, { id: other.id, title: 'MBA Finance (old)', status: 'publish' });
  assert.equal(check.url, other.link);
  posts.delete(other.id);
  assert.equal((await t.api(admin, 'GET', `/api/review/pages/${id}/publish-check`)).body.mode, 'new');
});

test('a page deleted on WordPress is published as a new one', async () => {
  const id = await pageForAdmin({ spec_name: 'Online MBA in Retail' });
  await act(admin, id, 'approve');
  const { body } = await t.api(admin, 'POST', `/api/drafts/${id}/publish-to-wordpress`);
  posts.delete(body.draft.wordpress_post_id);
  const check = (await t.api(admin, 'GET', `/api/review/pages/${id}/publish-check`)).body;
  assert.equal(check.mode, 'new');
  assert.equal(check.recreated, true);
});

test('WordPress not set up: said plainly, nothing offered', async () => {
  const id = await pageForAdmin({ spec_name: 'Online MBA in Logistics' });
  await act(admin, id, 'approve');
  const { siteUrl } = config.wordpress;
  config.wordpress.siteUrl = '';
  const r = await t.api(admin, 'GET', `/api/review/pages/${id}/publish-check`);
  config.wordpress.siteUrl = siteUrl;
  assert.equal(r.status, 503);
  assert.match(r.body.error, /WordPress isn't set up/);
});

test('sent back by the Admin: gone from the queue; the Senior\'s next edits are still marked against the intern\'s copy', async () => {
  const id = await pageForAdmin({ spec_name: 'Online MBA in Law', about_content: 'First.' }, { edits: { about_content: 'Second.' } });
  await act(admin, id, 'revert-to-senior', 'Add a source');
  assert.ok(!(await queue()).some(i => i.id === id));
  await act(senior, id, 'send-to-admin');
  const { body } = await t.api(admin, 'GET', `/api/review/pages/${id}`);
  assert.equal(body.page.sections.flatMap(s => s.fields).find(f => f.key === 'about_content').edited, true);
});

test('a page missing something says so, and can\'t be approved', async () => {
  const id = await pageForAdmin({ spec_name: 'Online MBA in Aviation' });
  const { rows: [row] } = await t.query('SELECT form_data_json FROM drafts WHERE id = $1', [id]);
  await t.query('UPDATE drafts SET form_data_json = $1 WHERE id = $2', [JSON.stringify({ ...JSON.parse(row.form_data_json), about_content: '', university_id: '' }), id]);
  const item = (await queue()).find(i => i.id === id);
  assert.equal(item.missing, 2);
  const { page } = (await t.api(admin, 'GET', `/api/review/pages/${id}`)).body;
  assert.equal(page.required - page.filled, 2);
  assert.ok(page.missing.includes('About Content'));
  assert.ok(page.missing.includes('University Name (not picked from the list)'));
  assert.notEqual((await t.api(admin, 'PATCH', `/api/drafts/${id}/status`, { action: 'approve' })).status, 200);
});

test('queue poll with nothing changed: pages not read again, under 1 KB from the database', async () => {
  await queue();
  t.resetStats();
  await queue();
  assert.ok(!t.stats.log.some(q => q.includes('LEFT JOIN LATERAL')), 'every page was read again though nothing changed');
  assert.ok(t.stats.queries <= 3, `${t.stats.queries} queries`);
  assert.ok(t.stats.bytes < 1024, `${t.stats.bytes} bytes`);
});

test('which site: only an address that says so is staging', () => {
  const { siteUrl } = config.wordpress;
  const staging = url => { config.wordpress.siteUrl = url; return wordpressSite().staging; };
  assert.equal(staging('https://staging.degreebaba.com'), true);
  assert.equal(staging('https://degreebaba-staging.example.com'), true);
  assert.equal(staging('https://degreebaba.com'), false);
  assert.equal(staging('https://www.latestdegrees.com'), false, '"test" inside a word isn\'t a test site');
  assert.equal(staging('https://degreebaba.dev'), false, 'nor is an address that only ends that way');
  config.wordpress.siteUrl = siteUrl;
});

test('the expected address follows WordPress\'s own rules', () => {
  assert.equal(wordpressSlug('MBA in Sales &amp; Marketing'), 'mba-in-sales-marketing');
  assert.equal(wordpressSlug('B.Com / M.Com – Café (Online)'), 'b-com-m-com-cafe-online');
});

test('live page compared by its words, in WordPress\'s own shapes', () => {
  assert.ok(sameOnPage('Same words', '<p>Same  words</p>'));
  assert.ok(sameOnPage([], false));
  assert.ok(sameOnPage('5', 5));
  assert.ok(sameOnPage([{ a: 'x' }], [{ a: 'x', added_by_wordpress: 'y' }]));
  assert.ok(!sameOnPage([{ a: 'x' }], [{ a: 'x' }, { a: 'z' }]));
  assert.ok(!sameOnPage('New', 'Old'));
});

// --- The screens' own rules ----------------------------------------------------------------------
test('who gets the phone screens: phones either way up, not a tablet or a half-width window', () => {
  assert.equal(isPhoneScreen({ width: 360, coarsePointer: true, shortSide: 360 }), true);
  assert.equal(isPhoneScreen({ width: 844, coarsePointer: true, shortSide: 390 }), true);
  assert.equal(isPhoneScreen({ width: 820, coarsePointer: true, shortSide: 820 }), false);
  assert.equal(isPhoneScreen({ width: 700, coarsePointer: false, shortSide: 1080 }), false);
});

test('addresses: each screen has one, anything else is the queue', () => {
  assert.deepEqual(parseRoute('#/pages/draft_12/send-back'), { name: 'page', id: 'draft_12', sendingBack: true });
  assert.deepEqual(parseRoute('#/publish/draft_12'), { name: 'publish', id: 'draft_12' });
  assert.deepEqual(parseRoute('#/activity'), { name: 'activity' });
  assert.deepEqual(parseRoute('#/blogs'), { name: 'blogs' });
  assert.deepEqual(parseRoute('#/blogs/12'), { name: 'blog', id: 12, sheet: null });
  for (const sheet of ['approve', 'send-back', 'take-back']) assert.deepEqual(parseRoute(`#/blogs/12/${sheet}`), { name: 'blog', id: 12, sheet });
  assert.deepEqual(parseRoute('#/blogs/12/publish'), { name: 'blog-publish', id: 12 });
  for (const other of ['', '#', '#/pages', '#/pages/../x', '#/publish/draft_1/send-back', '#/blogs/draft_1', '#/blogs/12/delete']) assert.deepEqual(parseRoute(other), { name: 'queue' });
  assert.equal(pathOfItem({ id: 'draft_1', status: 'approved' }), '/publish/draft_1');
});

test('times read as a person would say them', () => {
  const now = new Date(2026, 11, 28, 10, 0).getTime();
  const at = (...args) => new Date(...args).toISOString();
  assert.equal(timeAgo(at(2026, 11, 28, 9, 59, 40), now), 'just now');
  assert.equal(timeAgo(at(2026, 11, 28, 9, 15), now), '45 min ago');
  assert.equal(timeAgo(at(2026, 11, 27, 23, 0), now), '11 h ago');
  assert.equal(timeAgo(at(2026, 11, 26, 9, 0), now), '2 d ago');
  assert.equal(dayLabel(at(2026, 11, 27, 23, 0), now), 'Yesterday');
  assert.match(dayLabel(at(2025, 11, 27), now), /2025/);
});

test('links in a page\'s text: web addresses only', () => {
  assert.equal(safeUrl('https://degreebaba.com/x'), 'https://degreebaba.com/x');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', '/relative', '', null]) assert.equal(safeUrl(bad), null);
});

test('publishing: what the button says, and when there isn\'t one', () => {
  const staging = { host: 'staging.degreebaba.com', staging: true };
  assert.equal(publishPlan({ mode: 'new', site: staging }).button, 'Publish to staging');
  assert.equal(publishPlan({ mode: 'update', site: { staging: false }, changes: ['About'] }).button, 'Update on the live site');
  assert.equal(publishPlan({ mode: 'update', site: staging, changes: ['About'] }).detail, '1 field will change');
  assert.equal(publishPlan({ mode: 'taken', site: staging }).canPublish, false);
  assert.equal(notSentLine('linked_course ("Online MBA" isn\'t there yet)'), 'Linked course ("Online MBA" isn\'t there yet)', 'no internal field names on the phone');
  assert.equal(notSentLine('institution tag "Amrita" (couldn\'t set it)'), 'Institution tag "Amrita" (couldn\'t set it)');
});

test('after a publish with no answer: live only if the page really moved on', () => {
  assert.equal(wentLive(null, null), false);
  assert.equal(wentLive(null, { url: 'https://x.test/a', at: '2026-12-28T10:00:00Z' }), true);
  const earlier = { url: 'https://x.test/a', at: '2026-12-01T10:00:00Z' };
  assert.equal(wentLive(earlier, earlier), false);
  assert.equal(wentLive(earlier, { ...earlier, at: '2026-12-28T10:00:00Z' }), true);
  assert.equal(wentLive({ url: 'https://x.test/a', at: null }, { url: 'https://x.test/a', at: null }), false, 'published before these records began');
});

test('small helpers: quick notes, send-back names, chips', () => {
  assert.equal(addQuickNote('', 'Add a source'), 'Add a source');
  assert.equal(addQuickNote('Fees are old.', 'Add a source'), 'Fees are old.\nAdd a source');
  assert.equal(addQuickNote('Add a source', 'Add a source'), 'Add a source');
  assert.deepEqual(sendBackTargets({ reviewer: 'Krishna Porwal', writer: null }).map(x => [x.name, x.button]), [['Krishna Porwal', 'Krishna'], ['All interns', 'the interns']]);
  assert.deepEqual(typeChips([{ pageType: 'course' }, { pageType: 'course' }]).map(c => `${c.label} ${c.count}`), ['All 2', 'Course 2']);
  assert.deepEqual(heroChips([{ key: 'naac_grade', value: 'A+' }, { key: 'established_year', value: '2010' }, { key: 'mode', value: 'x'.repeat(40) }]), ['Set up 2010', 'NAAC A+']);
});

test('activity: a day\'s Micro App imports are one line; "Sent back" names who', () => {
  const now = new Date(2026, 11, 28, 18, 0).getTime();
  const item = (id, extra) => ({ id, type: 'sent_to_interns', title: id, at: new Date(2026, 11, 28, 9, 0).toISOString(), by: 'Document Parser', byParser: true, ...extra });
  const [today] = groupActivity([item('a'), item('b', { byParser: false, by: 'Mistu', type: 'sent_to_senior' }), item('c')], now);
  assert.equal(today.label, 'Today');
  assert.deepEqual(today.entries.map(e => (e.imports ? e.imports.map(i => i.id) : e.item.id)), [['a', 'c'], 'b']);
  const back = activityLine({ type: 'reverted_to_intern', direction: 'sent', by: 'Swanand', to: 'Mistu Sutradhar', title: 'X' });
  assert.equal(`${back.who} ${back.before} ${back.title} ${back.after}`, 'You sent X back to Mistu');
});
