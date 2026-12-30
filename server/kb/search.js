// Searching the knowledge base: which sections of the team's pages answer a question. The question's
// university and program decide which pages are looked at first (tagging.js), then meaning and matching
// words decide between their sections. Meaning alone would mix universities up: their pages say nearly the
// same things.
import { EMBEDDING_MODEL, embedTexts } from '../integrations/geminiEmbeddings.js';
import { listUniversities, listAllPrograms } from '../repositories/universitiesRepo.js';
import { findSections, recordKbUsage } from '../repositories/kbRepo.js';
import { programsEverywhere, readQuestion } from './tagging.js';

const MAX_QUESTION_CHARS = 1000;

// The lists rarely change and are about 80 KB, so they aren't fetched for every search.
const LISTS_TTL_MS = 5 * 60 * 1000;
let lists = null;
async function currentLists() {
  if (!lists || Date.now() - lists.at > LISTS_TTL_MS) {
    const [universities, programs] = await Promise.all([listUniversities(), listAllPrograms()]);
    lists = { universities, programs, at: Date.now() };
  }
  return lists;
}

// Returns { universityIds, programIds, everywhereIds, sections }: the universities and programs the question names
// (`everywhereIds`: without a university, the program at every one), and the best sections first (see
// findSections). When it names one, only that university's pages count: another one's fees would be a wrong
// answer, so nothing is better.
export async function searchKnowledgeBase(question, { limit = 8 } = {}) {
  const text = String(question || '').trim().slice(0, MAX_QUESTION_CHARS);
  if (!text) return { universityIds: [], programIds: [], everywhereIds: [], sections: [] };

  const known = await currentLists();
  const { universityIds, programIds, relatedProgramIds, topic } = readQuestion(text, known);
  const everywhereIds = universityIds.length ? [] : programsEverywhere(text, known.programs);
  const { embeddings, inputTokens } = await embedTexts([text], { taskType: 'RETRIEVAL_QUERY', quick: true });
  await recordKbUsage({ step: 'search', model: EMBEDDING_MODEL, inputTokens });
  const sections = await findSections({ embedding: embeddings[0], words: topic || text, universityIds, programIds, relatedProgramIds, limit });
  return { universityIds, programIds, everywhereIds, sections };
}
