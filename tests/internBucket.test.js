// The interns' bucket: every page from the micro app lands with the interns (Intern Editing) without
// being any one intern's. Any intern may open and edit it; the first to save a change takes it, and
// from then on it's theirs alone, as if a Senior had assigned it to them.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startTestApp, TEST_UNIVERSITY } from './helpers/testApp.js';
import { sign } from '../server/integrations/parserImport.js';
import { isInInternBucket } from '../src/utils/permissions.js';

const SECRET = 'test-parser-import-secret-bucket-0123456789';
let t, senior, admin, harshita, mistu, parserUserId;
before(async () => {
  t = await startTestApp();
  t.config.parserImportSecret = SECRET;
  senior = await t.createUser('Bucket Senior', 'senior');
  admin = await t.createUser('Bucket Admin', 'admin');
  harshita = await t.createUser('Bucket Harshita', 'intern');
  mistu = await t.createUser('Bucket Mistu', 'intern');
  parserUserId = (await t.query("SELECT id FROM users WHERE email = 'document-parser@system.degreebaba'")).rows[0].id;
});
beforeEach(async () => { await t.query('DELETE FROM drafts'); });
after(async () => {
  assert.deepEqual(globalThis.__blockedRequests, [], 'a test tried to reach an outside service');
  await t.close();
});

let seq = 0;
async function imported(pageType = 'specialization') {
  const raw = JSON.stringify({ pageType, uploadId: `bucket-${++seq}`, filename: 'Page.docx',
    payload: { spec_name: 'Online MBA in Marketing', program_name: 'Online MBA', university_name: 'Bucket University Online' } });
  const ts = Math.floor(Date.now() / 1000);
  const res = await fetch(`${t.baseUrl}/api/import/parser-draft`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-parser-timestamp': String(ts), 'x-parser-signature': sign(SECRET, ts, Buffer.from(raw)) },
    body: raw
  });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  return body.draftId;
}
const row = async (id) => (await t.query('SELECT status, assigned_to_user_id, submitted_by_user_id, form_data_json FROM drafts WHERE id = $1', [id])).rows[0];

test('a page from the micro app is in the interns\' bucket, and every intern is told', async () => {
  const id = await imported();
  const d = await row(id);
  assert.equal(d.status, 'intern_editing');
  assert.equal(d.assigned_to_user_id, null);
  const { rows } = await t.query('SELECT type, recipient_role, recipient_user_id FROM notifications WHERE draft_id = $1', [id]);
  assert.deepEqual(rows.map(r => [r.type, r.recipient_role, r.recipient_user_id]), [['sent_to_interns', 'intern', null]]);
  // Both interns see it in their notifications.
  for (const intern of [harshita, mistu]) {
    const n = await t.api(intern, 'GET', '/api/notifications');
    assert.ok(n.body.notifications.some(x => x.draft_id === id && x.type === 'sent_to_interns'), intern.name);
  }
});

test('any intern can edit it - including its document-text fields - and the first to save takes it', async () => {
  const id = await imported();
  const first = await t.api(harshita, 'PUT', `/api/drafts/${id}`, { formData: { about_content: 'Corrected by Harshita.' } });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.skippedKeys, undefined);
  assert.equal((await row(id)).assigned_to_user_id, harshita.id);

  // Now it's Harshita's: Mistu's save is refused - and told why, so her autosave doesn't drop work quietly.
  const second = await t.api(mistu, 'PUT', `/api/drafts/${id}`, { formData: { about_content: 'Mistu was here.' } });
  assert.equal(second.status, 409);
  assert.equal(second.body.code, 'taken_by_another_intern');
  assert.match(second.body.error, /Bucket Harshita has already picked up this page/);
  assert.equal(JSON.parse((await row(id)).form_data_json).about_content, 'Corrected by Harshita.');

  // Harshita keeps editing, as with any draft of hers.
  const more = await t.api(harshita, 'PUT', `/api/drafts/${id}`, { formData: { about_content: 'Corrected again.' } });
  assert.equal(more.status, 200);
  assert.equal(JSON.parse((await row(id)).form_data_json).about_content, 'Corrected again.');
});

test('opening it (an autosave with no change) doesn\'t take it', async () => {
  const id = await imported();
  const draft = (await t.api(mistu, 'GET', `/api/drafts/${id}`)).body.draft;
  const r = await t.api(mistu, 'PUT', `/api/drafts/${id}`, { formData: draft.form_data });
  assert.equal(r.status, 200);
  assert.equal((await row(id)).assigned_to_user_id, null, 'still in the bucket');
});

test('a Senior or Admin editing it doesn\'t take it out of the bucket', async () => {
  const id = await imported();
  for (const who of [senior, admin]) {
    const r = await t.api(who, 'PUT', `/api/drafts/${id}`, { formData: { about_content: `Note from ${who.name}` } });
    assert.equal(r.status, 200);
  }
  assert.equal((await row(id)).assigned_to_user_id, null);
});

test('a Senior can still give it to a named intern - then only that intern can edit it', async () => {
  const id = await imported();
  const r = await t.api(senior, 'PATCH', `/api/drafts/${id}/assign`, { userId: mistu.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await row(id)).status, 'intern_editing');
  const notMine = await t.api(harshita, 'PUT', `/api/drafts/${id}`, { formData: { about_content: 'Not mine.' } });
  assert.equal(notMine.status, 409);
  const mine = await t.api(mistu, 'PUT', `/api/drafts/${id}`, { formData: { about_content: 'Mine.' } });
  assert.equal(mine.status, 200);

  // Clearing the intern puts it back in the bucket, for any intern again.
  await t.api(senior, 'PATCH', `/api/drafts/${id}/assign`, { userId: null });
  assert.equal((await row(id)).assigned_to_user_id, null);
  const back = await t.api(harshita, 'PUT', `/api/drafts/${id}`, { formData: { about_content: 'Picked up from the bucket.' } });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.equal((await row(id)).assigned_to_user_id, harshita.id);
});

test('sent back by a Senior with no intern on it, it goes back to the bucket and every intern is told', async () => {
  const id = await imported();
  await t.query("UPDATE drafts SET status = 'senior_review' WHERE id = $1", [id]);
  const r = await t.api(senior, 'PATCH', `/api/drafts/${id}/status`, { action: 'revert-to-intern', message: 'Please check the fees' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await row(id)).status, 'intern_editing');
  const { rows } = await t.query("SELECT recipient_role, recipient_user_id FROM notifications WHERE draft_id = $1 AND type = 'reverted_to_intern'", [id]);
  assert.deepEqual(rows.map(n => [n.recipient_role, n.recipient_user_id]), [['intern', null]]);
  // ...and an Admin's override to Intern Editing does the same.
  await t.query("UPDATE drafts SET status = 'admin_review' WHERE id = $1", [id]);
  const o = await t.api(admin, 'PATCH', `/api/drafts/${id}/status`, { action: 'admin-set-status', targetStatus: 'intern_editing' });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  assert.ok(isInInternBucket({ ...(await row(id)), source: 'parser' }));
});

test('an intern sending it to the Senior straight from the bucket takes it and is the submitter', async () => {
  const id = await imported('university');
  // Every field an intern can fill, filled, so it may be sent on.
  const { schemas } = await import('../src/config/schemas.js');
  const formData = {};
  schemas.university.sections.forEach(sec => sec.fields.forEach(f => {
    if (f.type !== 'REPEATER' && f.type !== 'IMAGE') formData[f.key] = `Filled ${f.key}`;
  }));
  formData.university_id = TEST_UNIVERSITY.id; // the university is one from the shared list
  await t.query('UPDATE drafts SET form_data_json = $1 WHERE id = $2', [JSON.stringify(formData), id]);
  const r = await t.api(mistu, 'PATCH', `/api/drafts/${id}/status`, { action: 'send-to-senior' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const d = await row(id);
  assert.equal(d.status, 'senior_review');
  assert.equal(d.assigned_to_user_id, mistu.id);
  assert.equal(d.submitted_by_user_id, mistu.id);
});

test('an intern can\'t delete a page from the bucket', async () => {
  const id = await imported();
  const r = await t.api(harshita, 'DELETE', `/api/drafts/${id}`);
  assert.equal(r.status, 403);
});

test('migration 018 moves pages waiting in Senior Review into the bucket - only ones no intern has had', async () => {
  const insert = async ({ status = 'senior_review', assignedTo = null, submittedBy = parserUserId } = {}) => {
    const id = `draft_${800000 + ++seq}`;
    await t.query(
      `INSERT INTO drafts (id, page_type, form_data_json, status, created_by_user_id, last_edited_by_user_id, submitted_by_user_id, source, assigned_to_user_id)
       VALUES ($1, 'course', '{}', $2, $3, $3, $4, 'parser', $5)`, [id, status, parserUserId, submittedBy, assignedTo]);
    return id;
  };
  const waiting = await insert();
  const sentOn = await insert({ submittedBy: harshita.id, assignedTo: harshita.id }); // the Senior is reviewing an intern's work
  const atAdmin = await insert({ status: 'admin_review' });
  const made = `draft_${800000 + ++seq}`;
  await t.query(`INSERT INTO drafts (id, page_type, form_data_json, status, created_by_user_id, last_edited_by_user_id) VALUES ($1, 'course', '{}', 'senior_review', $2, $2)`, [made, senior.id]);

  const sql = readFileSync(new URL('../server/db/migrations_pg/018_parser_drafts_to_intern_bucket.sql', import.meta.url), 'utf8');
  await t.query(sql);
  await t.query(sql); // safe to re-run
  assert.equal((await row(waiting)).status, 'intern_editing');
  assert.equal((await row(sentOn)).status, 'senior_review');
  assert.equal((await row(atAdmin)).status, 'admin_review');
  assert.equal((await row(made)).status, 'senior_review');

  // ...and any intern can now edit the moved one.
  const put = await t.api(mistu, 'PUT', `/api/drafts/${waiting}`, { formData: { program_name: 'Picked up' } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
});

test('isInInternBucket: a micro app page with the interns and no intern on it', () => {
  assert.equal(isInInternBucket({ source: 'parser', status: 'intern_editing', assigned_to_user_id: null }), true);
  assert.equal(isInInternBucket({ source: 'parser', status: 'intern_editing', assigned_to_user_id: 4 }), false);
  assert.equal(isInInternBucket({ source: 'parser', status: 'senior_review', assigned_to_user_id: null }), false);
  assert.equal(isInInternBucket({ source: null, status: 'intern_editing', assigned_to_user_id: null }), false);
  assert.equal(isInInternBucket(null), false);
});
