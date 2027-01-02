// Asks Claude for a part of an automated blog, or about it (blogDraft.js, blogFactCheck.js, blogLinks.js): what goes
// wrong comes back in words for the person, and every answer that was paid for is in the AI log.
import { config } from '../config.js';
import * as anthropicProvider from './providers/anthropicProvider.js';
import { LOGGED_CHARS } from './blogSection.js';
import { getActiveStyle } from './styleEngine.js';
import { KnowledgeBaseError } from '../kb/errors.js';
import { insertGenerationLog } from '../repositories/generationLogsRepo.js';
import { blogLogId } from '../repositories/blogsRepo.js';

// Thinking counts, too. Only what's really written is paid for.
const MAX_TOKENS = 16000;
// For one try at one request. The job has a blog for 30 minutes at a time (blogDrafting/run.js).
const TIMEOUT_MS = 8 * 60 * 1000;

// Each problem has a `kind`: with 'key' and 'unavailable' nothing was written or paid, and a later try may well work.
function problemOf(e) {
  const said = String(e.error?.error?.message || e.message);
  if (/ANTHROPIC_API_KEY/.test(said)) return new KnowledgeBaseError(said, 'key');
  if (!anthropicProvider.isClaudeError(e)) return e;
  if (e.status === 402 || /credit balance/i.test(said)) return new KnowledgeBaseError('The Claude account has run out of credit.', 'key');
  if ([401, 403].includes(e.status)) return new KnowledgeBaseError('Claude didn\'t accept the key in ANTHROPIC_API_KEY.', 'key');
  if ([408, 409, 429].includes(e.status) || e.status >= 500 || /^connection error/i.test(said)) return new KnowledgeBaseError('Claude is busy or couldn\'t be reached.', 'unavailable');
  // It had begun to answer, so this may have cost something: not to be tried forever.
  if (!e.status) return new KnowledgeBaseError('Claude\'s answer broke off, or took too long.', 'interrupted');
  return new KnowledgeBaseError(`Claude refused the request (${e.status}): ${said.slice(0, 300)}`, 'refused');
}

const NOT_FINISHED = {
  refusal: 'Claude declined to do this.',
  max_tokens: 'Claude\'s answer was too long and got cut off.',
  schema_enforcement_failed: 'Claude\'s answer wasn\'t in the form it was asked for.'
};
export const unusable = (message) => new KnowledgeBaseError(message, 'unusable');

// Claude's answer: text, or with a `schema` what its JSON says. `part`: what it's for, and `logId`: whose it is, for the AI log.
// `instructions(style)` gets the style in use (getActiveStyle). `model`: another one than the blogs' own.
export async function ask({
  blog, logId = blogLogId(blog.id), part, instructions, cachedPrefix = null, prompt, facts, schema, maxTokens = MAX_TOKENS, model = config.blogModel, effort = 'medium'
}) {
  const style = await getActiveStyle();
  let answer;
  try {
    answer = await anthropicProvider.complete({
      system: instructions(style), cachedPrefix, prompt, model, schema, effort, maxTokens, timeoutMs: TIMEOUT_MS, stream: true
    });
  } catch (e) {
    console.error(`[blogs] ${logId}, ${part}:`, e.message);
    throw problemOf(e);
  }
  // What was paid for is counted, also when the answer can't be used.
  await insertGenerationLog({
    draftId: logId, pageType: 'automated_blog', fieldKey: part, attemptNumber: 1, model,
    prompt: prompt.slice(0, LOGGED_CHARS), factsJson: JSON.stringify(facts), styleVersion: style.version, output: answer.text, ...answer.usage
  });
  if (answer.stopReason !== 'end_turn') throw unusable(NOT_FINISHED[answer.stopReason] || `Claude didn't finish its answer (${answer.stopReason}).`);
  if (!schema) return answer.text;
  try {
    return JSON.parse(answer.text);
  } catch {
    throw unusable(NOT_FINISHED.schema_enforcement_failed);
  }
}

export const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const list = (items) => ({ type: 'array', items });
export const text = { type: 'string' };

export const oneLine = (text, most) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, most).trim();
export const tag = (name, content) => `<${name}>\n${typeof content === 'string' ? content : JSON.stringify(content)}\n</${name}>`;
