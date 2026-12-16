// Bulk actions on the Saved Drafts list (POST /api/drafts/bulk): move ticked drafts to a status and/or
// hand them to an intern in one go, or delete them - each draft checked by the same rules as its
// single-draft action, and only the drafts named are touched.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers/testApp.js';
import { runBulkInChunks } from '../src/utils/bulkInChunks.js';

let t, admin, senior, harshita, mistu;
before(async () => {
  t = await startTestApp();
  admin = await t.createUser('Bulk Admin', 'admin');
  senior = await t.createUser('Bulk Senior', 'senior');
  harshita = await t.createUser('Bulk Harshita', 'intern');
  mistu = await t.createUser('Bulk Mistu', 'intern');
});
beforeEach(async () => {
  await t.query('DELETE FROM drafts');
});
after(async () => {
  await t.close();
});

let seq = 0;
async function draft({ status = 'senior_review', source = null, assignedTo = null, createdBy = admin } = {}) {
  const id = `draft_bulk_${++seq}`;
  await t.query(
    'INSERT INTO drafts (id, page_type, form_data_json, created_by_user_id, last_edited_by_user_id, status, source, assigned_to_user_id) VALUES ($1, $2, $3, $4, $4, $5, $6, $7)',
    [id, 'specialization', JSON.stringify({ spec_name: `Spec ${seq}` }), createdBy.id, status, source, assignedTo?.id ?? null]
  );
  return id;
}
const row = async (id) => (await t.query('SELECT status, assigned_to_user_id, prioritized_at FROM drafts WHERE id = $1', [id])).rows[0];
const notesFor = async (user, ids) => (await t.query('SELECT draft_id, type FROM notifications WHERE recipient_user_id = $1 AND draft_id = ANY($2) ORDER BY id', [user.id, ids])).rows;
const bulk = (who, body) => t.api(who, 'POST', '/api/drafts/bulk', body);

test('an Admin sends drafts back to Intern Editing with a particular intern, from any stage', async () => {
  const ids = [
    await draft({ status: 'senior_review' }),
    await draft({ status: 'admin_review', assignedTo: mistu }),
    await draft({ status: 'approved', source: 'parser' }), // from the micro app, no intern yet
    await draft({ status: 'intern_editing', assignedTo: harshita }) // already there
  ];
  const r = await bulk(admin, { ids, action: 'move', targetStatus: 'intern_editing', assignTo: harshita.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.done, ids.slice(0, 3));
  assert.deepEqual(r.body.unchanged, [ids[3]]);
  assert.deepEqual(r.body.failed, []);
  for (const id of ids) {
    const d = await row(id);
    assert.equal(d.status, 'intern_editing', id);
    assert.equal(d.assigned_to_user_id, harshita.id, id);
  }
  assert.ok((await row(ids[0])).prioritized_at, 'a bounce back goes to the top, as for one draft');
  // Harshita hears once per draft handed to her - not "assigned" and "sent back" both.
  assert.deepEqual((await notesFor(harshita, ids)).map(n => [n.draft_id, n.type]), ids.slice(0, 3).map(id => [id, 'assigned_to_intern']));
  assert.deepEqual((await notesFor(mistu, ids)).map(n => n.type), ['unassigned_from_intern'], 'the intern it was taken from is told');
});

test('status only, intern only, and one draft failing doesn\'t stop the rest', async () => {
  const a = await draft({ status: 'admin_review' });
  const b = await draft({ status: 'senior_review' });
  const r = await bulk(admin, { ids: [a, b], action: 'move', targetStatus: 'approved' });
  // Neither has its required fields: refused one by one, with the reason.
  assert.equal(r.body.done.length, 0);
  assert.deepEqual(r.body.failed.map(f => f.error), ['This draft still has required fields missing', 'This draft still has required fields missing']);

  const moved = await bulk(admin, { ids: [a, b], action: 'move', targetStatus: 'senior_review' });
  assert.deepEqual([moved.body.done, moved.body.unchanged], [[a], [b]]);

  const assigned = await bulk(admin, { ids: [a, b], action: 'move', assignTo: mistu.id });
  assert.deepEqual(assigned.body.done, [a, b]);
  assert.equal((await row(a)).status, 'senior_review', 'the status is kept when only an intern is chosen');
  const cleared = await bulk(admin, { ids: [a], action: 'move', assignTo: null });
  assert.deepEqual(cleared.body.done, [a]);
  assert.equal((await row(a)).assigned_to_user_id, null);

  // An approved draft keeps its "no reassigning" rule when it isn't being moved out of Approved.
  const approved = await draft({ status: 'approved' });
  const refused = await bulk(admin, { ids: [approved], action: 'move', assignTo: mistu.id });
  assert.match(refused.body.failed[0].error, /approved draft cannot be reassigned/);
  assert.equal((await bulk(admin, { ids: [a], action: 'move', targetStatus: 'approved', assignTo: mistu.id })).status, 400);
  assert.match((await bulk(admin, { ids: [a], action: 'move', targetStatus: 'done' })).body.error, /targetStatus must be one of/);
  assert.equal((await bulk(admin, { ids: [a], action: 'move' })).status, 400);
});

test('a Senior moves drafts in bulk the ways they can one by one, never to Approved; an Intern can\'t', async () => {
  const { completeSpecializationFormData } = await import('./helpers/testApp.js');
  const complete = JSON.stringify(await completeSpecializationFormData());
  const fill = (id) => t.query('UPDATE drafts SET form_data_json = $1 WHERE id = $2', [complete, id]);

  // Senior Review -> Admin Review (needs the required fields, as for one draft).
  const ready = await draft({ status: 'senior_review' });
  await fill(ready);
  const incomplete = await draft({ status: 'senior_review' });
  const fromIntern = await draft({ status: 'intern_editing' });
  const toAdmin = await bulk(senior, { ids: [ready, incomplete, fromIntern], action: 'move', targetStatus: 'admin_review' });
  assert.equal(toAdmin.status, 200, JSON.stringify(toAdmin.body));
  assert.deepEqual(toAdmin.body.done, [ready]);
  assert.deepEqual(toAdmin.body.failed.map(f => [f.id, f.error]), [
    [incomplete, 'This draft still has required fields missing'],
    [fromIntern, 'A senior can\'t move a draft from Intern Editing to Admin Review - an Admin can']
  ]);
  assert.equal((await row(ready)).status, 'admin_review');
  const toAdmins = (await t.query("SELECT COUNT(*)::int n FROM notifications WHERE draft_id = $1 AND type = 'sent_to_admin'", [ready])).rows[0].n;
  assert.equal(toAdmins, 1, 'the Admins are told, as for one draft');

  // Intern Editing -> Senior Review, and Senior Review -> back to Intern Editing with an intern.
  await fill(fromIntern);
  assert.deepEqual((await bulk(senior, { ids: [fromIntern], action: 'move', targetStatus: 'senior_review' })).body.done, [fromIntern]);
  const parser = await draft({ status: 'senior_review', source: 'parser' }); // no intern yet
  const back = await bulk(senior, { ids: [incomplete, parser], action: 'move', targetStatus: 'intern_editing', assignTo: harshita.id });
  assert.deepEqual(back.body.done, [incomplete, parser]);
  for (const id of [incomplete, parser]) assert.deepEqual([(await row(id)).status, (await row(id)).assigned_to_user_id], ['intern_editing', harshita.id]);
  assert.deepEqual((await notesFor(harshita, [incomplete, parser])).map(n => n.type), ['assigned_to_intern', 'assigned_to_intern'], 'told once each');

  // A refused move changes nothing - not even the intern it would have assigned.
  const atAdmin = await draft({ status: 'admin_review', assignedTo: mistu });
  const refused = await bulk(senior, { ids: [atAdmin], action: 'move', targetStatus: 'intern_editing', assignTo: harshita.id });
  assert.match(refused.body.failed[0].error, /can't move a draft from Admin Review to Intern Editing/);
  assert.equal((await row(atAdmin)).assigned_to_user_id, mistu.id);
  const parserNoIntern = await draft({ status: 'senior_review', source: 'parser' });
  // A micro app page sent back with no intern goes to the interns' bucket, for any intern to pick up.
  assert.deepEqual((await bulk(senior, { ids: [parserNoIntern], action: 'move', targetStatus: 'intern_editing' })).body.done, [parserNoIntern]);
  assert.deepEqual([(await row(parserNoIntern)).status, (await row(parserNoIntern)).assigned_to_user_id], ['intern_editing', null]);

  assert.equal((await bulk(senior, { ids: [ready], action: 'move', targetStatus: 'approved' })).status, 403);
  const a = await draft({ status: 'senior_review' });
  assert.deepEqual((await bulk(senior, { ids: [a], action: 'move', assignTo: harshita.id })).body.done, [a]);
  assert.equal((await bulk(harshita, { ids: [a], action: 'move', targetStatus: 'senior_review' })).status, 403);
  assert.equal((await bulk(harshita, { ids: [a], action: 'move', assignTo: harshita.id })).status, 403);
  assert.equal((await bulk(null, { ids: [a], action: 'delete' })).status, 401);
});

test('delete removes exactly the drafts named - an Intern only their own', async () => {
  const keep = await draft();
  const gone = [await draft(), await draft({ status: 'approved' })];
  const r = await bulk(admin, { ids: gone, action: 'delete' });
  assert.deepEqual(r.body.done, gone);
  const left = (await t.query('SELECT id FROM drafts')).rows.map(d => d.id);
  assert.deepEqual(left, [keep], 'nothing else in the list is touched');

  const mine = await draft({ status: 'intern_editing', createdBy: harshita });
  const notMine = await draft({ status: 'intern_editing', assignedTo: harshita });
  const byIntern = await bulk(harshita, { ids: [mine, notMine, 'draft_missing'], action: 'delete' });
  assert.deepEqual(byIntern.body.done, [mine]);
  assert.deepEqual(byIntern.body.failed.map(f => f.id), [notMine, 'draft_missing']);
  assert.match(byIntern.body.failed[0].error, /Only a senior, an admin, or the intern who created/);

  for (const ids of [[], 'draft_1', Array(501).fill('x'), [1]]) assert.equal((await bulk(admin, { ids, action: 'delete' })).status, 400, JSON.stringify(ids).slice(0, 30));
  assert.equal((await bulk(admin, { ids: [keep], action: 'archive' })).status, 400);
});

test('the list sends a big selection in batches, counting up; if the server can\'t be reached the rest aren\'t tried', async () => {
  const ids = Array.from({ length: 45 }, (_, i) => `d${i}`);
  const sent = [];
  const progress = [];
  const send = async (chunk) => { sent.push(chunk.length); return { done: chunk.slice(1), unchanged: [chunk[0]], failed: [] }; };
  const r = await runBulkInChunks(ids, { action: 'delete' }, (n) => progress.push(n), { send });
  assert.deepEqual(sent, [20, 20, 5]);
  assert.deepEqual(progress, [20, 40, 45]);
  assert.equal(r.done.length + r.unchanged.length, 45);

  let calls = 0;
  const down = async (chunk) => { if (++calls === 2) throw new Error('Couldn\'t reach the server'); return { done: chunk, unchanged: [], failed: [] }; };
  const partial = await runBulkInChunks(ids, { action: 'delete' }, () => {}, { send: down });
  assert.equal(calls, 2, 'stopped after the failed batch');
  assert.equal(partial.done.length, 20);
  assert.equal(partial.failed.length, 25);
  assert.equal(partial.failed[0].error, 'Couldn\'t reach the server');
});
