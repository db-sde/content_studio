// Copyscape (server/integrations/copyscape.js), on this machine. `pages` is what's on the internet: { url, title, has, closed,
// login }. `has`: the passages it has word for word, `closed`: its whole page can't be read, `login`: a login page comes
// instead of it. Its answers look like the real ones (copyscape.com/api-guide.php), and cost the same.
import express from 'express';
import { config } from '../../server/config.js';

const wordsIn = (text) => text.match(/[\p{L}\p{N}]+/gu) || [];
const count = (passages) => passages.reduce((sum, p) => sum + wordsIn(p).length, 0);
const extract = (passages) => passages.map(p => `... ${p} ...`).join(' ');

export function copyscapeAnswer({ t = '', i = '' }, pages) {
  const text = t.replace(/\s+/g, ' ');
  const words = wordsIn(text).length;
  const percent = (passages) => Math.round((count(passages) / words) * 100);
  const ignored = i.split(',').filter(Boolean);
  const found = pages.map(page => ({ ...page, has: page.has.filter(p => text.includes(p)) }))
    .filter(({ url, has }) => has.length && !ignored.some(site => new URL(url).hostname.endsWith(site)));
  const all = [...new Set(found.filter(page => !page.closed && !page.login).flatMap(page => page.has))];
  return {
    querywords: words, cost: (3 + Math.max(0, Math.ceil((words - 200) / 100))) / 100, count: found.length,
    ...(found.length ? { allwordsmatched: count(all), allpercentmatched: percent(all), alltextmatched: extract(all) } : {}),
    result: found.map(({ url, title, has, closed, login }, n) => ({
      index: n + 1, url, title, textsnippet: extract(has), minwordsmatched: count(has), viewurl: 'https://view.copyscape.com/compare/x/1',
      ...(closed && { urlerror: 'Page not found' }),
      ...(login && { urlwords: 46, wordsmatched: 0, percentmatched: 0, textmatched: '... ' }),
      ...(!closed && !login && { urlwords: 900, wordsmatched: count(has), percentmatched: percent(has), textmatched: extract(has) })
    }))
  };
}

export async function startCopyscape() {
  const copyscape = { searches: [], pages: [], failures: [] };
  const app = express();
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.post('/api/', (req, res) => {
    const { u, k, ...params } = req.body;
    if (u !== 'team' || k !== 'test-copyscape-key') return res.json({ error: 'Username or API key not correct' });
    copyscape.searches.push(params);
    // An HTTP status, what it says is wrong, or 'silence' for no answer at all.
    const failure = copyscape.failures.shift();
    if (failure === 'silence') return undefined;
    if (Number.isInteger(failure)) return res.status(failure).end();
    return res.json(failure ? { error: failure } : copyscapeAnswer(params, copyscape.pages));
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  Object.assign(config.copyscape, { username: 'team', apiKey: 'test-copyscape-key', baseUrl: `http://127.0.0.1:${server.address().port}/api/` });
  copyscape.close = () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); };
  return copyscape;
}
