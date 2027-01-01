// A topic's score, 0 to 100: how often it's searched for, how hard it is to get to the top of Google, how many competitors
// are there already (somebody else found it worth writing), and how well it fits our own pages.
import { keywordKey, tellingWords } from './words.js';

// As many searches a month as this give all the points, and this few none. In between, ten times as many count as much as the
// next ten times: 100 to 1,000 matters more than 4,000 to 4,900.
const VOLUME = { none: 10, all: 5000 };
const COMPETITORS_FOR_ALL = 4;
// Without an answer from DataForSEO it's neither good nor bad.
const UNKNOWN = 0.5;
// Up to this much overlap with a page of ours, a topic is its own.
const OVERLAP_FREE = 0.4;

const between = (n) => Math.min(1, Math.max(0, n));

const ONLINE = ['online', 'distance', 'correspondence', 'elearning'];
// Said of a degree, whoever it's from.
const EDUCATION = ['degree', 'ugc', 'deb', 'naac', 'aicte', 'nirf', 'admission', 'eligible', 'semester', 'syllabus', 'college', 'graduation', 'postgraduate', 'undergraduate', 'specialization', 'phd', 'diploma'];
// Studying something. Without it, "online" is mostly about something else: "ec online" is about land, "uppcl online" about electricity.
const STUDYING = /\b(courses?|class(es)?|learn(ing)?|stud(y|ies|ying)|training|education|tuitions?|universit(y|ies))\b/i;

// How much a keyword is about what we write about, 0 to 1. `programs`: the names of our programs ("MBA"). `namesUniversity`:
// whether it names a university from our list. 0: it isn't for us, whatever its numbers are.
export function relevanceOf(keyword, { programs, namesUniversity }) {
  const words = tellingWords(keyword).map(word => word.replace(/^(after|before):/, ''));
  const has = (list) => list.some(word => words.includes(word));
  const ours = namesUniversity || programs.some(name => tellingWords(name).every(word => words.includes(word)));
  if (has(ONLINE)) {
    if (ours || has(EDUCATION)) return 1;
    return STUDYING.test(keyword) ? 0.6 : 0;
  }
  if (ours) return 0.8;
  return has(EDUCATION) ? 0.4 : 0;
}

// `overlap`: with the closest page of ours, 0 to 1. `taken`: that page has the same main keyword.
export function fitOf({ relevance, overlap, taken }) {
  if (taken) return 0;
  return relevance * (1 - 0.7 * between((overlap - OVERLAP_FREE) / (1 - OVERLAP_FREE)));
}

// Returns { score, parts }: each part is 0 to 1, before its weight. `weights`: { volume, difficulty, competitors, fit }.
export function scoreOf({ volume, difficulty, competitors, fit }, weights) {
  const parts = {
    volume: volume == null ? 0 : between(Math.log(Math.max(volume, 1) / VOLUME.none) / Math.log(VOLUME.all / VOLUME.none)),
    difficulty: difficulty == null ? UNKNOWN : between(1 - difficulty / 100),
    competitors: between(competitors / COMPETITORS_FOR_ALL),
    fit: between(fit)
  };
  const all = Object.values(weights).reduce((sum, weight) => sum + weight, 0);
  const points = Object.entries(parts).reduce((sum, [key, part]) => sum + part * weights[key], 0);
  return { score: all ? Math.round((points / all) * 100) : 0, parts };
}

// Our pages closest to a keyword, with how alike their main keywords are: { closest: [{ ...page, overlap, same }], overlap, taken }.
// `pages`: all of ours, [{ id, key, ... }] with what `known.read` says about their keyword. `alike`: ids of the ones closest in meaning, the best first: they fill up the
// list where the words don't say enough.
export function compareWithPages(keyword, { pages, alike = [], known, most = 5 }) {
  const asked = known.read(keyword);
  const key = keywordKey(keyword);
  const places = new Map(alike.map((id, i) => [id, i]));
  const place = (page) => places.get(page.id) ?? Infinity;
  const compared = pages.map(page => ({ page, same: page.key === key, overlap: page.key === key ? 1 : Math.min(0.99, known.overlap(asked, page)) }))
    .sort((a, b) => b.overlap - a.overlap || place(a.page) - place(b.page) || a.page.id - b.page.id);
  // The words decide where they're telling. After that come the pages closest in meaning.
  const byWords = compared.filter(c => c.overlap >= 0.25).slice(0, most);
  const byMeaning = compared.filter(c => !byWords.includes(c) && places.has(c.page.id)).sort((a, b) => place(a.page) - place(b.page));
  const closest = [...byWords, ...byMeaning].slice(0, most).sort((a, b) => b.overlap - a.overlap);
  return {
    closest: closest.map(({ page, same, overlap: share }) => ({ id: page.id, overlap: Math.round(share * 100), same })),
    overlap: compared[0]?.overlap ?? 0,
    taken: !!compared[0]?.same
  };
}
