import { getDb } from '../db/index.js';
import { bodyKey, textKey, wordingKey } from './blogsRepo.js';
import { needsLook, repeatOf } from '../../src/config/blogs.js';

// What the checks of a blog found (migration 029), the newest one of each kind: 'facts' (server/ai/blogFactCheck.js),
// 'links' (server/ai/blogLinks.js), 'overlap' (server/ai/blogOverlap.js) and 'copies' (server/ai/blogCopies.js).

const STOPPED = 'The last check was stopped halfway.';
const countToLookAt = ({ claims = [], parts = [] }) => claims.filter(needsLook).length + parts.filter(part => repeatOf(part).look).length;

// Which of a blog's keys says that its text is still the one that was checked: its name in the blog, and in SQL.
const KEYS = { facts: ['text_key', textKey], links: ['text_key', textKey], overlap: ['wording_key', wordingKey], copies: ['body_key', bodyKey] };

// Stores what a check of the blog as it is now found. `client`: the transaction it's part of.
export async function saveCheck(id, kind, result, client) {
  await client.query(`
    INSERT INTO blog_checks (blog_id, kind, result, to_look_at, text_key, checked_at)
    SELECT b.id, $2, $3::jsonb, $4, ${KEYS[kind][1]('b')}, iso_now() FROM blogs b WHERE b.id = $1
    ON CONFLICT (blog_id, kind) DO UPDATE SET result = EXCLUDED.result, to_look_at = EXCLUDED.to_look_at, text_key = EXCLUDED.text_key,
      checked_at = EXCLUDED.checked_at, busy_until = NULL, problem = NULL
  `, [id, kind, JSON.stringify(result), countToLookAt(result)]);
}

// Notes that a check is running, until `until` at the latest. False when one is running already.
export async function startCheck(id, kind, until) {
  const db = await getDb();
  const { rows } = await db.query(`
    INSERT INTO blog_checks AS c (blog_id, kind, busy_until) VALUES ($1, $2, $3)
    ON CONFLICT (blog_id, kind) DO UPDATE SET busy_until = EXCLUDED.busy_until, problem = NULL WHERE c.busy_until IS NULL OR c.busy_until < iso_now()
    RETURNING blog_id
  `, [id, kind, until]);
  return rows.length > 0;
}

// Stores how the check that was started with the same `until` ended: its `result`, for the `blog` as it was
// then, or the `problem`. What an earlier check found stays when this one didn't work.
export async function finishCheck(blog, kind, { until, result = null, problem = null }) {
  const db = await getDb();
  await db.query(`
    UPDATE blog_checks SET busy_until = NULL, problem = $4, result = COALESCE($5::jsonb, result), to_look_at = COALESCE($6::int, to_look_at),
      text_key = CASE WHEN $5::jsonb IS NULL THEN text_key ELSE $7 END, checked_at = CASE WHEN $5::jsonb IS NULL THEN checked_at ELSE iso_now() END
    WHERE blog_id = $1 AND kind = $2 AND busy_until = $3
  `, [blog.id, kind, until, problem, result && JSON.stringify(result), result && countToLookAt(result), blog[KEYS[kind][0]]]);
}

// { running, problem, checkedAt, textKey, result }: `result` is null until a check worked, `textKey` says for which text it
// is. Null when the blog was never checked.
export async function getCheck(id, kind) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT COALESCE(busy_until >= iso_now(), false) AS running, CASE WHEN busy_until < iso_now() THEN $3 ELSE problem END AS problem,
      checked_at AS "checkedAt", text_key AS "textKey", result
    FROM blog_checks WHERE blog_id = $1 AND kind = $2
  `, [id, kind, STOPPED]);
  return rows[0] || null;
}
