// Searching the knowledge base: which sections of the team's pages answer a question. The question's
// university and program decide which pages are looked at first (tagging.js), then meaning and matching
// words decide between their sections. Meaning alone would mix universities up: their pages say nearly the
// same things.
import { EMBEDDING_MODEL, embedTexts } from '../integrations/geminiEmbeddings.js';
import { listUniversities, listAllPrograms } from '../repositories/universitiesRepo.js';
import { findLivePages, findPagesAlike, findSections, findSectionsToCompare, recordKbUsage } from '../repositories/kbRepo.js';
import { programsEverywhere, readQuestion, subjectsIn } from './tagging.js';

const MAX_QUESTION_CHARS = 1000;

// The lists rarely change and are about 80 KB, so they aren't fetched for every search.
const LISTS_TTL_MS = 5 * 60 * 1000;
let lists = null;
export async function currentLists() {
  if (!lists || Date.now() - lists.at > LISTS_TTL_MS) {
    const [universities, programs] = await Promise.all([listUniversities(), listAllPrograms()]);
    lists = { universities, programs, at: Date.now() };
  }
  return lists;
}

// Returns { universityIds, programIds, everywhereIds, sections }: the universities and programs the question names
// (`everywhereIds`: without a university, the program at every one), and the best sections first (see
// findSections). When it names one, only that university's pages count: another one's fees would be a wrong
// answer, so nothing is better. `quick`: someone is waiting for the answer.
export async function searchKnowledgeBase(question, { limit = 8, quick = true } = {}) {
  const text = String(question || '').trim().slice(0, MAX_QUESTION_CHARS);
  if (!text) return { universityIds: [], programIds: [], everywhereIds: [], sections: [] };

  const known = await currentLists();
  const { universityIds, programIds, relatedProgramIds, topic } = readQuestion(text, known);
  const everywhereIds = universityIds.length ? [] : programsEverywhere(text, known.programs);
  const { embeddings, inputTokens } = await embedTexts([text], { taskType: 'RETRIEVAL_QUERY', quick });
  await recordKbUsage({ step: 'search', model: EMBEDDING_MODEL, inputTokens });
  const sections = await findSections({ embedding: embeddings[0], words: topic || text, universityIds, programIds, relatedProgramIds, limit });
  return { universityIds, programIds, everywhereIds, sections };
}

// The universities and programs a whole text is about, by name (see subjectsIn). `everywhereIds`: when its title names no
// university, the title's programs at every one ("What does an online MBA cost?").
export async function subjectsOf({ title, text }) {
  const known = await currentLists();
  const everywhereIds = subjectsIn(title, known).universityIds.length ? [] : programsEverywhere(title, known.programs);
  return { ...subjectsIn(`${title}\n${text}`, known), everywhereIds };
}

// The pages on our website that are closest to a text: { url, title, type, universityId, keyword, summary } each, best
// first. `questions`: what it's about, part by part. Pages of the universities and programs it names count for more.
// `without`: addresses to leave out.
export async function closestLivePages({ questions, text, without, limit }) {
  const { universityIds, programIds } = subjectsIn(text, await currentLists());
  const { embeddings, inputTokens } = await embedTexts(questions.map(q => q.slice(0, MAX_QUESTION_CHARS)), { taskType: 'RETRIEVAL_QUERY' });
  await recordKbUsage({ step: 'search', model: EMBEDDING_MODEL, inputTokens });
  return findLivePages({ embeddings, universityIds, programIds, without, limit });
}

// The sections of our pages that may have the same wording as a text: the closest ones by meaning, for each of its parts
// (`texts`), and the ones that share the most of its `phrases`, [{ part, words }]. Meaning alone isn't enough: our pages
// are so alike that a copied paragraph is often in a section that isn't among the closest.
export async function sectionsToCompare({ texts, phrases }) {
  const { embeddings, inputTokens } = await embedTexts(texts, { taskType: 'RETRIEVAL_DOCUMENT' });
  await recordKbUsage({ step: 'search', model: EMBEDDING_MODEL, inputTokens });
  return findSectionsToCompare({ embeddings, phrases });
}

// The pages closest in meaning to a text, the best first: their ids.
export async function pagesAlike(text, limit) {
  const { embeddings, inputTokens } = await embedTexts([text.slice(0, MAX_QUESTION_CHARS)], { taskType: 'RETRIEVAL_QUERY' });
  await recordKbUsage({ step: 'search', model: EMBEDDING_MODEL, inputTokens });
  return findPagesAlike(embeddings[0], limit);
}

// Gives a function that says which universities a text names, by their ids.
export async function universityFinder() {
  const known = await currentLists();
  return (text) => subjectsIn(text, known).universityIds;
}
