// What a document in Google Drive is: its page type, university and program. The content sheet says so
// for most documents; one that isn't in the sheet (a new page, any blog) is told by its title. Pure - no
// database, no network - so every rule is unit-tested (tests/kbDocuments.test.js).
//
// Nothing is guessed. When the university or the program isn't clear, the document gets a
// `labelProblem` for a person to sort out: a fact filed under the wrong university is worse than none.
import {
  matchUniversity, suggestUniversities, universityNameKey, looseKey, namesOf, isActive
} from '../../src/config/universities.js';

export const KB_PAGE_TYPES = ['university', 'course', 'specialization', 'category', 'blog'];

// The sheet's "Page Type" column. Category pages are about a course at every university.
const SHEET_PAGE_TYPES = {
  'university page': 'university',
  'course page': 'course',
  'specialization page': 'specialization',
  'category page': 'category',
  'category specialization page': 'category',
  'blog page': 'blog',
  blog: 'blog'
};
const pageTypeInSheet = (row) => SHEET_PAGE_TYPES[universityNameKey(row?.pageType)] || null;

const programKey = (name) => universityNameKey(name).replace(/ /g, '');

// "Online Executive MBA", "Distance MBA", "One-Year Online MBA" -> how it's taught and which program.
// `programs` holds the names to look for, best first: the program list has a one-year MBA under
// "Executive MBA".
export function readCourse(text) {
  const key = universityNameKey(text);
  const name = key.replace(/\b(online|distance|learning|one year)\b/g, ' ').replace(/ /g, '');
  return {
    mode: /\bdistance\b/.test(key) ? 'distance' : 'online',
    programs: /\bone year\b/.test(key) ? [`oneyear${name}`, `executive${name}`] : [name]
  };
}

const teaches = (university, mode) => university.mode === mode || university.mode === 'both';

// "Chandigarh University" and "Symbiosis" are each two universities in the list, one online and one
// distance: how the course is taught says which.
function universityFor(name, mode, universities) {
  for (const spelling of [`${name} ${mode}`, name]) {
    const fitting = matchUniversity(spelling, universities).candidates.filter(u => teaches(u, mode));
    if (fitting.length === 1) return fitting[0];
  }
  return null;
}

function programFor(universityId, { mode, programs: wanted }, specialization, programs) {
  const own = programs.filter(p => p.universityId === universityId && p.mode === mode && p.status === 'active'
    && looseKey(p.specialization) === looseKey(specialization));
  for (const name of wanted) {
    const found = own.find(p => programKey(p.program) === name);
    if (found) return found;
  }
  return null;
}

// Where `items` are named in a title's words. A name inside a longer one doesn't count: "Sikkim Manipal
// University" isn't also Manipal University.
function namedIn(words, items, namesOfItem) {
  const found = [];
  for (const item of items) {
    for (const name of new Set(namesOfItem(item))) {
      const parts = name.split(' ').filter(Boolean);
      if (!parts.length) continue;
      for (let at = 0; at + parts.length <= words.length; at++) {
        if (parts.every((part, i) => words[at + i] === part)) found.push({ item, at, end: at + parts.length });
      }
    }
  }
  return found.filter(f => !found.some(g => g.at <= f.at && g.end >= f.end && g.end - g.at > f.end - f.at));
}
const universitiesNamedIn = (words, universities) => namedIn(words, universities.filter(isActive), u => namesOf(u).map(looseKey));

// The sheet's university, unless the title clearly names another one.
function otherUniversityInTitle(title, university, universities) {
  const text = ` ${looseKey(title)} `;
  const longest = (names) => Math.max(0, ...names.map(looseKey).filter(k => k && text.includes(` ${k} `)).map(k => k.length));
  const own = longest(namesOf(university));
  return universities.find(u => isActive(u) && u.id !== university.id && longest([u.shortName]) > own) || null;
}

const FILLER = new Set(['online', 'distance', 'learning', 'program', 'programme', 'course', 'page', 'from', 'in', 'at', 'the', 'and', 'university']);
const withoutFiller = (words) => words.filter(word => word && !FILLER.has(word)).join(' ');

// A title's or question's words, with the names people shorten written the way the program list has them.
const wordsOf = (text) => looseKey(text)
  .replace(/\bemba\b/g, 'executive mba')
  .replace(/\bone year (?=mba\b)/g, 'executive ')
  .replace(/\bm sc\b/g, 'msc')
  .split(' ');

const crossOut = (words, spans) => { for (const { at, end } of spans) words.fill('', at, end); };

// The university and program a title names, each null when it isn't exactly one. `exact` is false when
// the title has words left over that aren't one of the program's specializations.
export function readTitle(title, { universities, programs }) {
  const mode = /\bdistance\b/.test(universityNameKey(title)) ? 'distance' : 'online';
  const words = wordsOf(title);
  const spans = universitiesNamedIn(words, universities).filter(s => teaches(s.item, mode));
  const university = new Set(spans.map(s => s.item.id)).size === 1 ? spans[0].item : null;
  if (!university) return { university: null, program: null, exact: false };

  crossOut(words, spans);
  const own = programs.filter(p => p.universityId === university.id && p.mode === mode && p.status === 'active');
  const programSpans = namedIn(words, own, p => [universityNameKey(p.program)]);
  if (new Set(programSpans.map(s => s.item.program)).size !== 1) return { university, program: null, exact: false };

  crossOut(words, programSpans);
  const same = own.filter(p => p.program === programSpans[0].item.program);
  const rest = withoutFiller(words);
  const matches = same.filter(p => withoutFiller(looseKey(p.specialization).split(' ')) === rest);
  if (matches.length === 1) return { university, program: matches[0], exact: true };
  return { university, program: same.find(p => !p.specialization) || null, exact: false };
}

const isTemplate = (title, row) => (row ? /^template\b/i.test(row.specialization) : /\btemplate\b|\bpage format\b/i.test(title));

const orList = (names) => names.join(' or ');

// `row`: the document's row in the content sheet ({ scope, course, specialization, pageType }), if it has
// one. `folderType`: the type of page kept in the folder it was found in, if it was in one.
// Returns { pageType, universityId, programId, labelProblem, skipped }; pageType is null when neither
// says what it is, and `skipped` is the reason a document isn't a page at all.
export function labelDocument({ title, row = null, folderType = null }, { universities, programs }) {
  const pageType = pageTypeInSheet(row) || folderType;
  const label = { pageType, universityId: null, programId: null, labelProblem: null, skipped: null };
  if (isTemplate(title, row)) return { ...label, skipped: 'It\'s a template, not a page.' };
  if (!pageType || pageType === 'category') return label;

  if (pageType === 'blog') {
    // A blog may be about no university or about several, so having none isn't a problem.
    const { university, program } = readTitle(title, { universities, programs });
    return { ...label, universityId: university?.id ?? null, programId: program?.id ?? null };
  }

  const problem = (labelProblem, university = null) => ({ ...label, universityId: university?.id ?? null, labelProblem });

  if (!row) {
    const { university, program, exact } = readTitle(title, { universities, programs });
    if (!university) return problem('It isn\'t in the content sheet, and its title doesn\'t clearly name one university from the list.');
    if (pageType === 'university') return { ...label, universityId: university.id };
    if (!exact) return problem(`It isn't in the content sheet, and its title doesn't match a program ${university.shortName} has in the list.`);
    return { ...label, universityId: university.id, programId: program.id };
  }

  const course = readCourse(row.course || title);
  const university = universityFor(row.scope, course.mode, universities);
  if (!university) {
    const fits = suggestUniversities(row.scope, universities).map(u => u.shortName);
    return problem(`The content sheet has "${row.scope}" as its university, which isn't clearly one from the list.${fits.length ? ` It may be ${orList(fits)}.` : ''}`);
  }
  const other = otherUniversityInTitle(title, university, universities);
  if (other) return problem(`The content sheet says ${university.shortName}, but the doc's title says ${other.shortName}.`);
  if (pageType === 'university') return { ...label, universityId: university.id };

  const specialization = pageType === 'specialization' ? row.specialization : null;
  const program = programFor(university.id, course, specialization, programs);
  if (!program) return problem(`"${row.course}${specialization ? ` in ${specialization}` : ''}" isn't in ${university.shortName}'s program list.`, university);
  return { ...label, universityId: university.id, programId: program.id };
}

// The programs a question without a university is about, at every university: "Which online MBA is the cheapest?" ->
// all online MBAs, without their specializations.
export function programsEverywhere(question, programs) {
  const key = universityNameKey(question);
  const modes = ['online', 'distance'].filter(mode => ` ${key} `.includes(` ${mode} `));
  const main = programs.filter(p => p.status === 'active' && !p.specialization && (modes.length !== 1 || p.mode === modes[0]));
  const names = new Set(namedIn(wordsOf(question), main, p => [universityNameKey(p.program)]).map(s => s.item.program));
  return main.filter(p => names.has(p.program)).map(p => p.id);
}

// What a search question is about: "NMIMS online MBA in finance fees" -> NMIMS Online, its MBA in Finance,
// and "finance fees" as the words to look for. Unlike a title, a question may name several universities,
// and one that doesn't say online or distance means both.
//   programIds: exactly what was asked for; relatedProgramIds: the course a specialization belongs to, or
//   the specializations of a course. Both are empty when the question names no university.
export function readQuestion(question, { universities, programs }) {
  const text = question.replace(/['’]s\b/gi, ''); // "NMIMS's fees"
  const key = universityNameKey(text);
  const mode = /\bdistance\b/.test(key) ? 'distance' : /\bonline\b/.test(key) ? 'online' : null;
  const words = wordsOf(text);

  const named = universitiesNamedIn(words, universities);
  const inMode = named.filter(s => !mode || teaches(s.item, mode));
  const spans = inMode.length ? inMode : named;
  const universityIds = [...new Set(spans.map(s => s.item.id))];
  crossOut(words, spans);

  const own = programs.filter(p => p.status === 'active' && universityIds.includes(p.universityId) && (!mode || p.mode === mode));
  const programSpans = namedIn(words, own, p => [universityNameKey(p.program)]);
  const programNames = new Set(programSpans.map(s => s.item.program));
  crossOut(words, programSpans);
  const wanted = own.filter(p => programNames.has(p.program));
  const topic = withoutFiller(words);

  const specializations = new Set(namedIn(words, wanted.filter(p => p.specialization), p => [looseKey(p.specialization)]).map(s => s.item.id));
  const asked = wanted.filter(p => (specializations.size ? specializations.has(p.id) : !p.specialization));
  const related = wanted.filter(p => (specializations.size ? !p.specialization : p.specialization));
  return { universityIds, programIds: asked.map(p => p.id), relatedProgramIds: related.map(p => p.id), topic };
}

// The universities a text names, and the words it names them with: { ids, words }.
export function universitiesIn(text, universities) {
  const words = wordsOf(text.replace(/['’]s\b/gi, ''));
  const spans = universitiesNamedIn(words, universities);
  return { ids: [...new Set(spans.map(s => s.item.id))], words: spans.map(({ at, end }) => words.slice(at, end).join(' ')).join(' ') };
}

// Every university a whole text names, and the programs it names of theirs, online and distance: { universityIds, programIds }.
export function subjectsIn(text, { universities, programs }) {
  const words = wordsOf(text.replace(/['’]s\b/gi, ''));
  const universityIds = [...new Set(universitiesNamedIn(words, universities).map(s => s.item.id))];
  const own = programs.filter(p => p.status === 'active' && universityIds.includes(p.universityId));
  // Each name is looked for once, however many universities have it.
  const namesIn = (names) => new Set(namedIn(words, [...new Set(names)], name => [name]).map(s => s.item));
  const named = namesIn(own.map(p => universityNameKey(p.program)));
  const wanted = own.filter(p => named.has(universityNameKey(p.program)));
  const specializations = namesIn(wanted.filter(p => p.specialization).map(p => looseKey(p.specialization)));
  return { universityIds, programIds: wanted.filter(p => !p.specialization || specializations.has(looseKey(p.specialization))).map(p => p.id) };
}

// What labelDocument says, for a page that isn't a document: one on WordPress, or a draft, whose university was picked from
// the list. Returns { pageType, title, universityId, programId, labelProblem }.
export function labelPage({ pageType, title, universityId = null }, lists) {
  const picked = lists.universities.find(u => u.id === universityId) || null;
  const label = { pageType, title, universityId: picked?.id ?? null, programId: null, labelProblem: null };
  if (pageType === 'university') return { ...label, universityId: picked?.id ?? matchUniversity(title, lists.universities).match?.id ?? null };
  if (!['course', 'specialization'].includes(pageType)) return label;
  const { university, program, exact } = readTitle(picked ? `${picked.shortName}${picked.mode === 'distance' ? ' distance' : ''} ${title}` : title, lists);
  if (!university || !exact) {
    return { ...label, labelProblem: picked ? `Its name doesn't match a program ${picked.shortName} has in the list.` : 'Its title doesn\'t clearly name one university and program from the list.' };
  }
  return { ...label, universityId: university.id, programId: program.id };
}

// What a category page is about, by its title: the team calls the document "Copy of Dedicated Online MCA Page" where the
// website just says "Online MCA". Null when nothing is left.
const DOCUMENT_WORDS = new Set(['copy', 'of', 'dedicated']);
function categoryIn(title) {
  const words = universityNameKey(title).replace(/\bemba\b/g, 'executive mba').replace(/\bm sc\b/g, 'msc').split(' ')
    .filter(word => word === 'distance' || (!FILLER.has(word) && !DOCUMENT_WORDS.has(word)));
  // "Online MBA in Finance Specialization Page" is about finance, but "Online BBA Specialization Page" is about all of a BBA's
  // specializations, so it isn't the page "Online BBA".
  const namesOne = words.filter(word => !['distance', 'executive', 'specialization'].includes(word)).length > 1;
  return words.filter(word => word !== 'specialization' || !namesOne).join(' ') || null;
}

// What makes two pages the same page: the program or university they're about, a category page's subject, or a blog's
// title. Null when that isn't known.
export function pageKey({ pageType, title, universityId, programId }) {
  const subject = { university: universityId, course: programId, specialization: programId, category: categoryIn(title), blog: universityNameKey(title) }[pageType];
  return subject ? `${pageType}:${subject}` : null;
}
