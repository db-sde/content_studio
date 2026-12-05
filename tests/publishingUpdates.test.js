// "Apply publishing updates": pages published before a change to how pages are published get just
// the fields that change touches, worked out against what each live page holds now - never the whole
// draft again, so edits made in WordPress since stay, and a page in Trash stays there.
// WordPress is a stand-in on this machine that keeps every ACF field a request doesn't name, as the
// real site does (checked on staging).
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { startTestApp } from './helpers/testApp.js';
import { config } from '../server/config.js';
import { __clearWordPressCachesForTests } from '../server/integrations/wordpressClient.js';
import { publishingUpdates } from '../server/integrations/wordpressAcf.js';
import { waitForPublishingUpdates } from '../server/integrations/publishingUpdates.js';

const STATS = [{ stat_label: 'Placement Rate', stat_value: '92%' }, { stat_label: 'Average Package', stat_value: '₹6 LPA' }];
const LIST = '<p>Some of the placement services include:</p><ul><li>Placement Rate – 92%</li><li>Average Package – ₹6 LPA</li></ul>';

// ---------------------------------------------------------------- what changes
test('only the fields the publishing changes touch, against the live page', () => {
  const live = { placement_content: '<p>Edited in WordPress.</p>', syllabus_content: 'AI text.', about_content: 'x' };
  assert.deepEqual(publishingUpdates({ placement_stats: STATS, placement_content: '<p>Draft text.</p>', about_content: 'y' }, 'course', live), {
    placement_content: `<p>Edited in WordPress.</p>${LIST}`
  }, 'the list goes under what the page shows now, not the draft\'s text; nothing else is sent');

  // Already done (or typed in by hand): nothing to change.
  assert.deepEqual(publishingUpdates({ placement_stats: STATS }, 'university', { placement_content: `<p>Text.</p>${LIST}` }), {});
  assert.deepEqual(publishingUpdates({ placement_stats: [] }, 'university', { placement_content: '<p>Text.</p>' }), {});

  // Specialization: the paragraph as Syllabus Content - unless the page already shows it.
  assert.deepEqual(publishingUpdates({ syllabus_section_paragraph: 'The paragraph.', syllabus_content: 'AI text.' }, 'specialization', live),
    { syllabus_content: 'The paragraph.' });
  assert.deepEqual(publishingUpdates({ syllabus_section_paragraph: 'The  paragraph.' }, 'specialization', { syllabus_content: '<p>The paragraph.</p>' }), {});
  assert.deepEqual(publishingUpdates({ syllabus_section_paragraph: '' }, 'specialization', live), {}, 'no paragraph: the AI text stays');
  assert.deepEqual(publishingUpdates({ syllabus_section_paragraph: 'The paragraph.' }, 'course', live), {}, 'courses show their syllabus differently');

  // University: a filled Accreditations Paragraph.
  assert.deepEqual(publishingUpdates({ accreditation_paragraph: 'Approved by UGC.' }, 'university', {}), { accreditation_paragraph: 'Approved by UGC.' });
  assert.deepEqual(publishingUpdates({ accreditation_paragraph: '' }, 'university', { accreditation_paragraph: 'Typed in WordPress.' }), {}, 'an empty one never blanks the page');
});

// ---------------------------------------------------------------- the Admin's run
let t, admin, senior, wpServer;
const pages = new Map(); // "type:id" -> { status, acf }
const puts = [];

before(async () => {
  const wp = express();
  wp.use(express.json());
  wp.use((req, res) => {
    const m = /^\/wp-json\/wp\/v2\/(university|course|specialization)\/(\d+)$/.exec(req.path);
    if (!m) return res.status(404).json({ code: 'rest_no_route' });
    const page = pages.get(`${m[1]}:${m[2]}`);
    if (!page) return res.status(404).json({ code: 'rest_post_invalid_id' });
    if (req.method === 'GET') return res.json({ id: Number(m[2]), status: page.status, acf: page.acf });
    if (req.method === 'PUT') {
      puts.push({ type: m[1], id: Number(m[2]), body: req.body });
      Object.assign(page.acf, req.body.acf); // fields not named are kept
      return res.json({ id: Number(m[2]), status: page.status, link: `https://staging.degreebaba.com/${m[1]}/page-${m[2]}/`, acf: page.acf });
    }
    res.status(405).end();
  });
  wpServer = await new Promise(resolve => { const s = wp.listen(0, '127.0.0.1', () => resolve(s)); });
  Object.assign(config.wordpress, { siteUrl: `http://127.0.0.1:${wpServer.address().port}`, appUser: 'editor', appPassword: 'abcd efgh ijkl mnop qrst uvwx' });
  Object.assign(config.chatbot, { baseUrl: '', webhookSecret: '' });
  __clearWordPressCachesForTests();
  t = await startTestApp();
  admin = await t.createUser('Admin', 'admin');
  senior = await t.createUser('Senior', 'senior');
});
beforeEach(async () => {
  pages.clear();
  puts.length = 0;
  await t.query('DELETE FROM drafts');
});
after(async () => {
  wpServer.closeAllConnections();
  await new Promise(r => wpServer.close(r));
  assert.deepEqual(globalThis.__blockedRequests, [], 'a test tried to reach an outside service');
  await t.close();
});

const byId = (a, b) => Number(a[1]) - Number(b[1]);

async function draft(pageType, formData, { status = 'approved', postId, updatedAt = '2026-12-01T00:00:00Z' } = {}) {
  const { body } = await t.api(admin, 'POST', '/api/drafts', { pageType });
  await t.query('UPDATE drafts SET status = $1, form_data_json = $2, wordpress_post_id = $3, updated_at = $4 WHERE id = $5',
    [status, JSON.stringify(formData), postId ?? null, updatedAt, body.draft.id]);
  return body.draft.id;
}

test('an Admin applies the changes to live pages only, field by field', async () => {
  pages.set('course:11', { status: 'publish', acf: { placement_content: '<p>Fixed in WordPress.</p>', about_content: '<p>Live about.</p>', linked_university: 10 } });
  pages.set('specialization:12', { status: 'publish', acf: { syllabus_content: 'AI text.', placement_content: 'Spec text.' } });
  pages.set('university:13', { status: 'publish', acf: { placement_content: `<p>Done.</p>${LIST}` } });
  pages.set('course:14', { status: 'trash', acf: { placement_content: '<p>Old.</p>' } });
  await draft('course', { program_name: 'Online MBA', university_name: 'Test University', about_content: '<p>Draft about.</p>', placement_content: '<p>Draft text.</p>', placement_stats: STATS }, { postId: 11 });
  await draft('specialization', { spec_name: 'Marketing', syllabus_section_paragraph: 'The paragraph.', syllabus_content: 'AI text.', placement_stats: [] }, { postId: 12 });
  await draft('university', { university_name: 'Test University', placement_stats: STATS }, { postId: 13 });
  await draft('course', { program_name: 'Online BBA', placement_stats: STATS }, { postId: 14 });
  await draft('course', { program_name: 'Online MCA', placement_stats: STATS }, { postId: 15 }); // deleted in WordPress
  await draft('course', { program_name: 'Online BCA', placement_stats: STATS }, { postId: 16, status: 'admin_review' });
  await draft('course', { program_name: 'Online MA', placement_stats: STATS }); // never published

  for (const who of [senior, null]) assert.ok([401, 403].includes((await t.api(who, 'POST', '/api/wordpress/publishing-updates')).status));
  assert.deepEqual((await t.api(admin, 'GET', '/api/wordpress/publishing-updates')).body, { running: false });

  const started = await t.api(admin, 'POST', '/api/wordpress/publishing-updates');
  assert.equal(started.status, 202);
  assert.equal(started.body.total, 5);
  assert.equal(started.body.notApproved, 1, 'a reopened draft may hold unreviewed changes');
  await waitForPublishingUpdates();
  const { body: done } = await t.api(admin, 'GET', '/api/wordpress/publishing-updates');

  assert.equal(done.running, false);
  assert.equal(done.done, 5);
  assert.deepEqual(done.updated.map(p => [p.pageType, p.postId, p.fields]).sort(byId), [
    ['course', '11', ['placement_content']],
    ['specialization', '12', ['syllabus_content']]
  ]);
  assert.equal(done.unchanged, 1);
  assert.deepEqual(done.notLive.map(p => [p.postId, p.pageStatus]).sort(), [['14', 'trash'], ['15', null]]);
  assert.deepEqual(done.failed, []);

  assert.deepEqual(puts.map(p => [p.type, p.id, p.body]).sort(byId), [
    ['course', 11, { acf: { placement_content: `<p>Fixed in WordPress.</p>${LIST}` } }],
    ['specialization', 12, { acf: { syllabus_content: 'The paragraph.' } }]
  ], 'only the changed fields; no title, status or links');
  assert.equal(pages.get('course:11').acf.about_content, '<p>Live about.</p>', 'the rest of the page is as it was');
  assert.equal(pages.get('course:14').acf.placement_content, '<p>Old.</p>', 'a page in Trash is left there');

  // Run again: nothing left to do.
  await t.api(admin, 'POST', '/api/wordpress/publishing-updates');
  await waitForPublishingUpdates();
  const { body: again } = await t.api(admin, 'GET', '/api/wordpress/publishing-updates');
  assert.equal(again.updated.length, 0);
  assert.equal(again.unchanged, 3);
  assert.equal(puts.length, 2);
});

test('two drafts for one page: the newest counts; a failing page doesn\'t stop the rest', async () => {
  pages.set('course:21', { status: 'publish', acf: { placement_content: '<p>Text.</p>' } });
  // WordPress answers this one with a server error.
  pages.set('course:22', { status: 'publish', get acf() { throw new Error('boom'); } });
  await draft('course', { program_name: 'Old copy', placement_stats: [{ stat_label: 'Old', stat_value: '1' }] }, { postId: 21, updatedAt: '2026-11-01T00:00:00Z' });
  await draft('course', { program_name: 'New copy', placement_stats: [{ stat_label: 'New', stat_value: '2' }] }, { postId: 21, updatedAt: '2026-12-01T00:00:00Z' });
  await draft('course', { program_name: 'Broken', placement_stats: STATS }, { postId: 22 });

  await t.api(admin, 'POST', '/api/wordpress/publishing-updates');
  await waitForPublishingUpdates();
  const { body } = await t.api(admin, 'GET', '/api/wordpress/publishing-updates');
  assert.equal(body.total, 2);
  assert.deepEqual(body.updated.map(p => p.postId), ['21']);
  assert.match(pages.get('course:21').acf.placement_content, /New – 2/);
  assert.doesNotMatch(pages.get('course:21').acf.placement_content, /Old – 1/);
  assert.equal(body.failed.length, 1);
  assert.equal(body.failed[0].postId, '22');
});
