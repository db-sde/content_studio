// The knowledge base's facts (blog automation, phase 3): Claude lists what each page states, and the app checks
// it against the page and against other pages. Claude is a stand-in here, so nothing is paid for.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers/testApp.js';
import { config } from '../server/config.js';
import { __setClientForTests as setAnthropicClient } from '../server/ai/providers/anthropicProvider.js';
import { listUniversities, listAllPrograms } from '../server/repositories/universitiesRepo.js';
import { savePageSections } from '../server/repositories/kbRepo.js';
import { countFacts, listFacts, setFactChecked } from '../server/repositories/kbFactsRepo.js';
import { cutIntoSections } from '../server/kb/sections.js';
import { figuresWithUnits, haveFigures, normalizeValue, namesSubject, isStated } from '../server/kb/factValues.js';
import { updateFacts, recheckSources } from '../server/kb/facts.js';
import { kbBudgetStatus } from '../server/kb/budget.js';

const USAGE = { input_tokens: 6000, output_tokens: 1000 };

// Answers each page with claude.answers[title]: { facts, ... }, or a whole result ({ type: 'errored', ... }).
// `asked`: how many pages it was last asked to take, also when it refused.
const claude = { asked: 0, sent: [], batches: new Map(), answers: {}, busy: false, error: null, archived: false };
const titleOf = (request) => /^Title: (.*)$/m.exec(request.params.messages[0].content)[1];
function resultFor(request) {
  const { type, stop_reason: stopReason = 'end_turn', text, ...answer } = claude.answers[titleOf(request)] || {};
  if (type) return { type, ...answer };
  const json = JSON.stringify({ facts: [], summary: 'A page.', primary_keyword: 'online mba', secondary_keywords: [], ...answer });
  return { type: 'succeeded', message: { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: text ?? json }], stop_reason: stopReason, usage: USAGE } };
}
const batches = {
  async create({ requests }, options) {
    claude.asked = requests.length;
    if (claude.error) throw claude.error;
    assert.ok(options.timeout > 0);
    claude.sent.push(requests);
    const id = `batch-${claude.sent.length}`;
    claude.batches.set(id, requests);
    return { id, processing_status: 'in_progress' };
  },
  async retrieve(id) {
    if (!claude.batches.has(id)) throw Object.assign(new Error('Not found'), { status: 404 });
    return { id, processing_status: claude.busy ? 'in_progress' : 'ended', results_url: claude.busy || claude.archived ? null : `https://claude.test/${id}` };
  },
  async results(id) {
    // In another order than they were asked in, as Claude may.
    const lines = [...claude.batches.get(id)].reverse().map(request => ({ custom_id: request.custom_id, result: resultFor(request) }));
    return (async function* stream() { yield* lines; })();
  }
};

let t, admin, lists;
before(async () => {
  t = await startTestApp();
  admin = await t.createUser('Facts Admin', 'admin');
  lists = { universities: await listUniversities(), programs: await listAllPrograms() };
  setAnthropicClient({ messages: { batches } });
});
after(async () => { setAnthropicClient(null); await t.close(); });

const kbDailyBudgetUsd = config.limits.kbDailyBudgetUsd;
beforeEach(async () => {
  await t.query('DELETE FROM kb_pages');
  await t.query('DELETE FROM kb_usage');
  await t.query('UPDATE kb_state SET facts_batch_id = NULL, facts_one_page_first = false');
  Object.assign(claude, { sent: [], answers: {}, busy: false, error: null, archived: false });
  claude.batches.clear();
  config.limits.kbDailyBudgetUsd = kbDailyBudgetUsd;
});

const universityCalled = (name) => lists.universities.find(u => u.shortName === name);
const programOf = (university, program, specialization = null) => lists.programs.find(p => (
  p.universityId === universityCalled(university).id && p.mode === 'online' && p.program === program && (p.specialization || null) === specialization
));

const EMBEDDING = Array.from({ length: 1536 }, (_, i) => (i ? 0 : 1));
const setText = (id, text) => savePageSections(id, { contentHash: `hash of ${text}`, sections: cutIntoSections(text).map(s => ({ ...s, embedding: EMBEDDING })) });

async function addPage(title, text, { university = 'NMIMS Online', program = 'MBA', specialization, type = specialization ? 'specialization' : 'course', problem = null } = {}) {
  const { rows } = await t.query(`
    INSERT INTO kb_pages (source, drive_file_id, page_type, title, university_id, program_id, label_problem) VALUES ('drive', $1, $2, $1, $3, $4, $5) RETURNING id
  `, [title, type, university && universityCalled(university).id, program && programOf(university, program, specialization).id, problem]);
  await setText(rows[0].id, text);
  return rows[0].id;
}
// `program`: 0 for the whole university. On a page about one program, any other number is that one.
const fact = (type, value, quote, { program = 1, unit = 'none', year = null } = {}) => ({ type, program, quote, value, unit, year });
const FEE_TEXT = 'The total program fee is Rs 1,79,000.';
const FEE = fact('fee', 'Rs 1,79,000', FEE_TEXT, { unit: 'total' });
const pageRow = async (id) => (await t.query('SELECT * FROM kb_pages WHERE id = $1', [id])).rows[0];
const factsOf = async (id) => (await t.query('SELECT * FROM kb_facts WHERE source_page_id = $1 ORDER BY id', [id])).rows;
// Hands the due pages over, and saves the answers.
const readAll = async () => { await updateFacts(); return updateFacts(); };
const QUIET = { read: 0, failed: 0, sent: 0, waiting: false, stopped: null };

// ---------------------------------------------------------------- values
test('the same value written another way comes to the same thing', () => {
  const same = {
    fee: [['179000', 'Rs 1,79,000', '₹1.79 lakh', 'INR 179000/-', 'Rs. 1,79,000 (including 18% GST)', '1.79 Lakhs'], ['150000-179000', 'Rs 1,50,000 - 1,79,000', '1.5 to 1.79 lakh'], ['44750', '₹44,750 per semester'], ['usd 2000', '$2,000'], ['', 'Contact the university']],
    duration: [['24', '2 years', 'Two years', '24 months', '2-year', '2 years (4 semesters)'], ['24-48', '2 to 4 years', '2–4 years'], ['18', '1.5 years'], ['', 'Flexible']],
    naac: [['A++', 'A++', 'NAAC A++ grade', 'A++ (CGPA 3.61)'], ['A+', 'A+'], ['A', 'Grade A'], ['', 'NAAC accredited']],
    nirf: [['58', '#58', '58th', 'Rank 58 in 2024'], ['101-150', '101-150 band']],
    ugc_deb: [['yes', 'Approved', 'UGC-DEB entitled'], ['no', 'Not approved']],
    exam_mode: [['online', 'Online', 'Online proctored exams'], ['offline', 'At an exam centre'], ['online+offline', 'Online and offline']],
    eligibility: [['graduation with 50%', 'Graduation with 50%', 'graduation, with 50%']]
  };
  for (const [type, groups] of Object.entries(same)) {
    for (const [expected, ...values] of groups) for (const value of values) assert.equal(normalizeValue(type, value), expected, `${type}: ${value}`);
  }
});

test('the figures of a text, and what they come to with their unit', () => {
  const means = (text) => figuresWithUnits(text).map(f => f.means);
  assert.deepEqual(figuresWithUnits('1.96 lakh for two years, NAAC A++'), [{ number: '1.96', means: '196000' }, { number: '2', means: '24 months' }, { number: 'A++', means: 'A++' }]);
  assert.deepEqual(means('Rs.1,96,000 or INR1,79,000, ₹55K a semester'), ['196000', '179000', '55000']);
  assert.deepEqual(means('4 semesters, 18% GST, one of three plans'), ['24 months', '18'], 'in words only with a unit');

  const facts = [{ value: 'INR 1,96,000', year: '2026' }, { value: '24 months', year: null }];
  for (const text of ['Rs 1.96 lakh', '2 years', 'two years', 'INR 1,96,000 in 2026', 'no figure']) assert.ok(haveFigures(facts, text), text);
  for (const text of ['INR 1,69,000', '2 lakh', '3 years', 'INR 1,96,000 or 45% less', '1.9 lakh', 'A+']) assert.ok(!haveFigures(facts, text), text);
});

test('a fact has a source only if its sentence is in the page, with its figures', () => {
  const page = '# NMIMS\n\nThe total fee is **Rs 1,79,000** – payable in [4 parts](https://example.test).\n\n| Program | Fee |\n| :---- | :---- |\n| MBA | Rs 1,79,000 |\n\nIt has a NAAC A++ grade.';
  const yes = [
    ['Rs 1,79,000', 'The total fee is Rs 1,79,000 - payable in 4 parts.'], ['Rs 1,79,000', '| MBA | Rs 1,79,000 |'],
    ['Rs 1,79,000', '| Program | Fee |\n| MBA | Rs 1,79,000 |'], ['A++', 'It has a NAAC A++ grade.'], ['Approved', 'It has a NAAC A++ grade']
  ];
  const no = [
    ['Rs 1,97,000', 'The total fee is Rs 1,79,000 - payable in 4 parts.'], ['Rs 1,79,000', 'The full fee is Rs 1,79,000.'],
    ['A+', 'It has a NAAC A++ grade.'], ['Rs 1,79,000', ''], ['Rs 1,79,000', null]
  ];
  for (const [value, quote] of yes) assert.equal(isStated({ value, quote }, page), true, `${value} from ${quote}`);
  for (const [value, quote] of no) assert.equal(isStated({ value, quote }, page), false, `${value} from ${quote}`);
});

test('an approval or exam mode comes from a sentence that is about it', () => {
  const yes = [
    ['exam_mode', 'The exams are conducted through an online proctored platform.'], ['exam_mode', 'Delivered online, with online assessment.'],
    ['ugc_deb', 'Ugc_status - Entitled'], ['ugc_deb', 'Recognized by the University Grants Commission.'], ['aicte', 'Accredited by the All India Council for Technical Education (AICTE).'],
    ['fee', 'It costs Rs 1,79,000.']
  ];
  const no = [
    ['exam_mode', 'Mode: Online'], ['exam_mode', 'The course follows a blended learning mode.'], ['exam_mode', null],
    ['ugc_deb', 'The degree is recognized by employers and government bodies.'], ['aicte', 'Entitled by the UGC.']
  ];
  for (const [type, quote] of yes) assert.equal(namesSubject(type, quote), true, `${type} from ${quote}`);
  for (const [type, quote] of no) assert.equal(namesSubject(type, quote), false, `${type} from ${quote}`);
});

// ---------------------------------------------------------------- asking Claude
test('pages are handed over in one batch, each with what it can be about', async () => {
  await addPage('NMIMS MBA', FEE_TEXT);
  await addPage('NMIMS', 'About NMIMS.', { type: 'university', program: null });
  await addPage('A blog', 'About MBAs.', { type: 'blog', university: null, program: null });
  await addPage('Unclear', FEE_TEXT, { program: null, problem: 'Which program?' });
  assert.deepEqual(await updateFacts(), { ...QUIET, sent: 4 });

  const [requests] = claude.sent;
  const { params, custom_id: id } = requests[0];
  assert.match(id, /^\d+-[0-9a-f]{32}$/);
  assert.deepEqual([params.model, params.output_config.effort, params.output_config.format.type], ['claude-haiku-5-5', 'medium', 'json_schema']);
  assert.ok(params.max_tokens > 0 && !('temperature' in params));
  const about = Object.fromEntries(requests.map(r => [titleOf(r), r.params.messages[0].content]));
  assert.match(about['NMIMS MBA'], /^University: NMIMS Online \(.+\)\nPrograms:\n\d+\. Online MBA\n\n<page>\n[\s\S]*The total program fee is Rs 1,79,000\.\n<\/page>$/m);
  const [mba, executive, bba] = ['MBA', 'Executive MBA', 'BBA'].map(name => programOf('NMIMS Online', name).id);
  assert.ok(about.NMIMS.includes(`Programs:\n${mba}. Online MBA\n${executive}. Online Executive MBA\n${bba}. Online BBA\n\n`), about.NMIMS);
  for (const title of ['A blog', 'Unclear']) assert.match(about[title], /^University: none\n\n<page>/m);
});

test('what Claude lists is saved with its source, summary and keywords', async () => {
  const id = await addPage('NMIMS MBA', `${FEE_TEXT}\n\nIt takes 2 years, or up to 4 years. NMIMS has a NAAC A++ grade.`);
  claude.answers['NMIMS MBA'] = {
    summary: ' All about it. ', primary_keyword: 'NMIMS online MBA', secondary_keywords: ['nmims mba fees', 'NMIMS Online MBA', 'NMIMS MBA fees'],
    facts: [
      { ...FEE, type: 'Fee', unit: 'Total' }, // capitals may differ
      FEE,
      fact('duration', '4 years', 'It takes 2 years, or up to 4 years.', { unit: 'maximum', year: 2024 }),
      fact('naac', 'A++', 'NMIMS has a NAAC A++ grade.', { program: 0, year: 2023 }),
      fact('nirf', '58', 'NMIMS is ranked 58 by NIRF.', { program: 0, unit: 'management' }),
      fact('fee', 'Contact us', 'Contact us.'),
      fact('exam_mode', 'Online', 'It takes 2 years, or up to 4 years.'),
      fact('eligibility', 'A degree', 'It takes 2 years', { program: 0 })
    ]
  };
  assert.deepEqual(await readAll(), { ...QUIET, read: 1 });

  const mba = programOf('NMIMS Online', 'MBA').id;
  assert.deepEqual((await factsOf(id)).map(f => [f.fact_type, f.value, f.normalized_value, f.unit_or_period, f.year, f.program_id, f.quote_found, f.checked_at]), [
    ['fee', 'Rs 1,79,000', '179000', 'total', null, mba, true, null],
    ['duration', '4 years', '48', 'maximum', null, mba, true, null],
    ['naac', 'A++', 'A++', '', 2023, null, true, null],
    ['nirf', '58', '58', 'management', null, null, false, null],
    ['eligibility', 'A degree', 'a degree', '', null, mba, true, null]
  ]);
  const page = await pageRow(id);
  assert.deepEqual([page.summary, page.primary_keyword, page.facts_error], ['All about it.', 'nmims online mba', null]);
  const { rows: keywords } = await t.query('SELECT keyword, role FROM kb_keywords WHERE page_id = $1 ORDER BY id', [id]);
  assert.deepEqual(keywords, [{ keyword: 'nmims online mba', role: 'primary' }, { keyword: 'nmims mba fees', role: 'secondary' }]);

  // A batch costs half: 6,000 tokens in at $0.10 and 1,000 out at $0.50 a million, halved.
  assert.ok(Math.abs((await kbBudgetStatus()).spentUsd - 0.00055) < 1e-9);
});

test('a university\'s page gives facts per program; a blog or an unclear page gives none', async () => {
  const university = await addPage('NMIMS', 'The MBA costs Rs 1,79,000. The BBA costs Rs 1,79,000.', { type: 'university', program: null });
  const others = [
    await addPage('A blog', FEE_TEXT, { type: 'blog' }),
    await addPage('Unclear', FEE_TEXT, { program: null, problem: 'Which program?' })
  ];
  const [mba, bba, elsewhere] = [programOf('NMIMS Online', 'MBA').id, programOf('NMIMS Online', 'BBA').id, programOf('Amity University Online', 'MBA').id];
  claude.answers.NMIMS = { facts: [
    fact('fee', 'Rs 1,79,000', 'The MBA costs Rs 1,79,000.', { program: mba, unit: 'total' }),
    fact('fee', 'Rs 1,79,000', 'The BBA costs Rs 1,79,000.', { program: bba, unit: 'total' }),
    fact('fee', 'Rs 1,79,000', 'The BBA costs Rs 1,79,000.', { program: elsewhere, unit: 'total' })
  ] };
  claude.answers['A blog'] = claude.answers.Unclear = { facts: [FEE], summary: 'Still summed up.' };
  assert.equal((await readAll()).read, 3);
  assert.deepEqual((await factsOf(university)).map(f => f.program_id), [mba, bba]);
  for (const id of others) assert.deepEqual([(await factsOf(id)).length, (await pageRow(id)).summary], [0, 'Still summed up.']);
});

test('a university\'s page is read again when an Admin changes its list of programs', async () => {
  const mba = programOf('NMIMS Online', 'MBA').id;
  const bba = programOf('NMIMS Online', 'BBA').id;
  const setStatus = (status) => t.query('UPDATE programs SET status = $2 WHERE id = $1', [mba, status]);
  const university = await addPage('NMIMS', 'The BBA costs Rs 1,20,000.', { type: 'university', program: null });
  await addPage('NMIMS BBA', FEE_TEXT, { program: 'BBA' });
  claude.answers.NMIMS = { facts: [fact('fee', 'Rs 1,20,000', 'The BBA costs Rs 1,20,000.', { program: bba, unit: 'total' })] };
  try {
    await updateFacts();
    await setStatus('inactive'); // while Claude is reading
    assert.deepEqual(await updateFacts(), { ...QUIET, read: 1, sent: 1 }, 'only the BBA page\'s answer still counts');
    assert.ok(!claude.sent[1][0].params.messages[0].content.includes('. Online MBA\n'));
    assert.equal((await updateFacts()).read, 1);
    assert.deepEqual((await factsOf(university)).map(f => [f.program_id, f.normalized_value]), [[bba, '120000']]);
    assert.deepEqual(await updateFacts(), QUIET);
  } finally {
    await setStatus('active');
  }
  assert.equal((await updateFacts()).sent, 1);
});

test('answers are waited for, and a page is read again only when something about it changed', async () => {
  const id = await addPage('NMIMS MBA', FEE_TEXT);
  claude.answers['NMIMS MBA'] = { facts: [FEE] };
  claude.busy = true;
  await updateFacts();
  assert.deepEqual(await updateFacts(), { ...QUIET, waiting: true });
  claude.busy = false;
  assert.deepEqual(await updateFacts(), { ...QUIET, read: 1 });
  assert.deepEqual(await updateFacts(), QUIET);
  assert.equal(claude.sent.length, 1);

  // Its text changed while Claude was reading: that answer is about the old text, so it's asked again.
  await setText(id, 'The total program fee is Rs 1,99,000.');
  assert.equal((await updateFacts()).sent, 1);
  await setText(id, 'The total program fee is Rs 2,09,000.');
  assert.deepEqual(await updateFacts(), { ...QUIET, sent: 1 });
  claude.answers['NMIMS MBA'] = { facts: [fact('fee', 'Rs 2,09,000', 'The total program fee is Rs 2,09,000.', { unit: 'total' })] };
  assert.equal((await updateFacts()).read, 1);
  assert.deepEqual((await factsOf(id)).map(f => f.normalized_value), ['209000']);

  // Its label was put right: what was found belongs to the other program.
  await t.query('UPDATE kb_pages SET program_id = $2 WHERE id = $1', [id, programOf('NMIMS Online', 'BBA').id]);
  assert.equal((await readAll()).read, 1);
  assert.deepEqual((await factsOf(id)).map(f => f.program_id), [programOf('NMIMS Online', 'BBA').id]);
});

test('a person\'s check stays while the page states the fact, and goes when the value changes', async () => {
  const eligibility = 'Graduates with 50% marks can apply.';
  const id = await addPage('NMIMS MBA', `${FEE_TEXT} ${eligibility} Exams are online.`);
  claude.answers['NMIMS MBA'] = { facts: [FEE, fact('eligibility', 'Graduates with 50%', eligibility), fact('exam_mode', 'Online', 'Exams are online.')] };
  await readAll();
  for (const f of await factsOf(id)) assert.equal(await setFactChecked(f.id, admin.id), true);
  const checked = async () => (await factsOf(id)).map(f => [f.value, !!f.checked_at]);

  // Another part changed. This time Claude misses the exams and words the eligibility differently.
  await setText(id, `${FEE_TEXT} ${eligibility} Exams are online. New: EMI is available.`);
  claude.answers['NMIMS MBA'] = { facts: [{ ...FEE, quote: 'The fee is Rs 1,79,000.' }, fact('eligibility', 'Graduation, 50% marks', eligibility)] };
  await readAll();
  assert.deepEqual(await checked(), [['Rs 1,79,000', true], ['Graduates with 50%', true], ['Online', true]]);
  assert.ok((await factsOf(id)).every(f => f.quote_found));

  // The fee changed.
  await setText(id, `The total program fee is Rs 1,99,000. ${eligibility}`);
  claude.answers['NMIMS MBA'] = { facts: [fact('fee', 'Rs 1,99,000', 'The total program fee is Rs 1,99,000.', { unit: 'total' })] };
  await readAll();
  assert.deepEqual(await checked(), [['Graduates with 50%', true], ['Rs 1,99,000', false]]);
});

test('an edit shows at once which facts the page no longer states', async () => {
  const id = await addPage('NMIMS MBA', FEE_TEXT);
  claude.answers['NMIMS MBA'] = { facts: [FEE] };
  await readAll();
  await recheckSources(id, 'The total program fee is Rs 1,99,000.');
  assert.equal((await countFacts()).noSource, 1);
  assert.equal(await setFactChecked((await factsOf(id))[0].id, admin.id), false, 'nothing to check it against');
  await recheckSources(id, FEE_TEXT); // the edit was undone
  assert.equal((await countFacts()).noSource, 0);
});

// ---------------------------------------------------------------- when it goes wrong
test('a page Claude can\'t read says why, is tried three times and doesn\'t stop the others', async () => {
  const wrong = {
    Refused: [{ stop_reason: 'refusal' }, 'Claude declined to read this page.'],
    Long: [{ stop_reason: 'max_tokens' }, 'Claude\'s answer was too long and got cut off.'],
    Garbled: [{ text: '{"facts": [' }, 'Claude\'s answer wasn\'t in the form it was asked for.'],
    Incomplete: [{ text: '{}' }, 'Something went wrong in Content Studio - see the server log.'],
    Invalid: [{ type: 'errored', error: { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long' } } }, 'Claude couldn\'t read this page: prompt is too long']
  };
  const good = await addPage('Good', FEE_TEXT);
  const ids = {};
  for (const [title, [answer]] of Object.entries(wrong)) {
    ids[title] = await addPage(title, FEE_TEXT);
    claude.answers[title] = answer;
  }
  await updateFacts();
  assert.deepEqual(await updateFacts(), { ...QUIET, read: 1, failed: 5, sent: 5 });
  assert.ok((await pageRow(good)).facts_key);
  for (const [title, [, message]] of Object.entries(wrong)) assert.equal((await pageRow(ids[title])).facts_error, message);
  assert.equal((await updateFacts()).sent, 5);
  assert.deepEqual(await updateFacts(), { ...QUIET, failed: 5 });

  // A change to the page is a new chance.
  claude.answers.Refused = {};
  await setText(ids.Refused, 'Another text.');
  assert.equal((await readAll()).read, 1);
  assert.deepEqual([(await pageRow(ids.Refused)).facts_error, (await pageRow(ids.Refused)).facts_attempts], [null, 0]);
});

test('an answer that never came is asked for again, but not for ever', async () => {
  const id = await addPage('NMIMS MBA', FEE_TEXT);
  claude.answers['NMIMS MBA'] = { type: 'expired' };
  await updateFacts();
  for (const sent of [1, 1, 0]) assert.deepEqual(await updateFacts(), { ...QUIET, failed: 1, sent });
  assert.equal((await pageRow(id)).facts_error, 'Claude couldn\'t read this page: no answer came (expired)');
  assert.deepEqual(await updateFacts(), QUIET);
});

test('a batch that\'s gone, or too old for its answers to be kept, is handed over again', async () => {
  const id = await addPage('NMIMS MBA', FEE_TEXT);
  await updateFacts();
  claude.batches.clear();
  assert.deepEqual(await updateFacts(), { ...QUIET, sent: 1 });
  claude.archived = true;
  assert.deepEqual(await updateFacts(), { ...QUIET, sent: 1 });
  claude.archived = false;
  assert.deepEqual(await updateFacts(), { ...QUIET, read: 1 });
  assert.equal((await pageRow(id)).facts_attempts, 0);
});

test('at the daily limit no page\'s text is fetched, and while Claude can\'t be asked only one page\'s is', async () => {
  const long = `${FEE_TEXT} ${'More about the program. '.repeat(400)}`; // about 10 KB
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push(await addPage(`Page ${i}`, long));

  config.limits.kbDailyBudgetUsd = 5;
  await t.query("INSERT INTO kb_usage (step, model, batch, input_tokens) VALUES ('facts', 'claude-haiku-5-5', true, 100000000)"); // $5
  t.resetStats();
  assert.match((await updateFacts()).stopped, /spending limit/);
  assert.ok(t.stats.bytes < 5000, `${t.stats.bytes} bytes`);
  await t.query('DELETE FROM kb_usage');

  // Claude takes the batch, but the account has run out of credit. No page is blamed for that.
  for (const i of ids.keys()) claude.answers[`Page ${i}`] = { type: 'errored', error: { type: 'error', error: { type: 'billing_error', message: 'No credit left' } } };
  assert.equal((await updateFacts()).sent, 6);
  assert.deepEqual(await updateFacts(), { ...QUIET, stopped: 'Claude couldn\'t be asked for the facts: No credit left' });
  assert.equal((await pageRow(ids[0])).facts_attempts, 0);

  // Then it takes no batch at all: from here on, one page is tried.
  claude.error = Object.assign(new Error('No credit left'), { status: 402 });
  for (let run = 0; run < 2; run++) {
    assert.match((await updateFacts()).stopped, /No credit left/);
    assert.equal(claude.asked, 1);
  }

  claude.error = null;
  claude.answers = {};
  assert.equal((await updateFacts()).sent, 1);
  assert.deepEqual(await updateFacts(), { ...QUIET, read: 1, sent: 5 });
});

test('Claude not being reachable, or the daily limit, stops it; the pages are still due', async () => {
  await addPage('NMIMS MBA', FEE_TEXT);
  claude.error = Object.assign(new Error('invalid x-api-key'), { status: 401 });
  assert.match((await updateFacts()).stopped, /didn't accept the key in ANTHROPIC_API_KEY/);
  claude.error = Object.assign(new Error('Connection error.'), { status: undefined });
  assert.match((await updateFacts()).stopped, /couldn't be asked for the facts: Connection error/);
  claude.error = null;
  setAnthropicClient(null);
  assert.match((await updateFacts()).stopped, /ANTHROPIC_API_KEY is not set/);
  setAnthropicClient({ messages: { batches } });

  await t.query("INSERT INTO kb_usage (step, model, batch, input_tokens) VALUES ('facts', 'claude-haiku-5-5', true, 100000000)"); // $5
  config.limits.kbDailyBudgetUsd = 5;
  assert.match((await updateFacts()).stopped, /spending limit for today \(\$5\.00\)/);
  assert.equal(claude.sent.length, 0);
  config.limits.kbDailyBudgetUsd = 6;
  assert.equal((await updateFacts()).sent, 1);
});

// ---------------------------------------------------------------- comparing pages
test('pages that disagree are in conflict, until they agree or a person accepts the difference', async () => {
  const say = async (title, facts, options) => {
    const id = await addPage(title, facts.map(f => f.quote).join(' '), options);
    claude.answers[title] = { facts };
    return id;
  };
  const fee = (value, unit = 'total') => fact('fee', value, `The ${unit} fee is ${value}.`, { unit });
  const naac = (value, year = null) => fact('naac', value, `The NAAC grade is ${value}.`, { program: 0, year });
  const nirf = (value, year = null) => fact('nirf', value, `NIRF rank: ${value}.`, { program: 0, unit: 'management', year });

  const course = await say('NMIMS MBA', [fee('Rs 1,79,000'), fee('Rs 44,750', 'per semester'), naac('A++', 2023), nirf('58', 2024), nirf('61', 2023)]);
  const finance = await say('NMIMS MBA Finance', [fee('Rs 1,99,000'), fee('Rs 44,750', 'per semester'), nirf('58')], { specialization: 'Financial Management' });
  await say('NMIMS BBA', [fee('Rs 1,20,000'), naac('A+', 2019)], { program: 'BBA' }); // another course's fee is no conflict; the grade is
  await say('Amity MBA', [fee('Rs 2,00,000'), naac('B')], { university: 'Amity University Online' });
  await readAll();

  const inConflict = async () => (await listFacts({ toLookAt: true })).map(f => [f.pageTitle, f.type, f.value, f.status]);
  assert.deepEqual(await inConflict(), [
    ['NMIMS MBA', 'naac', 'A++', 'conflict'], ['NMIMS BBA', 'naac', 'A+', 'conflict'],
    ['NMIMS MBA', 'fee', 'Rs 1,79,000', 'conflict'], ['NMIMS MBA Finance', 'fee', 'Rs 1,99,000', 'conflict']
  ]);
  assert.deepEqual(await countFacts(), { total: 12, checked: 0, noSource: 0, conflicts: 2 });

  // Checked on one page only, the other one is still wrong. On both, the difference is right.
  const feeOf = async (id) => (await factsOf(id)).find(f => f.fact_type === 'fee' && f.unit_or_period === 'total').id;
  await setFactChecked(await feeOf(course), admin.id);
  assert.equal((await countFacts()).conflicts, 2);
  await setFactChecked(await feeOf(finance), admin.id);
  assert.deepEqual(await countFacts(), { total: 12, checked: 2, noSource: 0, conflicts: 1 });
  const checked = (await listFacts()).find(f => f.checkedAt);
  assert.deepEqual([checked.checkedBy, checked.status], ['Facts Admin', 'matches']);
  await setFactChecked(checked.id, null);
  assert.equal((await countFacts()).conflicts, 2);

  // A page that has the other's value too (a fee per specialization) agrees with it.
  await setText(finance, 'The total fee is Rs 1,99,000. The total fee is Rs 1,79,000.');
  claude.answers['NMIMS MBA Finance'] = { facts: [fee('Rs 1,99,000'), fee('Rs 1,79,000')] };
  await readAll();
  assert.equal((await countFacts()).conflicts, 1);
  await t.query("UPDATE kb_pages SET status = 'removed' WHERE id = $1", [course]);
  assert.equal((await countFacts()).conflicts, 0);
});

test('specializations may cost different amounts, but not something else than their course\'s page says', async () => {
  const say = async (title, value, years, options) => {
    await addPage(title, `The total fee is ${value}. It takes ${years}.`, options);
    claude.answers[title] = { facts: [
      fact('fee', value, `The total fee is ${value}.`, { unit: 'total' }), fact('duration', years, `It takes ${years}.`)
    ] };
  };
  const inConflict = async () => (await listFacts({ toLookAt: true })).map(f => [f.pageTitle, f.type]);
  await say('NMIMS MBA Finance', 'Rs 1,99,000', '2 years', { specialization: 'Financial Management' });
  await say('NMIMS MBA Marketing', 'Rs 2,40,000', '2 years', { specialization: 'Marketing Management' });
  await readAll();
  assert.deepEqual(await inConflict(), []);

  // Two pages about the same specialization do have to agree, and how long it takes is the same for all of them.
  await say('NMIMS MBA Finance (new)', 'Rs 2,10,000', '3 years', { specialization: 'Financial Management' });
  await readAll();
  assert.deepEqual((await inConflict()).filter(([, type]) => type === 'fee'), [['NMIMS MBA Finance', 'fee'], ['NMIMS MBA Finance (new)', 'fee']]);
  assert.equal((await inConflict()).filter(([, type]) => type === 'duration').length, 3);

  await t.query("UPDATE kb_pages SET status = 'removed' WHERE title = 'NMIMS MBA Finance (new)'");
  await say('NMIMS MBA', 'Rs 1,99,000', '2 years');
  await readAll();
  assert.deepEqual(await inConflict(), [['NMIMS MBA Marketing', 'fee'], ['NMIMS MBA', 'fee']]);
});
