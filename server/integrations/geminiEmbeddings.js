// Google's gemini-embedding-001: turns a text into a list of 1,536 numbers that stand for what it means,
// so the knowledge base can find sections about the same thing in other words.
// (ai.google.dev/gemini-api/docs/embeddings) Besides this file, only geminiDecisions.js calls Gemini.
//
// Embeddings of different models can't be compared: changing the model means indexing everything again.
import { config } from '../config.js';
import { withRetries } from '../utils/retry.js';

export const EMBEDDING_MODEL = 'gemini-embedding-001';
export const EMBEDDING_DIMENSIONS = 1536;
const TEXTS_PER_REQUEST = 50;

// `kind`: key (Gemini didn't accept the key, or its account has run out of credit), unavailable (busy, over its
// limit or can't be reached - worth trying again later), refused.
export class GeminiError extends Error {
  constructor(message, kind) {
    super(message);
    this.name = 'GeminiError';
    this.kind = kind;
  }
}

const RETRY_DELAYS_MS = [2000, 10000, 30000];
let retryDelaysMs = RETRY_DELAYS_MS;
export const patiently = (attempt, { quick = false } = {}) =>
  withRetries(attempt, { delaysMs: quick ? retryDelaysMs.slice(0, 1) : retryDelaysMs, canRetry: e => e.kind === 'unavailable' });
export function __setGeminiRetryDelaysForTests(delays) {
  retryDelaysMs = delays || RETRY_DELAYS_MS;
}

// What's wrong, from an answer that isn't one.
export async function explain(res) {
  let error = {};
  try { error = (await res.json())?.error || {}; } catch { /* not JSON */ }
  const said = String(error.message || 'no reason given').slice(0, 300);
  if (res.status === 429 || res.status >= 500) return new GeminiError(`Gemini is busy or over its limit (${res.status}): ${said}`, 'unavailable');
  if (res.status === 402) return new GeminiError(`The Gemini account has run out of credit (402): ${said}`, 'key');
  if ([401, 403].includes(res.status) || error.details?.some(d => d.reason === 'API_KEY_INVALID')) {
    return new GeminiError(`Gemini didn't accept the key in GEMINI_API_KEY (${res.status}): ${said}`, 'key');
  }
  return new GeminiError(`Gemini refused (${res.status}): ${said}`, 'refused');
}

// Google returns this size without scaling it to length 1, which comparing them expects.
function toLengthOne(values) {
  const length = Math.hypot(...values);
  return values.map(v => v / length);
}

async function request(texts, taskType) {
  let res, body;
  try {
    res = await fetch(`${config.gemini.baseUrl}/models/${EMBEDDING_MODEL}:batchEmbedContents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.gemini.apiKey },
      body: JSON.stringify({
        requests: texts.map(text => ({
          model: `models/${EMBEDDING_MODEL}`, content: { parts: [{ text }] }, taskType, outputDimensionality: EMBEDDING_DIMENSIONS
        }))
      }),
      signal: AbortSignal.timeout(config.limits.geminiTimeoutMs)
    });
    if (res.ok) body = await res.json();
  } catch (e) {
    throw new GeminiError(e.name === 'TimeoutError' ? 'Gemini didn\'t answer in time.' : `Gemini couldn't be reached (${e.message}).`, 'unavailable');
  }
  if (!res.ok) throw await explain(res);
  const embeddings = (body.embeddings || []).map(e => e.values || []);
  if (embeddings.length !== texts.length || embeddings.some(values => values.length !== EMBEDDING_DIMENSIONS || !values.some(Boolean))) {
    throw new GeminiError(`Gemini's answer isn't as expected: ${embeddings.length} embeddings of ${embeddings[0]?.length ?? 0} numbers for ${texts.length} texts.`, 'refused');
  }
  return { embeddings: embeddings.map(toLengthOne), inputTokens: body.usageMetadata?.promptTokenCount ?? null };
}

// `taskType`: RETRIEVAL_DOCUMENT for the texts to be found, RETRIEVAL_QUERY for a question. Returns
// { embeddings, inputTokens } - in the texts' order; about 4 characters a token where Gemini doesn't say.
// `quick`: someone is waiting, so it's tried only once more.
export async function embedTexts(texts, { taskType, quick = false }) {
  if (!config.gemini.apiKey) throw new GeminiError('GEMINI_API_KEY is not set on the server.', 'key');
  const embeddings = [];
  let inputTokens = 0;
  for (let at = 0; at < texts.length; at += TEXTS_PER_REQUEST) {
    const batch = texts.slice(at, at + TEXTS_PER_REQUEST);
    const answer = await patiently(() => request(batch, taskType), { quick });
    embeddings.push(...answer.embeddings);
    inputTokens += answer.inputTokens ?? batch.reduce((sum, text) => sum + Math.ceil(text.length / 4), 0);
  }
  return { embeddings, inputTokens };
}
