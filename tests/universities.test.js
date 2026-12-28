// The shared university and program list: how a name is matched to it, who may change it, what a save
// leaves on a draft, that a page can't move on without a university from it, that duplicates are
// found by id, and the one-time script that matches the drafts made before it.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, completeSpecializationFormData, TEST_UNIVERSITY } from './helpers/testApp.js';
import {
  universityNameKey, matchUniversity, suggestUniversities, searchUniversities, universityFieldsFor, linkUniversity, needsUniversityLink
} from '../src/config/universities.js';
import { validateState, validateFactsOnly, transformToACF } from '../src/config/schemas.js';
import { listUniversities } from '../server/repositories/universitiesRepo.js';
import { linkDraftUniversities } from '../server/db/linkDraftUniversities.js';
import { sign } from '../server/integrations/parserImport.js';
import { buildDraftColumns, columnOptions, matchesColumn } from '../src/utils/draftColumnFilters.js';

const SECRET = 'universities-test-secret-0123456789abcdef';
const LPU = 6, CU_DISTANCE = 18, CU_ONLINE = 20, SHOBHIT_ONLINE = 27, SHOBHIT_DISTANCE = 42; // rows of the master list

let t, intern, senior, admin, list, filled;
before(async () => {
  t = await startTestApp();
  t.config.parserImportSecret = SECRET;
  intern = await t.createUser('Uni Intern', 'intern');
  senior = await t.createUser('Uni Senior', 'senior');
  admin = await t.createUser('Uni Admin', 'admin');
  list = await listUniversities();
  filled = await completeSpecializationFormData();
});
beforeEach(async () => { await t.query('DELETE FROM drafts'); });
after(async () => {
  assert.deepEqual(globalThis.__blockedRequests, [], 'a test tried to reach an outside service');
  await t.close();
});

const matchId = (name) => matchUniversity(name, list).match?.id ?? null;
const candidateIds = (name) => matchUniversity(name, list).candidates.map(u => u.id).sort((a, b) => a - b);

let seq = 0;
// A draft as the database would hold it, whatever the app allows today (an older one, say).
async function storedDraft(formData, { pageType = 'specialization', status = 'intern_editing' } = {}) {
  const id = `draft_77${++seq}`;
  await t.query('INSERT INTO drafts (id, page_type, form_data_json, status, created_by_user_id, last_edited_by_user_id, updated_at) VALUES ($1, $2, $3, $4, $5, $5, $6)',
    [id, pageType, JSON.stringify(formData), status, intern.id, '2026-01-01T00:00:00Z']);
  return id;
}
const row = async (id) => (await t.query('SELECT * FROM drafts WHERE id = $1', [id])).rows[0];
const formOf = async (id) => JSON.parse((await row(id)).form_data_json);
const save = (user, id, formData) => t.api(user, 'PUT', `/api/drafts/${id}`, { formData });

// ---------------------------------------------------------------- the list itself
test('the list starts with the content sheet\'s 67 universities and their programs', async () => {
  const seeded = list.filter(u => u.id !== TEST_UNIVERSITY.id);
  assert.deepEqual(seeded.map(u => u.id).sort((a, b) => a - b), Array.from({ length: 67 }, (_, i) => i + 1));
  assert.ok(seeded.every(u => u.status === 'active'));
  const { rows: [n] } = await t.query('SELECT count(*)::int AS programs, count(DISTINCT university_id)::int AS universities FROM programs');
  assert.deepEqual(n, { programs: 745, universities: 66 }, 'only Tamil Nadu Open University has no course page yet');
  const { rows } = await t.query('SELECT s.id FROM programs s WHERE s.specialization IS NOT NULL AND NOT EXISTS (SELECT 1 FROM programs p WHERE p.university_id = s.university_id AND p.program = s.program AND p.mode = s.mode AND p.specialization IS NULL)');
  assert.deepEqual(rows, [], 'every specialization belongs to a program of its university');
});

test('every university is found by its own names; only the names two really share are left to a person', () => {
  const shared = new Set();
  for (const u of list) {
    assert.equal(matchId(u.shortName), u.id, u.shortName);
    for (const name of [u.officialName, ...u.aliases]) {
      const ids = candidateIds(name);
      assert.ok(ids.includes(u.id), `${name} -> ${u.shortName}`);
      if (ids.length > 1) shared.add(universityNameKey(name));
    }
  }
  assert.deepEqual([...shared].sort(), ['chandigarh', 'chandigarh university', 'cu', 'dpu online', 'shobhit', 'shobhit university']);
});

test('a typed name is matched whatever its case, punctuation, initials or "Online"', () => {
  for (const name of ['LPU', 'lpu online', 'Lovely Professional University', 'LOVELY  PROFESSIONAL UNIVERSITY - ONLINE']) assert.equal(matchId(name), LPU, name);
  assert.equal(matchId('D Y Patil Pune'), matchId('Dr. D.Y. Patil Vidyapeeth, Pune'));
  assert.equal(matchId('K. J. Somaiya'), matchId('KJ Somaiya Online'));
  assert.notEqual(matchId('Sikkim Manipal'), matchId('Manipal'), 'three different Manipals');
  assert.notEqual(matchId('MAHE'), matchId('Manipal'));
  assert.notEqual(matchId('SP Jain'), matchId('Jain'));

  assert.deepEqual(candidateIds('Shobhit University'), [SHOBHIT_ONLINE, SHOBHIT_DISTANCE], 'online or distance? not ours to guess');
  assert.equal(matchId('Shobhit University'), null);
  assert.equal(matchId('Shobhit University Distance'), SHOBHIT_DISTANCE);
  assert.deepEqual(candidateIds('Chandigarh University'), [CU_DISTANCE, CU_ONLINE]);
  for (const name of ['', '   ', 'Online', '!!', null, undefined, 'Hogwarts Online']) assert.equal(matchId(name), null, String(name));

  const withoutLpu = list.map(u => (u.id === LPU ? { ...u, status: 'inactive' } : u));
  assert.equal(matchUniversity('LPU', withoutLpu).match, null, 'an inactive university is never matched');
});

test('the picker\'s search and the suggestions for a name that isn\'t matched', () => {
  assert.equal(searchUniversities('lpu', list)[0].id, LPU);
  assert.equal(searchUniversities('lovely', list)[0].id, LPU);
  assert.ok(searchUniversities('prof univ', list).some(u => u.id === LPU), 'the start of each word is enough');
  assert.equal(searchUniversities('', list).length, list.length);
  assert.deepEqual(searchUniversities('zzz', list), []);
  assert.deepEqual(suggestUniversities('Shobhit University', list).map(u => u.id).sort((a, b) => a - b), [SHOBHIT_ONLINE, SHOBHIT_DISTANCE]);
  assert.ok(suggestUniversities('Lovely University of Punjab', list).some(u => u.id === LPU));
  assert.deepEqual(suggestUniversities('Hogwarts University Online', list), []);
});

test('linking keeps the id and the name in step', () => {
  const lpu = { university_id: LPU, university_name: 'Lovely Professional University Online' };
  assert.deepEqual(linkUniversity({}, { university_id: LPU, university_name: 'whatever' }, list), lpu, 'a pick brings the list\'s name');
  assert.deepEqual(linkUniversity({}, { university_name: 'LPU' }, list), lpu, 'so does a clear name');
  assert.deepEqual(linkUniversity(lpu, { ...lpu, university_name: 'Hogwarts' }, list), { university_name: 'Hogwarts' }, 'an unknown one never keeps the old id');
  assert.deepEqual(linkUniversity(lpu, { ...lpu, university_name: '' }, list), { university_name: '' });
  assert.deepEqual(linkUniversity({ university_name: 'LPU' }, { university_name: 'LPU', duration: '2 Years' }, list), { university_name: 'LPU', duration: '2 Years', university_id: LPU }, 'an older draft keeps its wording');
  assert.deepEqual(linkUniversity({}, { university_id: 123456, university_name: 'Hogwarts' }, list), { university_name: 'Hogwarts' });

  const inactive = list.map(u => (u.id === LPU ? { ...u, status: 'inactive' } : u));
  assert.deepEqual(linkUniversity(lpu, { ...lpu, duration: '2 Years' }, inactive), { ...lpu, duration: '2 Years' }, 'pages of a university made inactive keep it');
  assert.equal(linkUniversity({}, lpu, inactive).university_id, undefined, 'but it can\'t be picked any more');

  assert.equal(needsUniversityLink(lpu, { ...lpu, duration: '2 Years' }), false);
  assert.equal(needsUniversityLink({}, { duration: '2 Years' }), false);
  assert.equal(needsUniversityLink({ university_name: 'X' }, { university_name: 'X', duration: '2 Years' }), true);
  assert.deepEqual(universityFieldsFor(' Hogwarts ', list), { university_id: null, university_name: 'Hogwarts' });
});

// ---------------------------------------------------------------- the API
test('everyone reads the list; only an Admin changes it', async () => {
  const fields = { officialName: 'New University', shortName: 'New University Online', aliases: [], mode: 'online' };
  assert.equal((await t.api(null, 'GET', '/api/universities')).status, 401);
  assert.equal((await t.api(intern, 'GET', '/api/universities')).body.universities.length, list.length);
  assert.ok((await t.api(intern, 'GET', `/api/universities/${LPU}/programs`)).body.programs.some(p => p.program === 'MBA' && p.specialization === null));
  for (const user of [intern, senior]) {
    assert.equal((await t.api(user, 'POST', '/api/universities', fields)).status, 403);
    assert.equal((await t.api(user, 'PATCH', `/api/universities/${LPU}`, { status: 'inactive' })).status, 403);
    assert.equal((await t.api(user, 'POST', `/api/universities/${LPU}/programs`, { program: 'MA', mode: 'online' })).status, 403);
    assert.equal((await t.api(user, 'PATCH', `/api/universities/${LPU}/programs/1`, { status: 'inactive' })).status, 403);
  }
});

test('an Admin adds, edits and retires a university, and adds its programs', async () => {
  const added = await t.api(admin, 'POST', '/api/universities', { officialName: ' New  University ', shortName: 'New University Online', aliases: ['NU', 'nu ', ''], mode: 'both' });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const { id } = added.body.university;
  assert.equal(id, 68, 'numbered on from the list');
  assert.deepEqual(added.body.university, { id, officialName: 'New University', shortName: 'New University Online', aliases: ['NU'], mode: 'both', modeNote: null, status: 'active' });

  const again = await t.api(admin, 'POST', '/api/universities', { officialName: 'X', shortName: 'new university - ONLINE', mode: 'online' });
  assert.equal(again.status, 409);
  assert.match(again.body.error, /already in the list/);
  assert.equal((await t.api(admin, 'PATCH', `/api/universities/${id}`, { shortName: 'VGU Online' })).status, 409);

  const edited = await t.api(admin, 'PATCH', `/api/universities/${id}`, { aliases: ['NU', 'NewU'], status: 'inactive' });
  assert.deepEqual([edited.body.university.aliases, edited.body.university.status, edited.body.university.mode], [['NU', 'NewU'], 'inactive', 'both']);

  const program = await t.api(admin, 'POST', `/api/universities/${id}/programs`, { program: 'MBA', specialization: '', mode: 'online' });
  assert.equal(program.status, 201, JSON.stringify(program.body));
  assert.equal(program.body.program.specialization, null, 'the program itself');
  assert.equal((await t.api(admin, 'POST', `/api/universities/${id}/programs`, { program: 'mba', mode: 'online' })).status, 409);
  assert.equal((await t.api(admin, 'POST', `/api/universities/${id}/programs`, { program: 'MBA', specialization: 'Finance', mode: 'online' })).status, 201);
  assert.equal((await t.api(admin, 'PATCH', `/api/universities/${LPU}/programs/${program.body.program.id}`, { status: 'inactive' })).status, 404, 'not that university\'s');
  assert.equal((await t.api(admin, 'PATCH', `/api/universities/${id}/programs/${program.body.program.id}`, { status: 'inactive' })).body.program.status, 'inactive');
});

test('bad entries are refused with a reason', async () => {
  const ok = { officialName: 'A', shortName: 'A Online', aliases: [], mode: 'online' };
  for (const [body, message] of [
    [{ ...ok, officialName: ' ' }, /Official name is required/],
    [{ ...ok, shortName: undefined }, /Name on pages is required/],
    [{ ...ok, shortName: '!!!' }, /letters or numbers/],
    [{ ...ok, mode: 'evening' }, /Mode must be one of/],
    [{ ...ok, aliases: 'A, B' }, /must be a list/],
    [{ ...ok, officialName: 'x'.repeat(201) }, /at most 200/]
  ]) {
    const r = await t.api(admin, 'POST', '/api/universities', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.body.error, message);
  }
  assert.equal((await t.api(admin, 'PATCH', `/api/universities/${LPU}`, {})).status, 400);
  assert.equal((await t.api(admin, 'PATCH', '/api/universities/424242', { status: 'inactive' })).status, 404);
  assert.equal((await t.api(admin, 'PATCH', '/api/universities/abc', { status: 'inactive' })).status, 404);
  assert.equal((await t.api(admin, 'POST', '/api/universities/424242/programs', { program: 'MBA', mode: 'online' })).status, 404);
});

// ---------------------------------------------------------------- saving a draft
test('a pick is saved with the list\'s name, a clear name is matched, any other stays text', async () => {
  const id = await storedDraft({});
  let r = await save(intern, id, { university_id: LPU, university_name: 'Lovely Professional University Online' });
  assert.equal(r.body.draft.form_data.university_id, LPU);

  r = await save(intern, id, { university_id: LPU, university_name: 'VGU' }); // a paste into the name
  assert.equal(r.body.draft.form_data.university_name, 'VGU Online');
  assert.equal(r.body.draft.form_data.university_id, 37);

  r = await save(intern, id, { university_id: null, university_name: 'Hogwarts Online' });
  assert.equal(r.body.draft.form_data.university_name, 'Hogwarts Online');
  assert.ok(!('university_id' in r.body.draft.form_data));

  r = await save(intern, id, { university_id: 999999 });
  assert.ok(!('university_id' in r.body.draft.form_data), 'an id that isn\'t in the list is never stored');
  assert.equal(r.body.skippedKeys, undefined);
});

test('an older draft is matched the next time it\'s changed; a save that changes nothing writes nothing', async () => {
  const id = await storedDraft({ university_name: 'LPU', duration: '1 Year' });
  t.resetStats();
  await save(intern, id, { university_name: 'LPU', duration: '1 Year' });
  assert.ok(!t.stats.log.some(q => /UPDATE drafts|FROM universities/.test(q)), 'nothing changed: no write, and the list isn\'t read');

  const r = await save(intern, id, { university_name: 'LPU', duration: '2 Years' });
  assert.deepEqual([r.body.draft.form_data.university_id, r.body.draft.form_data.university_name], [LPU, 'LPU']);

  // The browser hasn't heard of the id and saves the same thing again, then carries on typing.
  t.resetStats();
  await save(intern, id, { university_name: 'LPU', duration: '2 Years' });
  assert.ok(!t.stats.log.some(q => q.includes('UPDATE drafts')));
  await save(intern, id, { university_name: 'LPU', duration: '3 Years' });
  assert.ok(!t.stats.log.some(q => q.includes('FROM universities')), 'an already matched draft doesn\'t read the list');
  assert.equal((await formOf(id)).university_id, LPU);

  // An unknown id sent again and again (a stale tab) changes nothing.
  t.resetStats();
  const stale = await storedDraft({ university_name: 'Hogwarts' });
  await save(intern, stale, { university_id: 999999, university_name: 'Hogwarts' });
  assert.ok(!t.stats.log.some(q => q.includes('UPDATE drafts')));
});

test('the id is as protected as the name', async () => {
  const other = await t.createUser('Other Uni Intern', 'intern');
  const id = await storedDraft({ university_id: LPU, university_name: 'Lovely Professional University Online' });
  const r = await save(other, id, { university_id: CU_ONLINE });
  assert.deepEqual(r.body.skippedKeys, ['university_name']);
  assert.equal((await formOf(id)).university_id, LPU);

  await t.query("UPDATE drafts SET status = 'senior_review' WHERE id = $1", [id]);
  await save(intern, id, { university_id: CU_ONLINE });
  assert.equal((await formOf(id)).university_id, LPU, 'with the Senior now');
  assert.equal((await save(senior, id, { university_id: CU_ONLINE })).body.draft.form_data.university_name, 'Chandigarh University Online');
});

test('a page can\'t be generated, sent on or approved until its university is one from the list', async () => {
  const typed = { ...filled, university_id: undefined, university_name: 'Hogwarts Online' };
  const id = await storedDraft(typed);
  const reason = /Pick this page's university from the list first - "Hogwarts Online"/;
  const generate = await t.api(intern, 'POST', `/api/drafts/${id}/generate-all-fields`, { fields: [{ fieldKey: 'about_content' }], facts: {} });
  assert.equal(generate.status, 409);
  assert.match(generate.body.error, reason);
  const send = () => t.api(intern, 'PATCH', `/api/drafts/${id}/status`, { action: 'send-to-senior' });
  assert.match((await send()).body.error, reason);
  const forced = await t.api(admin, 'PATCH', `/api/drafts/${id}/status`, { action: 'admin-set-status', targetStatus: 'approved' });
  assert.equal(forced.status, 409, 'not even by an Admin\'s override');
  assert.match(forced.body.error, reason);

  await save(intern, id, { university_id: TEST_UNIVERSITY.id });
  assert.equal((await send()).status, 200);

  assert.match(validateState(typed, 'specialization').errors.join(' '), /"University Name" must be picked from the list - "Hogwarts Online"/);
  assert.match(validateFactsOnly({}, 'specialization').errors.join(' '), /"University Name" is required/);
  assert.ok(!validateState(filled, 'specialization').invalidFields.university_name);
});

test('the id is the app\'s own: it is never exported or published', () => {
  const out = transformToACF(filled, 'specialization');
  assert.ok(!('university_id' in out));
  assert.equal(out.university_name, TEST_UNIVERSITY.shortName);
});

// ---------------------------------------------------------------- the drafts list
test('duplicates are found by the university\'s id, not by how its name is spelled', async () => {
  const spec = (university_id, university_name, spec_name = 'Online MBA in Finance') => storedDraft({ university_id, university_name, spec_name });
  const a = await spec(LPU, 'Lovely Professional University Online');
  const b = await spec(LPU, 'LPU');
  const online = await spec(SHOBHIT_ONLINE, 'Shobhit University');
  const distance = await spec(SHOBHIT_DISTANCE, 'Shobhit University');
  const uni1 = await storedDraft({ university_id: LPU, university_name: 'LPU' }, { pageType: 'university' });
  const uni2 = await storedDraft({ university_id: LPU, university_name: 'Lovely Professional University' }, { pageType: 'university' });
  const old1 = await spec(undefined, 'Hogwarts Online');
  const old2 = await spec(undefined, 'hogwarts');
  const junk = await spec('not a number', 'Beauxbatons');

  const by = Object.fromEntries((await t.api(senior, 'GET', '/api/drafts')).body.drafts.map(d => [d.id, d]));
  const total = (id) => by[id].dup_total;
  assert.deepEqual([total(a), total(b)], [2, 2]);
  assert.deepEqual([total(online), total(distance)], [1, 1], 'the online and the distance page are two pages');
  assert.deepEqual([total(uni1), total(uni2)], [2, 2]);
  assert.deepEqual([total(old1), total(old2)], [2, 2], 'drafts not matched to the list yet still go by name');
  assert.deepEqual([by[a].university_id, by[old1].university_id, by[junk].university_id], [LPU, null, null]);
});

test('the list\'s university filter: one option per university, and one for names not matched yet', () => {
  const drafts = [
    { id: 1, page_type: 'course', university_id: LPU, university_name: 'LPU Online' },
    { id: 2, page_type: 'course', university_id: LPU, university_name: 'Lovely Professional University Online' },
    { id: 3, page_type: 'course', university_id: null, university_name: 'Hogwarts Online' },
    { id: 4, page_type: 'course', university_id: null, university_name: '' }
  ];
  const column = buildDraftColumns({ universityName: (id) => list.find(u => u.id === id)?.shortName }).find(c => c.id === 'university');
  assert.deepEqual(columnOptions(drafts, column).map(o => `${o.label} (${o.count})`),
    ['Hogwarts Online (1)', 'Lovely Professional University Online (2)', 'No university yet (1)', 'Not matched to the list (1)']);
  assert.deepEqual(drafts.filter(d => matchesColumn(d, column, '__unmatched')).map(d => d.id), [3]);
});

// ---------------------------------------------------------------- the Micro App
async function importPage(university_name) {
  const raw = JSON.stringify({ pageType: 'course', uploadId: `uni-${++seq}`, filename: 'Page.docx', payload: { program_name: 'Online MBA', university_name } });
  const ts = Math.floor(Date.now() / 1000);
  const res = await fetch(`${t.baseUrl}/api/import/parser-draft`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-parser-timestamp': String(ts), 'x-parser-signature': sign(SECRET, ts, Buffer.from(raw)) },
    body: raw
  });
  assert.equal(res.status, 201);
  const { draftId } = await res.json();
  const remark = (await t.query("SELECT message FROM notifications WHERE draft_id = $1 AND type = 'sent_to_interns'", [draftId])).rows[0].message;
  return { formData: await formOf(draftId), remark };
}

test('a Micro App page is matched when its university is clear; otherwise it still arrives, with a remark', async () => {
  const known = await importPage('LPU Online');
  assert.deepEqual([known.formData.university_id, known.formData.university_name], [LPU, 'Lovely Professional University Online']);
  assert.doesNotMatch(known.remark, /isn't matched/);

  const unknown = await importPage('Shobhit University');
  assert.deepEqual([unknown.formData.university_id, unknown.formData.university_name], [undefined, 'Shobhit University']);
  assert.match(unknown.remark, /"Shobhit University" isn't matched to a university in the list/);
});

// ---------------------------------------------------------------- the one-time script
test('the script matches the clear old drafts, lists the rest, and changes nothing else', async () => {
  const clear = await storedDraft({ spec_name: 'Online MBA', university_name: 'LPU Online' }, { status: 'approved' });
  const unclear = await storedDraft({ spec_name: 'Online MBA', university_name: 'Shobhit University' });
  const unknown = await storedDraft({ program_name: 'Online BBA', university_name: 'Hogwarts' }, { pageType: 'course' });
  const done = await storedDraft({ university_id: CU_ONLINE, university_name: 'CU' });
  const empty = await storedDraft({});
  const blog = await storedDraft({ seo_title: 'A post', university_name: 'LPU' }, { pageType: 'blog' });
  const ids = [clear, unclear, unknown, done, empty, blog];
  const before = Object.fromEntries(await Promise.all(ids.map(async id => [id, await row(id)])));

  const dry = await linkDraftUniversities();
  assert.deepEqual(dry.linked.map(d => [d.id, d.university]), [[clear, 'Lovely Professional University Online']]);
  assert.deepEqual(dry.unmatched.map(d => d.id).sort(), [unclear, unknown].sort());
  assert.deepEqual(dry.unmatched.find(d => d.id === unclear).suggestions.sort(), ['Shobhit University Distance', 'Shobhit University Online']);
  assert.deepEqual([dry.alreadyLinked, dry.noUniversity], [1, 1]);
  for (const id of ids) assert.deepEqual(await row(id), before[id], 'a dry run changes nothing');

  await linkDraftUniversities({ apply: true });
  const after = await row(clear);
  assert.deepEqual(JSON.parse(after.form_data_json), { spec_name: 'Online MBA', university_name: 'LPU Online', university_id: LPU });
  assert.deepEqual({ ...after, form_data_json: null }, { ...before[clear], form_data_json: null }, 'same status, last edited and editor');
  for (const id of ids.slice(1)) assert.deepEqual(await row(id), before[id]);

  const again = await linkDraftUniversities({ apply: true });
  assert.deepEqual([again.linked.length, again.alreadyLinked, again.unmatched.length], [0, 2, 2]);
});
