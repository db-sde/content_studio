// DataForSEO (server/integrations/dataForSeo.js), on this machine. `google(keyword)` gives what Google shows: { results: [url],
// ask: [question], hidden: [url] } or null for nothing, and `page(url)` what's on a page: { headings: [], words: n }, or null when it
// can't be read. For a keyword in `broken`, Google gives an error. An address is a link of Google's when the request doesn't ask to look it up; the `hidden` ones always are.
// Its answers look like the ones in docs.dataforseo.com/v3.
import express from 'express';
import { config } from '../../server/config.js';

const PRICES = { search: 0.004, page: 0.00015 };
const text = (n) => new Array(n).fill('word').join(' ');

export async function startDataForSeo() {
  const seo = { searches: [], pages: [], failures: [], broken: [], google: () => null, page: () => null };
  const app = express();
  app.use(express.json());
  const answer = (code, message, result, cost) => ({
    version: '0.1', status_code: 20000, status_message: 'Ok.', cost, tasks_count: 1, tasks_error: code === 20000 ? 0 : 1,
    tasks: [{ id: 'x', status_code: code, status_message: message, cost, result_count: result ? 1 : 0, result: result && [result] }]
  });
  app.use((req, res) => {
    const [login, password] = Buffer.from((req.headers.authorization || '').replace('Basic ', ''), 'base64').toString().split(':');
    if (login !== 'team@example.test' || password !== 'test-dataforseo-password') {
      return res.status(401).json({ status_code: 40100, status_message: 'You are not authorized.', cost: 0, tasks: null });
    }
    const isSearch = req.path === '/serp/google/organic/live/advanced';
    if (req.method !== 'POST' || (!isSearch && req.path !== '/on_page/content_parsing/live') || req.body.length !== 1) return res.status(404).end();
    const [task] = req.body;
    seo[isSearch ? 'searches' : 'pages'].push(task);
    // [HTTP status, its own code]: for the whole request, or with 200 for the task in it.
    const failure = seo.failures.shift();
    if (failure) {
      const [status, code] = failure;
      return res.status(status).json(status === 200 ? answer(code, 'Something is wrong.', null, 0) : { status_code: code, status_message: 'Something is wrong.', cost: 0, tasks: null });
    }
    if (isSearch) {
      if (seo.broken.includes(task.keyword)) return res.json(answer(40101, 'Internal SE Server Error.', null, 0));
      const found = seo.google(task.keyword);
      if (!found) return res.json(answer(40102, 'No Search Results.', null, PRICES.search));
      const shown = (url) => (task.resolve_goto_urls === true && !found.hidden?.includes(url) ? url : `https://www.google.com/goto?url=${Buffer.from(url).toString('base64url')}`);
      const items = [
        { type: 'paid', rank_group: 1, rank_absolute: 1, title: 'An ad', url: 'https://ad.example.test/' },
        ...found.results.map((url, i) => ({ type: 'organic', rank_group: i + 1, rank_absolute: i + 2, domain: new URL(shown(url)).hostname, title: `Page ${i + 1} on ${task.keyword}`, url: shown(url), breadcrumb: `${new URL(url).origin} › mba`, description: 'What it says.' })),
        ...(found.ask ? [{ type: 'people_also_ask', items: found.ask.map(title => ({ type: 'people_also_ask_element', title, expanded_element: [] })) }] : [])
      ];
      return res.json(answer(20000, 'Ok.', { keyword: task.keyword, items_count: items.length, items }, PRICES.search));
    }
    const page = seo.page(task.url);
    if (!page) return res.json(answer(20000, 'Ok.', { items: [{ type: 'content_parsing_element', status_code: 403, page_content: null }] }, PRICES.page));
    return res.json(answer(20000, 'Ok.', {
      items: [{
        type: 'content_parsing_element', status_code: 200,
        page_content: {
          header: { primary_content: [{ text: text(5000) }] },
          main_topic: page.headings.map((title, i) => ({ h_title: title, level: i ? 2 : 1, primary_content: i ? [] : [{ text: text(page.words) }] })), secondary_topic: null
        }
      }]
    }, PRICES.page));
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  Object.assign(config.dataForSeo, { login: 'team@example.test', password: 'test-dataforseo-password', baseUrl: `http://127.0.0.1:${server.address().port}` });
  seo.close = () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); };
  return seo;
}
