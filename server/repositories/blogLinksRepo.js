import { getDb } from '../db/index.js';
import { LIVE_PAGE } from './kbRepo.js';
import { getCheck } from './blogChecksRepo.js';
import { addressKey } from '../../src/config/blogs.js';

// The links to our own pages that are suggested for a blog: its check 'links' (server/ai/blogLinks.js), and the ones a
// person dropped (migration 030).

// Like getCheck, and each suggested link also says how it is now: `dropped`, and `live`, whether its page still is.
export async function getLinks(id) {
  const check = await getCheck(id, 'links');
  if (!check?.result?.links.length) return check;
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT u.url, EXISTS (SELECT 1 FROM kb_pages p WHERE p.wp_url = u.url AND ${LIVE_PAGE}) AS live,
      EXISTS (SELECT 1 FROM blog_dropped_links d WHERE d.blog_id = $1 AND d.url = u.url) AS dropped
    FROM unnest($2::text[]) AS u(url)
  `, [id, check.result.links.map(link => link.url)]);
  const now = new Map(rows.map(({ url, ...state }) => [url, state]));
  return { ...check, result: { ...check.result, links: check.result.links.map(link => ({ ...link, ...now.get(link.url) })) } };
}

// Which of these addresses are live pages of ours, by what we know of the website: [{ url, live }], each address once. One
// that isn't may still be there: the knowledge base only has the pages that Content Studio or the team's Drive folder made.
export async function checkOwnPages(urls) {
  const asked = [...new Map(urls.map(url => [addressKey(url.split('#')[0]), url])).entries()];
  if (!asked.length) return [];
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT DISTINCT rtrim(p.wp_url, '/') AS key FROM kb_pages p WHERE rtrim(p.wp_url, '/') = ANY($1::text[]) AND ${LIVE_PAGE}
  `, [asked.map(([key]) => key)]);
  const live = new Set(rows.map(row => row.key));
  return asked.map(([key, url]) => ({ url, live: live.has(key) }));
}

// Drops a suggested link, or takes that back.
export async function setLinkDropped(id, url, dropped) {
  const db = await getDb();
  if (dropped) await db.query('INSERT INTO blog_dropped_links (blog_id, url) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, url]);
  else await db.query('DELETE FROM blog_dropped_links WHERE blog_id = $1 AND url = $2', [id, url]);
}
