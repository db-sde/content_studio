// What our own pages have for a blog: passages to explain things with, and the facts its figures come from.
import { factLines, topicsIn } from '../ai/blogSection.js';
import { searchKnowledgeBase } from '../kb/search.js';
import { listFactsForWriting } from '../repositories/kbFactsRepo.js';
import { runWithConcurrencyLimit } from '../utils/concurrency.js';

const PASSAGES = 20;
const FACTS = 200; // of the pages and programs it's about, and as many of every university's
const MAX_KEYWORDS = 6;

const unique = (list) => [...new Set(list)];

// What to look up for a blog. `outline`: once there is one, every section gets its share. `note`: what a Senior wants
// changed.
export function questionsFor(blog, { outline = null, note = '' } = {}) {
  const keywords = blog.keywords.map(k => k.keyword);
  const about = [blog.topic, blog.angle, note, ...keywords.slice(0, MAX_KEYWORDS)];
  const questions = outline ? [...outline.sections.map(s => `${blog.topic}. ${s.heading}`), note] : about;
  const said = [...about, ...(outline?.sections || []).flatMap(s => [s.heading, ...s.points])];
  return { questions: unique(questions.map(q => q.trim()).filter(Boolean)), types: topicsIn(said.join('. ')) };
}

// Returns { passages, facts, disagreed }, as plain data: it's stored with the draft. passages: [{ page, heading, text, type,
// wpUrl, driveFileId }], where the last three say which page it is. `types`: which facts to take of every
// university, for a question that names none ("Which online MBA is the cheapest?").
export async function lookUp({ questions, types }) {
  const found = await runWithConcurrencyLimit(questions, q => searchKnowledgeBase(q, { limit: PASSAGES, quick: false }), 3);
  // The best passage of each question, then the second best of each, and so on.
  const sections = new Map();
  for (let rank = 0; rank < PASSAGES; rank++) {
    for (const { sections: ranked } of found) {
      if (ranked[rank] && sections.size < PASSAGES) sections.set(ranked[rank].id, ranked[rank]);
    }
  }
  const passages = [...sections.values()];
  const idsOf = (key) => unique(found.flatMap(f => f[key]));
  // Asked for apart: the facts of twenty pages would leave no room for every university's.
  const facts = (await Promise.all([
    listFactsForWriting({ pageIds: unique(passages.map(s => s.pageId)), programIds: idsOf('programIds'), limit: FACTS }),
    listFactsForWriting({ pageIds: [], programIds: [], everywhereIds: idsOf('everywhereIds'), types, limit: FACTS })
  ])).flat();
  const lines = (status) => factLines(facts.filter(f => f.status === status));
  return {
    passages: passages.map(s => ({ page: s.title, heading: s.heading, text: s.text, type: s.pageType, wpUrl: s.wpUrl, driveFileId: s.driveFileId })),
    facts: lines('matches'),
    disagreed: lines('conflict')
  };
}
