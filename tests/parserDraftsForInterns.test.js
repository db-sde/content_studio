// Drafts from the micro app work for an Intern the same as drafts made here: given to an intern, the
// intern can work on them. The differences that remain are deliberate - they have their own tab, and
// their text fields (the Word document's text, not AI output) are the intern's to correct.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startTestApp } from './helpers/testApp.js';
import { canEditField, getLockReason } from '../src/utils/permissions.js';

let t, senior, admin, harshita, mistu, parserUserId;
before(async () => {
  t = await startTestApp();
  senior = await t.createUser('Parser Senior', 'senior');
  admin = await t.createUser('Parser Admin', 'admin');
  harshita = await t.createUser('Parser Harshita', 'intern');
  mistu = await t.createUser('Parser Mistu', 'intern');
  parserUserId = (await t.query("SELECT id FROM users WHERE email = 'document-parser@system.degreebaba'")).rows[0].id;
});
beforeEach(async () => { await t.query('DELETE FROM drafts'); });
after(async () => { await t.close(); });

let seq = 0;
// As the micro app's import makes them: in Senior Review, created and "submitted" by the Document Parser.
async function parserDraft({ status = 'senior_review', submittedBy = parserUserId, assignedTo = null } = {}) {
  const id = `draft_${900000 + ++seq}`;
  await t.query(
    `INSERT INTO drafts (id, page_type, form_data_json, status, created_by_user_id, last_edited_by_user_id, submitted_by_user_id, source, assigned_to_user_id)
     VALUES ($1, 'specialization', $2, $3, $4, $4, $5, 'parser', $6)`,
    [id, JSON.stringify({ spec_name: 'Online MBA in Marketing', about_content: 'Parsed from the Word document.' }), status, parserUserId, submittedBy, assignedTo?.id ?? null]
  );
  return id;
}
const row = async (id) => (await t.query('SELECT status, assigned_to_user_id, prioritized_at, form_data_json FROM drafts WHERE id = $1', [id])).rows[0];
const notes = async (id, user) => (await t.query('SELECT type FROM notifications WHERE draft_id = $1 AND recipient_user_id = $2 ORDER BY id', [id, user.id])).rows.map(r => r.type);

test('giving a micro app draft to an intern hands it over: Intern Editing, with them, and they\'re told', async () => {
  const id = await parserDraft();
  const r = await t.api(senior, 'PATCH', `/api/drafts/${id}/assign`, { userId: harshita.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.handedOver, true);
  const d = await row(id);
  assert.equal(d.status, 'intern_editing');
  assert.equal(d.assigned_to_user_id, harshita.id);
  assert.equal(d.prioritized_at, null, 'a first hand-over, not a "sent back"');
  assert.deepEqual(await notes(id, harshita), ['assigned_to_intern']);

  // Reassigning it while it's with an intern just changes the intern, as for any draft.
  const again = await t.api(senior, 'PATCH', `/api/drafts/${id}/assign`, { userId: mistu.id });
  assert.equal(again.body.handedOver, false);
  assert.equal((await row(id)).status, 'intern_editing');
});

test('one already given to an intern but left in Senior Review is handed over by picking that intern again', async () => {
  const id = await parserDraft({ assignedTo: harshita });
  const r = await t.api(senior, 'PATCH', `/api/drafts/${id}/assign`, { userId: harshita.id });
  assert.equal(r.body.handedOver, true);
  assert.equal((await row(id)).status, 'intern_editing');
  assert.deepEqual(await notes(id, harshita), ['assigned_to_intern'], 'told it\'s theirs to work on now');
});

test('no hand-over once an intern has sent it on, or for a draft made here, or when clearing the intern', async () => {
  const sentOn = await parserDraft({ submittedBy: harshita.id, assignedTo: harshita });
  assert.equal((await t.api(senior, 'PATCH', `/api/drafts/${sentOn}/assign`, { userId: mistu.id })).body.handedOver, false);
  assert.equal((await row(sentOn)).status, 'senior_review', 'the Senior is reviewing it - reassigning doesn\'t take it back');

  const { body } = await t.api(senior, 'POST', '/api/drafts', { pageType: 'specialization' });
  await t.query("UPDATE drafts SET status = 'senior_review' WHERE id = $1", [body.draft.id]);
  assert.equal((await t.api(senior, 'PATCH', `/api/drafts/${body.draft.id}/assign`, { userId: mistu.id })).body.handedOver, false);
  assert.equal((await row(body.draft.id)).status, 'senior_review');

  const unassigned = await parserDraft({ assignedTo: harshita });
  assert.equal((await t.api(senior, 'PATCH', `/api/drafts/${unassigned}/assign`, { userId: null })).body.handedOver, false);
  assert.equal((await row(unassigned)).status, 'senior_review');
});

test('in bulk: assigning alone hands micro app drafts over; a status chosen with it wins', async () => {
  const a = await parserDraft();
  const b = await parserDraft();
  const r = await t.api(senior, 'POST', '/api/drafts/bulk', { ids: [a, b], action: 'move', assignTo: harshita.id });
  assert.deepEqual(r.body.done, [a, b]);
  for (const id of [a, b]) assert.equal((await row(id)).status, 'intern_editing');
  assert.deepEqual(await notes(a, harshita), ['assigned_to_intern'], 'told once');

  const c = await parserDraft();
  const moved = await t.api(admin, 'POST', '/api/drafts/bulk', { ids: [c], action: 'move', targetStatus: 'admin_review', assignTo: mistu.id });
  assert.deepEqual(moved.body.done, [c]);
  assert.deepEqual([(await row(c)).status, (await row(c)).assigned_to_user_id], ['admin_review', mistu.id]);
});

test('the intern edits a micro app draft\'s text fields, as they couldn\'t on a draft made here', async () => {
  const id = await parserDraft();
  await t.api(senior, 'PATCH', `/api/drafts/${id}/assign`, { userId: harshita.id });
  const r = await t.api(harshita, 'PUT', `/api/drafts/${id}`, { formData: { spec_name: 'Online MBA in Marketing Management', about_content: 'Corrected by the intern.' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.skippedKeys, undefined);
  const saved = JSON.parse((await row(id)).form_data_json);
  assert.equal(saved.about_content, 'Corrected by the intern.');
  assert.equal(saved.spec_name, 'Online MBA in Marketing Management');

  // Another intern still can't; nor can she once it's gone back to the Senior.
  const other = await t.api(mistu, 'PUT', `/api/drafts/${id}`, { formData: { about_content: 'Not mine.' } });
  assert.ok([403, 409].includes(other.status) || other.body.skippedKeys?.includes('about_content'), JSON.stringify(other.body));
  await t.query("UPDATE drafts SET status = 'senior_review' WHERE id = $1", [id]);
  const late = await t.api(harshita, 'PUT', `/api/drafts/${id}`, { formData: { about_content: 'Too late.' } });
  assert.ok(late.status === 403 || late.body.skippedKeys?.includes('about_content'), JSON.stringify(late.body));
  assert.equal(JSON.parse((await row(id)).form_data_json).about_content, 'Corrected by the intern.');

  // A draft made here: the AI-written field stays locked for the intern unless a Senior unlocks it.
  const { body } = await t.api(harshita, 'POST', '/api/drafts', { pageType: 'specialization' });
  const own = await t.api(harshita, 'PUT', `/api/drafts/${body.draft.id}`, { formData: { spec_name: 'Mine', about_content: 'Written by hand.' } });
  assert.deepEqual(own.body.skippedKeys, ['about_content']);
});

test('the field rule itself: document text is the intern\'s while the draft is theirs, and says so', () => {
  const ai = { key: 'about_content', aiAssist: true };
  const ctx = { role: 'intern', draftStatus: 'intern_editing', allowInternAiEdit: false, isDraftOwner: true };
  assert.equal(canEditField(ai, ctx), false);
  assert.equal(getLockReason(ai, ctx), 'AI-generated field');
  assert.equal(canEditField(ai, { ...ctx, fromDocument: true }), true);
  assert.equal(getLockReason(ai, { ...ctx, fromDocument: true }), null);
  assert.equal(canEditField(ai, { ...ctx, fromDocument: true, isDraftOwner: false }), false);
  assert.equal(canEditField(ai, { ...ctx, fromDocument: true, draftStatus: 'senior_review' }), false);
  assert.equal(canEditField({ key: 'x', internWritable: false }, { ...ctx, fromDocument: true }), false, 'Senior-only fields stay Senior-only');
});

test('migration 016 hands over micro app drafts given to an intern before assigning did', async () => {
  const stuck = await parserDraft({ assignedTo: harshita });                         // the case: left in Senior Review
  const sentOn = await parserDraft({ assignedTo: harshita, submittedBy: harshita.id }); // the Senior is reviewing it
  const noIntern = await parserDraft();                                              // no one to hand it to
  const gone = await t.createUser('Parser Gone', 'intern');
  await t.query("UPDATE users SET deactivated_at = '2026-12-01T00:00:00Z' WHERE id = $1", [gone.id]);
  const toGone = await parserDraft({ assignedTo: gone });
  const sql = readFileSync(new URL('../server/db/migrations_pg/016_parser_drafts_to_their_interns.sql', import.meta.url), 'utf8');
  await t.query(sql);
  await t.query(sql); // safe to re-run
  assert.equal((await row(stuck)).status, 'intern_editing');
  for (const id of [sentOn, noIntern, toGone]) assert.equal((await row(id)).status, 'senior_review', id);

  // ...and its intern can now edit it and send it to the Senior.
  const put = await t.api(harshita, 'PUT', `/api/drafts/${stuck}`, { formData: { about_content: 'Fixed by Harshita.' } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(put.body.skippedKeys, undefined);
});

test('in bulk, re-picking the intern a waiting micro app draft already has hands it over', async () => {
  const id = await parserDraft({ assignedTo: harshita });
  const r = await t.api(senior, 'POST', '/api/drafts/bulk', { ids: [id], action: 'move', assignTo: harshita.id });
  assert.deepEqual(r.body.done, [id], JSON.stringify(r.body));
  assert.equal((await row(id)).status, 'intern_editing');
  // Nothing left to do the second time.
  const again = await t.api(senior, 'POST', '/api/drafts/bulk', { ids: [id], action: 'move', assignTo: harshita.id });
  assert.deepEqual(again.body.unchanged, [id]);
});
