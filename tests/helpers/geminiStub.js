// Gemini's embeddings (server/integrations/geminiEmbeddings.js), on this machine: two texts are alike when they
// share words. And its decisions (geminiDecisions.js): `decide(input)` gives { noul, confidence }.
import assert from 'node:assert/strict';
import express from 'express';
import { config } from '../../server/config.js';

const wordsIn = (text) => text.toLowerCase().match(/[a-z0-9]+/g) || [];

export function embeddingOf(text) {
  const values = new Array(1536).fill(0);
  for (const word of wordsIn(text)) {
    let hash = 7;
    for (const ch of word.replace(/s$/, '')) hash = (hash * 31 + ch.charCodeAt(0)) % 1536;
    values[hash] += 1;
  }
  return values;
}

export async function startGemini() {
  const gemini = { requests: [], failures: [], size: 1536, decisions: [], decide: () => ({ noul: 0.9, confidence: 0.95 }) };
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((req, res) => {
    const decision = req.path === '/decisions';
    if (!decision) assert.equal(`${req.method} ${req.path}`, 'POST /models/gemini-embedding-001:batchEmbedContents');
    (decision ? gemini.decisions : gemini.requests).push(decision ? req.body : req.body.requests);
    if (req.headers['x-goog-api-key'] !== 'test-gemini-key') {
      return res.status(400).json({ error: { code: 400, message: 'API key not valid.', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } });
    }
    const failure = gemini.failures.shift();
    if (failure) return res.status(failure).json({ error: { code: failure, message: 'Try later' } });
    if (decision) return res.json({ answers: { answer: { type: 'noul', ...gemini.decide(req.body.input) } }, usage: { total_input_tokens: 800 } });
    return res.json({ embeddings: req.body.requests.map(r => ({ values: embeddingOf(r.content.parts[0].text).slice(0, gemini.size) })) });
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  config.gemini.baseUrl = `http://127.0.0.1:${server.address().port}`;
  gemini.close = () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); };
  return gemini;
}
