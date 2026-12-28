// "&amp;" in names and lists: the Micro App sends plain text already encoded for HTML. Decoded when a
// page is imported, opened, listed and published - never into something that could be a tag.
import './helpers/env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, completeSpecializationFormData } from './helpers/testApp.js';
import { decodeText, fixHtmlEntities, repairEntities } from '../src/config/textEntities.js';
import { normalizeLoadedFormData, schemas, transformToACF } from '../src/config/schemas.js';
import { toFormData } from '../server/integrations/parserImport.js';

test('plain text: decoded, however many times it was encoded', () => {
  assert.equal(decodeText('Cloud &amp; DevOps'), 'Cloud & DevOps');
  assert.equal(decodeText('R&amp;amp;D'), 'R&D');
  assert.equal(decodeText('Students&#8217; &quot;choice&quot; &#x2013; now'), 'Students’ "choice" – now');
  assert.equal(decodeText('Fee&nbsp;plan'), 'Fee plan');
  assert.equal(decodeText('AT&T & Co; more'), 'AT&T & Co; more');
  assert.equal(decodeText(42), 42);
});

test('"<" and ">" stay encoded: decoding must never make a tag', () => {
  assert.equal(decodeText('&lt;script&gt;'), '&lt;script&gt;');
  assert.equal(decodeText('&#60;b&#x3e;'), '&#60;b&#x3e;');
  assert.equal(decodeText('&amp;lt;b&amp;gt;'), '&lt;b&gt;');
});

test('formatted text: one encoding is right, a second is undone', () => {
  assert.equal(fixHtmlEntities('<p>R&amp;D</p>'), '<p>R&amp;D</p>');
  assert.equal(fixHtmlEntities('<p>R&amp;amp;D &amp;nbsp;now</p>'), '<p>R&amp;D &nbsp;now</p>');
  assert.equal(decodeText('<li>R&amp;D</li>'), '<li>R&amp;D</li>', 'a plain field that holds tags counts as formatted');
});

test('a whole draft: every text and list column, not the image addresses; untouched drafts stay the same object', () => {
  const draft = {
    university_name: 'Arts &amp; Science University',
    about_content: '<p>Law &amp;amp; Order</p>',
    hero_image: 'https://img.test/a.webp?x=1&amp;y=2',
    facts: [{ fact_title: 'Labs &amp; library', fact_description: 'Open' }, null]
  };
  const fixed = repairEntities(draft, schemas.university);
  assert.equal(fixed.university_name, 'Arts & Science University');
  assert.equal(fixed.about_content, '<p>Law &amp; Order</p>');
  assert.equal(fixed.hero_image, draft.hero_image);
  assert.deepEqual(fixed.facts, [{ fact_title: 'Labs & library', fact_description: 'Open' }, null]);
  assert.equal(draft.university_name, 'Arts &amp; Science University', 'the original is left alone');
  assert.equal(repairEntities(fixed, schemas.university), fixed);
});

test('opening and publishing an older import: headings, names and one-line subject lists come out right', () => {
  const stored = {
    spec_name: 'MBA in Sales &amp; Marketing',
    about_heading: 'about sales &amp; marketing',
    syllabus_subjects: [{ semester: 'Semester I', subjects: 'Cloud &amp; DevOps, Big Data' }]
  };
  const opened = normalizeLoadedFormData(stored, 'specialization');
  assert.equal(opened.spec_name, 'MBA in Sales & Marketing');
  assert.equal(opened.about_heading, 'About Sales & Marketing');

  // Published without anyone opening it. The subjects used to be split at the ";" of "&amp;".
  const acf = transformToACF(stored, 'specialization');
  assert.equal(acf.spec_name, 'MBA in Sales & Marketing');
  assert.equal(acf.syllabus_subjects[0].subjects, '<ul><li>Cloud &amp; DevOps</li><li>Big Data</li></ul>');
});

test('import from the Micro App stores the names decoded', () => {
  const { formData } = toFormData('specialization', { spec_name: 'MBA in Banking &amp; Finance' });
  assert.equal(formData.spec_name, 'MBA in Banking & Finance');
});

let t, intern, senior;
before(async () => {
  t = await startTestApp();
  intern = await t.createUser('Intern Entities', 'intern');
  senior = await t.createUser('Senior Entities', 'senior');
});
after(async () => {
  assert.deepEqual(globalThis.__blockedRequests, [], 'a test tried to reach an outside service');
  await t.close();
});

test('the drafts list and notifications show the name decoded, and the two spellings are one page', async () => {
  const ids = [];
  for (const spec_name of ['MBA in Sales &amp; Marketing', 'MBA in Sales & Marketing']) {
    const { body } = await t.api(intern, 'POST', '/api/drafts', { pageType: 'specialization' });
    ids.push(body.draft.id);
    await t.query('UPDATE drafts SET form_data_json = $1 WHERE id = $2', [JSON.stringify(await completeSpecializationFormData({ spec_name })), body.draft.id]);
  }
  const { body: { drafts } } = await t.api(senior, 'GET', '/api/drafts');
  const both = drafts.filter(d => ids.includes(d.id));
  assert.deepEqual(both.map(d => d.spec_name), ['MBA in Sales & Marketing', 'MBA in Sales & Marketing']);
  assert.deepEqual(both.map(d => d.dup_total), [2, 2]);

  assert.equal((await t.api(intern, 'PATCH', `/api/drafts/${ids[0]}/status`, { action: 'send-to-senior' })).status, 200);
  const { body: { notifications } } = await t.api(senior, 'GET', '/api/notifications');
  const label = notifications.find(n => n.draft_id === ids[0]).draft_label;
  assert.match(label, /Sales & Marketing/);
  assert.doesNotMatch(label, /&amp;/);
});
