import Anthropic from '@anthropic-ai/sdk';
import { config, assertAnthropicConfigured } from '../../config.js';

// The ONLY file in this codebase that imports @anthropic-ai/sdk. Business logic (ai/writer.js)
// calls `complete()` and never touches the SDK directly.

let client = null;

function getClient() {
  if (!client) {
    assertAnthropicConfigured();
    client = new Anthropic({ apiKey: config.anthropicApiKey });
  }
  return client;
}

// Tests swap in a fake client so no request can leave the machine (see tests/helpers/env.js).
export function __setClientForTests(fake) {
  client = fake;
}

// Whether Claude, or the way there, is the reason for an error, rather than a fault of ours.
export const isClaudeError = (e) => e instanceof Anthropic.AnthropicError;

// Prompt caching. `cachedPrefix` is the part of the user message that many calls share word for
// word - a page's facts, the same for every field on that page. When it is given, the system prompt
// and the prefix are each marked as a cache breakpoint and `prompt` (this call's own instructions)
// follows uncached, so every call after the first pays a tenth of the input price for all but the
// last ~150 tokens. Anything that varies between calls must stay out of `system` and
// `cachedPrefix`, or nothing is ever read back.
const CACHE_BREAKPOINT = { type: 'ephemeral' };

function requestBody({ system, cachedPrefix, prompt }) {
  if (!cachedPrefix) return { system, messages: [{ role: 'user', content: prompt }] };
  return {
    system: [{ type: 'text', text: system, cache_control: CACHE_BREAKPOINT }],
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: cachedPrefix, cache_control: CACHE_BREAKPOINT },
        { type: 'text', text: prompt }
      ]
    }]
  };
}

// input_tokens is only the uncached remainder; cached input is reported (and billed) separately.
function usageFrom(response) {
  return {
    inputTokens: response.usage?.input_tokens || 0,
    outputTokens: response.usage?.output_tokens || 0,
    cacheReadTokens: response.usage?.cache_read_input_tokens || 0,
    cacheWriteTokens: response.usage?.cache_creation_input_tokens || 0
  };
}

// `effort` (low to max) is how much the newer models think; they don't take a temperature. `maxRetries`: how often the
// SDK may send a failed request again (its default is 2, each with the full `timeoutMs`). `schema`: the answer is JSON
// that follows it. `stream`: for long answers. It comes in while it's written, so that no connection sits idle for
// minutes and gets closed on the way; `timeoutMs` is then for all of it. The answer is the same.
//
// `temperature` is optional. Some newer models accept only their default sampling and answer a
// request that sets it with a 400; then the call is repeated once without it (a refused request isn't
// billed), and later calls to that model leave it out.
const modelsWithoutTemperature = new Set();
const temperatureRefused = (e) => e?.status === 400 && /temperature/i.test(String(e?.message || e?.error?.error?.message || ''));

export async function complete({ system, cachedPrefix = null, prompt, maxTokens = 1024, timeoutMs = 30000, model, temperature, effort, maxRetries, schema, stream = false }) {
  const anthropic = getClient();
  const useModel = model || config.anthropicModel;
  const outputConfig = { ...(effort ? { effort } : {}), ...(schema ? { format: { type: 'json_schema', schema } } : {}) };
  const body = {
    model: useModel, max_tokens: maxTokens, ...requestBody({ system, cachedPrefix, prompt }),
    ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {})
  };
  const options = { timeout: timeoutMs, ...(maxRetries === undefined ? {} : { maxRetries }) };
  const send = (request) => (stream
    ? anthropic.messages.stream(request, { ...options, signal: AbortSignal.timeout(timeoutMs) }).finalMessage()
    : anthropic.messages.create(request, options));
  const withTemperature = temperature !== undefined && !modelsWithoutTemperature.has(useModel);

  let response;
  try {
    response = await send(withTemperature ? { ...body, temperature } : body);
  } catch (e) {
    if (!withTemperature || !temperatureRefused(e)) throw e;
    modelsWithoutTemperature.add(useModel);
    response = await send(body);
  }

  // stopReason 'max_tokens' means the text (if any) was cut off - see writer.generateField.
  const textBlock = response.content.find(block => block.type === 'text');
  return { text: textBlock ? textBlock.text : '', stopReason: response.stop_reason, usage: usageFrom(response) };
}

// Writes the cache for `system` + `cachedPrefix` before several calls that share them start at
// once - a cache entry only becomes readable once a request using it has started responding, so
// parallel calls would otherwise each pay for writing the same entry. max_tokens 0 runs the prompt
// through without generating anything: it returns no content and bills only the cache write.
// Must send the same model and settings as the real calls, or it writes an entry they never read.
export async function warmCache({ system, cachedPrefix, timeoutMs = 30000, model }) {
  const anthropic = getClient();
  const maxTokens = 0;

  const response = await anthropic.messages.create(
    {
      model: model || config.anthropicModel,
      max_tokens: maxTokens,
      ...requestBody({ system, cachedPrefix, prompt: 'warmup' })
    },
    { timeout: timeoutMs }
  );

  return { usage: usageFrom(response) };
}

// ---------------------------------------------------------------- batches
// Many requests handed over together cost half, and are answered within a day (most within the hour).
// (platform.claude.com/docs/en/build-with-claude/batch-processing)

// `requests`: [{ id, model, system, prompt, schema, effort, maxTokens }]. Each is answered with JSON that
// follows its `schema`. Returns the batch's id.
export async function submitBatch(requests, { timeoutMs = 120000 } = {}) {
  const batch = await getClient().messages.batches.create({
    requests: requests.map(({ id, model, system, prompt, schema, effort, maxTokens }) => ({
      custom_id: id,
      params: {
        model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: prompt }],
        output_config: { effort, format: { type: 'json_schema', schema } }
      }
    }))
  }, { timeout: timeoutMs });
  return batch.id;
}

// 'working', 'ended', or 'gone': deleted, made with another account's key, or so old (29 days) that its answers
// aren't kept any more.
export async function batchStatus(batchId, { timeoutMs = 30000 } = {}) {
  try {
    const batch = await getClient().messages.batches.retrieve(batchId, { timeout: timeoutMs });
    if (batch.processing_status !== 'ended') return 'working';
    return batch.results_url ? 'ended' : 'gone';
  } catch (e) {
    if (e.status === 404) return 'gone';
    throw e;
  }
}

// These are about our account or the model's name, so every request gets the same answer.
const ACCOUNT_ERRORS = ['authentication_error', 'permission_error', 'billing_error', 'not_found_error'];

// An ended batch's answers, one at a time and in any order: { id, text, stopReason, usage }, or, when there is
// none (and nothing was billed), { id, error, ourAccount }.
export async function* batchAnswers(batchId, { timeoutMs = 120000 } = {}) {
  const answers = await getClient().messages.batches.results(batchId, { timeout: timeoutMs });
  for await (const { custom_id: id, result } of answers) {
    if (result.type === 'succeeded') {
      const { message } = result;
      yield { id, text: message.content.find(block => block.type === 'text')?.text || '', stopReason: message.stop_reason, usage: usageFrom(message) };
    } else {
      const problem = result.error?.error;
      yield { id, error: problem?.message || `no answer came (${result.type})`, ourAccount: ACCOUNT_ERRORS.includes(problem?.type) };
    }
  }
}
