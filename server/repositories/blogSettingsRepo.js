import { getDb } from '../db/index.js';

// What the Admin set for the automated blogs (migration 032), in its one row.

// { rule, limit, updatedAt, updatedBy }, both about Copyscape: how often it's used (COPYSCAPE_RULES in src/config/blogs.js),
// and above how many percent of copied text a blog is marked. The last two are null while nobody has changed anything.
export async function getBlogSettings() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT s.copyscape_rule AS rule, s.copyscape_limit AS limit, s.updated_at AS "updatedAt", u.name AS "updatedBy"
    FROM blog_settings s LEFT JOIN users u ON u.id = s.updated_by_user_id
  `);
  return rows[0];
}

export async function saveBlogSettings({ rule, limit, userId }) {
  const db = await getDb();
  await db.query('UPDATE blog_settings SET copyscape_rule = $1, copyscape_limit = $2, updated_by_user_id = $3, updated_at = iso_now()', [rule, limit, userId]);
}

// What Copyscape found so far in the drafts that Content Studio had it check by itself: { firstAt, lastAt, checked, over,
// passedOver }. `firstAt`: when the first one was checked. `over`: how many had more copied text than `limit`. `lastAt`: when
// a draft was last picked for it, and `passedOver`: how many weren't since then. The steps of the drafts say so
// (blogDrafting/steps.js): unlike blog_checks, they keep the first result when a person has the blog checked again.
export async function getCopyscapeHistory(limit) {
  const db = await getDb();
  const { rows } = await db.query(`
    WITH picks AS (
      SELECT finished_at, result->>'check' = 'true' AS picked FROM blog_drafting_steps WHERE step = 'pick'
    ), last_pick AS (
      SELECT max(finished_at) AS at FROM picks WHERE picked
    ), searches AS (
      SELECT min(finished_at) AS first_at, count(*)::int AS times, count(*) FILTER (WHERE (result->>'percent')::numeric > $1)::int AS too_much
      FROM blog_drafting_steps WHERE step = 'copies'
    )
    SELECT s.first_at AS "firstAt", l.at AS "lastAt", s.times AS checked, s.too_much AS over,
      (SELECT count(*)::int FROM picks WHERE NOT picked AND finished_at >= COALESCE(l.at, '')) AS "passedOver"
    FROM searches s CROSS JOIN last_pick l
  `, [limit]);
  return rows[0];
}
