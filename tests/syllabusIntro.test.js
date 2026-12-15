// The Syllabus Section Paragraph is the short intro shown above the semesters. The Micro App fills
// it from the document's Syllabus Content, taking everything before the first <h3>/<h4> "Year…" /
// "Semester…" heading - so when the semesters are marked any other way, the "intro" was the whole
// syllabus, and the page showed it twice. Content Studio cuts it back to the real intro: on import,
// when a draft is opened, and when it's published.
import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syllabusIntroFrom, repairSyllabusIntro, normalizeLoadedFormData, transformToACF } from '../src/config/schemas.js';
import { toFormData } from '../server/integrations/parserImport.js';
import { mapToWordPress } from '../server/integrations/wordpressAcf.js';

// Each syllabus as a document has it, and the "intro" the Micro App sends for it (its own
// _syllabus_extras, run on these inputs).
const CASES = {
  bold_semesters: {
    content: "<p>The MBA in HR syllabus builds people-management skills over four semesters.</p><p><strong>Semester 1</strong></p><ul><li>Principles of Management</li><li>Accounting for Managers</li></ul><p><strong>Semester 2</strong></p><ul><li>Organisational Behaviour</li><li>HR Analytics</li></ul>",
    microApp: "The MBA in HR syllabus builds people-management skills over four semesters.\n\nSemester 1\n\nSemester 2"
  },
  no_paragraphs: {
    content: "<h3>Core Courses</h3><ul><li>Research Methods</li><li>Strategic Leadership</li></ul><h3>Research Modules</h3><ul><li>Thesis Proposal</li></ul>",
    microApp: "Core Courses Research Methods Strategic Leadership Research Modules Thesis Proposal"
  },
  semester_paragraphs: {
    content: "<p>Students study across two years.</p><p>Semester I: Business Economics, Marketing Management &amp; Financial Accounting</p><p>Semester II: Operations, Business Law</p>",
    microApp: "Students study across two years.\n\nSemester I: Business Economics, Marketing Management &amp; Financial Accounting\n\nSemester II: Operations, Business Law"
  },
  proper_headings: {
    content: "<p>The curriculum mixes theory with live projects.</p><h3>Semester 1</h3><ul><li>Statistics</li></ul><h3>Semester 2</h3><ul><li>Finance</li></ul>",
    microApp: "The curriculum mixes theory with live projects."
  },
  title_then_intro: {
    content: "<p><strong>Syllabus Overview</strong></p><p>The programme is taught in English.</p><h4>Year 1</h4><ul><li>Economics</li></ul>",
    microApp: "Syllabus Overview\n\nThe programme is taught in English."
  },
};

const WANTED = {
  bold_semesters: 'The MBA in HR syllabus builds people-management skills over four semesters.',
  no_paragraphs: '',
  semester_paragraphs: 'Students study across two years.',
  proper_headings: 'The curriculum mixes theory with live projects.',
  title_then_intro: 'The programme is taught in English.'
};

test('the intro is the paragraphs before the first semester, year or subject group, however they are marked', () => {
  for (const [name, { content }] of Object.entries(CASES)) assert.equal(syllabusIntroFrom(content), WANTED[name], name);
  assert.equal(syllabusIntroFrom('<p>First Semester covers basics.</p>'), '');
  assert.equal(syllabusIntroFrom('<p>One.</p><p>Two.</p><table><tr><td>Sem 1</td></tr></table>'), 'One.\n\nTwo.');
  assert.equal(syllabusIntroFrom('<p>Only prose, no semesters at all.</p>'), 'Only prose, no semesters at all.');
  assert.equal(syllabusIntroFrom(''), '');
});

test('a paragraph the Micro App ran past the intro is cut back to it; anything else is left as it is', () => {
  for (const [name, { content, microApp }] of Object.entries(CASES)) assert.equal(repairSyllabusIntro(microApp, content), WANTED[name], name);
  const { content } = CASES.semester_paragraphs;
  // Written in the editor (not copied from the syllabus): kept, even when it names semesters.
  assert.equal(repairSyllabusIntro('Semester I builds the basics; Semester II goes deeper.', content), 'Semester I builds the basics; Semester II goes deeper.');
  // Already just the intro, or no syllabus to compare against: kept.
  assert.equal(repairSyllabusIntro('Students study across two years.', content), 'Students study across two years.');
  assert.equal(repairSyllabusIntro(CASES.bold_semesters.microApp, ''), CASES.bold_semesters.microApp);
});

test('Micro App imports get the real intro - and none at all when the syllabus has none', () => {
  for (const [pageType, key] of [['specialization', 'syllabus_description'], ['course', 'course_syllabus_description']]) {
    for (const [name, { content, microApp }] of Object.entries(CASES)) {
      const { formData } = toFormData(pageType, { spec_name: 'MBA in HR', program_name: 'MBA', syllabus_content: content, [key]: microApp });
      assert.equal(formData.syllabus_section_paragraph || '', WANTED[name], `${pageType} ${name}`);
      assert.equal(formData.syllabus_content, content, 'the syllabus itself is untouched');
    }
  }
});

test('drafts imported before the fix are repaired when opened, and when published unopened', () => {
  const { content, microApp } = CASES.semester_paragraphs;
  const stored = { spec_name: 'MBA in HR', syllabus_content: content, syllabus_section_paragraph: microApp };
  assert.equal(normalizeLoadedFormData(stored, 'specialization').syllabus_section_paragraph, WANTED.semester_paragraphs);
  assert.equal(transformToACF(stored, 'specialization').syllabus_section_paragraph, WANTED.semester_paragraphs);
  const sent = mapToWordPress(transformToACF(stored, 'specialization'), 'specialization').fields;
  assert.equal(sent.syllabus_content, WANTED.semester_paragraphs, 'what the specialization page shows above the semesters');
  assert.equal(transformToACF({ ...stored, syllabus_section_paragraph: 'Typed by a senior.' }, 'specialization').syllabus_section_paragraph, 'Typed by a senior.');
});

test('specialization pages without a paragraph: a Syllabus Content that holds the semesters only sends its intro, since the semesters show below it', () => {
  const semesters = [{ semester: 'Semester 1', subjects: 'Statistics' }];
  const send = (acf) => mapToWordPress(acf, 'specialization').fields.syllabus_content;
  assert.equal(send({ syllabus_content: CASES.proper_headings.content, syllabus_subjects: semesters }), '<p>The curriculum mixes theory with live projects.</p>');
  assert.equal(send({ syllabus_content: CASES.no_paragraphs.content, syllabus_subjects: semesters }), '', 'no intro: nothing above the semesters');
  // Prose only, or no semesters to show below: sent as it is (unchanged behaviour).
  const prose = '<p>AI-written syllabus overview.</p>';
  assert.equal(send({ syllabus_content: prose, syllabus_subjects: semesters }), prose);
  assert.equal(send({ syllabus_content: CASES.proper_headings.content, syllabus_subjects: [] }), CASES.proper_headings.content);
});
