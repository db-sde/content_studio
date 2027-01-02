// What other websites say about a blog's topic, for what our own pages leave open: reads the pages that Google shows for its
// keywords, and official ones that it's asked for apart, then has Claude list their facts (ai/blogWebFacts.js). Nobody can vouch for
// what's on a website, so a fact only counts when an official one says it, or at least two others do.
import { listWebFacts } from '../ai/blogWebFacts.js';
import { isGoogleLink, readPage, searchGoogle } from '../integrations/dataForSeo.js';
import { addressKey, isOwnPage } from '../../src/config/blogs.js';
import { siteName } from '../../src/config/topics.js';
import { countingCosts, keywordsToSearch } from './google.js';

// Governments, their offices, and universities. Nobody else can get a name that ends like this. A university whose own website
// ends in ".com" counts as any other: a seller of courses can have such a name, too.
const OFFICIAL = ['gov.in', 'nic.in', 'ac.in', 'edu.in'];
const isOfficial = (site) => OFFICIAL.some(end => site.endsWith(`.${end}`)) || /\.(?:gov|edu)$/.test(site);

// Anyone can write there, so it's no source.
const ANYONES = ['quora.com', 'reddit.com', 'youtube.com', 'facebook.com', 'instagram.com', 'linkedin.com', 'twitter.com', 'x.com', 'threads.net', 'pinterest.com', 'medium.com', 'scribd.com', 'slideshare.net', 't.me'];

// Two addresses under one name are one website: "online.site.edu.in" and "www.site.edu.in" are both "site.edu.in".
export function websiteOf(site) {
  const parts = site.split('.');
  return parts.slice(/^(?:ac|co|com|edu|gov|net|nic|org|res)$/.test(parts.at(-2)) && parts.at(-1).length === 2 ? -3 : -2).join('.');
}

const OFFICIAL_PAGES = 6;
const OTHER_PAGES = 9;
const PAGES_PER_WEBSITE = 2;
const PAGE_CHARS = 12000; // about 2,000 words
const PAGES_AT_ONCE = 5;

// Which of Google's results to read, the official ones first: [{ title, url, site, website, official, description }]. `results` has
// those of the primary keyword before the others'.
export function pagesToRead(results) {
  const seen = new Set();
  const perWebsite = new Map();
  const pages = results.filter(({ url }) => !isGoogleLink(url) && !isOwnPage(url) && !seen.has(addressKey(url)) && seen.add(addressKey(url)))
    .map(({ title, url, description = '' }) => ({ title, url, description, site: siteName(url) }))
    .filter(({ site }) => site && !ANYONES.includes(websiteOf(site)))
    .map(page => ({ ...page, website: websiteOf(page.site), official: isOfficial(page.site) }))
    .filter(({ website }) => {
      perWebsite.set(website, (perWebsite.get(website) || 0) + 1);
      return perWebsite.get(website) <= PAGES_PER_WEBSITE;
    });
  return [...pages.filter(p => p.official).slice(0, OFFICIAL_PAGES), ...pages.filter(p => !p.official).slice(0, OTHER_PAGES)];
}

// `google`: what lookAtGoogle found. `facts`: what our own pages have already, as Claude gets it. `note`: what a Senior wants changed.
// Returns { facts, read }, as plain data: it's stored with the draft. facts: [{ about, says, official, sources: [{ title, site, url,
// quote, official }] }], the most useful first. `read`: how many pages had something to read. Their text isn't kept.
export async function lookAtWeb({ blog, google, facts, note = '' }) {
  const [primary] = keywordsToSearch(blog);
  const pages = await countingCosts({ blog, part: 'web_pages', prompt: primary }, async (askFor) => {
    // Without them there are still the pages that Google showed before.
    const [official] = await askFor([primary], keyword => searchGoogle(keyword, { onlyOn: OFFICIAL }).catch((e) => {
      if (e.kind !== 'unavailable') throw e;
      console.warn(`[blogs] blog ${blog.id}: official websites weren't searched. ${e.message}`);
      return { results: [], costUsd: 0 };
    }), 1);
    const toRead = pagesToRead([...official.results, ...google.searches.flatMap(search => search.results)]);
    // Notices of the authorities are often PDFs, which can't be read: then there's what Google shows of them.
    const isPdf = (url) => /\.pdf(?:[?#]|$)/i.test(url);
    const read = await askFor(toRead, async ({ url }) => (isPdf(url) ? { text: '', costUsd: 0 } : readPage(url)), PAGES_AT_ONCE);
    return toRead.map(({ description, ...page }, i) => ({ ...page, text: (read[i].text || (page.official ? description : '')).slice(0, PAGE_CHARS) }));
  });
  const readable = pages.filter(page => page.text);
  return { facts: readable.length ? await listWebFacts({ blog, note, questions: google.questions, ownFacts: facts, pages: readable }) : [], read: readable.length };
}
