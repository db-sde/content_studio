// Google's decision model: a yes or no question about a text, answered with how likely the yes is. It gives no reason.
// (aistudio.google.com/docs/decisions-api)
import { config } from '../config.js';
import { GeminiError, explain, patiently } from './geminiEmbeddings.js';

export const DECISION_MODEL = 'gemini-decision-2';

async function request(input, question, { yes, no }) {
  let res, body;
  try {
    res = await fetch(`${config.gemini.baseUrl}/decisions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.gemini.apiKey },
      body: JSON.stringify({
        model: DECISION_MODEL, input,
        questions: { answer: { type: 'noul', instructions: question, criteria: { true_description: yes, false_description: no } } }
      }),
      signal: AbortSignal.timeout(config.limits.geminiTimeoutMs)
    });
    if (res.ok) body = await res.json();
  } catch (e) {
    throw new GeminiError(e.name === 'TimeoutError' ? 'Gemini didn\'t answer in time.' : `Gemini couldn't be reached (${e.message}).`, 'unavailable');
  }
  if (!res.ok) throw await explain(res);
  const { noul: probability, confidence } = body.answers?.answer || {};
  if (!(probability >= 0 && probability <= 1)) throw new GeminiError('The decision model\'s answer isn\'t as expected.', 'refused');
  return {
    probability, confidence: confidence >= 0 && confidence <= 1 ? confidence : Math.max(probability, 1 - probability),
    inputTokens: body.usage?.total_input_tokens ?? Math.ceil((input.length + question.length + yes.length + no.length) / 4)
  };
}

// `yes` and `no`: what each answer means. Returns { probability, confidence, inputTokens }, both 0 to 1: how likely the yes is, and
// how sure the model is of its answer.
export async function decide(input, question, { yes, no }) {
  if (!config.gemini.apiKey) throw new GeminiError('GEMINI_API_KEY is not set on the server.', 'key');
  return patiently(() => request(input, question, { yes, no }));
}
