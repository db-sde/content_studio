import { getDb } from '../db/index.js';
import { withTransaction } from '../db/pgPool.js';
import { DRAFTING_STAGES, MAX_DRAFTING_TRIES } from '../../src/config/blogs.js';
import { saveCheck } from './blogChecksRepo.js';
import { saveBlog } from './blogsRepo.js';

// How far Content Studio is with a blog's draft (migration 028). The job at Google writes this
// (server/blogDrafting/run.js); the app shows it. A run has a blog for itself while `busy_run` is its own id: every
// write here asks for that, so a run that lost the blog can't change anything any more.

const IS_FREE = '(w.busy_until IS NULL OR w.busy_until < iso_now())';

// The blogs there's something to do for, the ones already started first.
export async function listBlogsToDraft() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT b.id FROM blogs b LEFT JOIN blog_drafting w ON w.blog_id = b.id
    WHERE b.stage = ANY($1::text[]) AND ${IS_FREE} AND COALESCE(w.tries, 0) < $2
    ORDER BY b.stage = 'topic_approved', b.updated_at, b.id
  `, [['topic_approved', ...DRAFTING_STAGES], MAX_DRAFTING_TRIES]);
  return rows.map(row => row.id);
}

// Takes a blog on until `until`, for the run `run`: { blog, round, done }, `done` being what each finished step gave.
// An approved topic is being drafted from now on. Null when there's nothing to do for it, or another run has it.
export async function claimBlogToDraft(id, { run, until }) {
  return withTransaction(async (client) => {
    const { rows: [blog] } = await client.query('SELECT * FROM blogs WHERE id = $1 AND stage = ANY($2::text[]) FOR UPDATE', [id, ['topic_approved', ...DRAFTING_STAGES]]);
    if (!blog) return null;
    const { rows: [work] } = await client.query(`
      INSERT INTO blog_drafting AS w (blog_id, tries, busy_run, busy_until) VALUES ($1, 1, $2, $3)
      ON CONFLICT (blog_id) DO UPDATE SET tries = w.tries + 1, problem = NULL, busy_run = EXCLUDED.busy_run, busy_until = EXCLUDED.busy_until
      WHERE ${IS_FREE} AND w.tries < $4
      RETURNING round
    `, [id, run, until, MAX_DRAFTING_TRIES]);
    if (!work) return null;
    if (blog.stage === 'topic_approved') {
      const { rows: [moved] } = await client.query(`
        UPDATE blogs SET stage = 'drafting', version = version + 1, updated_by_user_id = NULL, updated_at = iso_now() WHERE id = $1 RETURNING stage, version
      `, [id]);
      Object.assign(blog, moved);
    }
    const { rows: steps } = await client.query('SELECT step, result FROM blog_drafting_steps WHERE blog_id = $1 AND round = $2', [id, work.round]);
    return { blog, round: work.round, done: Object.fromEntries(steps.map(s => [s.step, s.result])) };
  });
}

// Says what's being done now, and keeps the blog for longer. False when this run doesn't have it any more.
export async function startStep(id, { run, doing, until }) {
  const db = await getDb();
  const { rows } = await db.query('UPDATE blog_drafting SET doing = $3, busy_until = $4 WHERE blog_id = $1 AND busy_run = $2 RETURNING blog_id', [id, run, doing, until]);
  return rows.length > 0;
}

// Stores what a step gave. The tries start again: the blog got further. False when this run doesn't have it any more.
export async function finishStep(id, { run, round, step, result }) {
  return withTransaction(async (client) => {
    const { rows } = await client.query('UPDATE blog_drafting SET tries = 1 WHERE blog_id = $1 AND busy_run = $2 RETURNING blog_id', [id, run]);
    if (!rows.length) return false;
    await client.query('INSERT INTO blog_drafting_steps (blog_id, round, step, result) VALUES ($1, $2, $3, $4::jsonb)', [id, round, step, JSON.stringify(result)]);
    return true;
  });
}

// Puts `changes` in the blog and moves it on, with what its checks found (`checks`: { kind: result }), all or nothing. Returns the blog's new version, or null when this run
// doesn't have it any more or someone moved it.
export async function finishStage(id, { run, version, from, to, changes, checks = {} }) {
  return withTransaction(async (client) => {
    // The blog first, as in claimBlogToDraft: two transactions that lock in a different order can block each other.
    await client.query('SELECT 1 FROM blogs WHERE id = $1 FOR UPDATE', [id]);
    const { rows } = await client.query('SELECT 1 FROM blog_drafting WHERE blog_id = $1 AND busy_run = $2 FOR UPDATE', [id, run]);
    if (!rows.length) return null;
    const saved = await saveBlog(id, { version, stage: from, changes, userId: null }, client);
    if (!saved) return null;
    await client.query('UPDATE blogs SET stage = $2 WHERE id = $1', [id, to]);
    for (const [kind, result] of Object.entries(checks)) await saveCheck(id, kind, result, client);
    return saved.version;
  });
}

// Gives the blog back. `problem`: why it stopped, if it did. `counts`: whether this was a try that didn't work.
export async function giveBack(id, { run, problem = null, counts = false }) {
  const db = await getDb();
  await db.query(`
    UPDATE blog_drafting SET busy_run = NULL, busy_until = NULL, doing = '', problem = $3, tries = CASE WHEN $4::boolean THEN tries ELSE 0 END
    WHERE blog_id = $1 AND busy_run = $2
  `, [id, run, problem, counts]);
}

// Runs that were stopped from outside (out of memory, say) can't say so themselves. After a few in a row the blog waits
// for a person, with this problem.
export async function saveStoppedProblem(problem) {
  const db = await getDb();
  await db.query(`
    UPDATE blog_drafting w SET busy_run = NULL, busy_until = NULL, doing = '', problem = $1
    FROM blogs b WHERE b.id = w.blog_id AND b.stage = ANY($2::text[]) AND w.problem IS NULL AND w.tries >= $3 AND ${IS_FREE}
  `, [problem, DRAFTING_STAGES, MAX_DRAFTING_TRIES]);
}

// ---------------------------------------------------------------- written again

// Has Content Studio write a blog again. The blog as it was is kept, as the first step of the new draft: { note, by,
// title, body, ... }. `note`: what should change. Returns 'sent', or why not: 'doc' (someone changed its Google Doc, and
// that isn't pulled in yet) or 'blog' (someone saved or moved it in the meantime).
export async function sendBackToDrafting(id, { version, note, by, userId }) {
  return withTransaction(async (client) => {
    const { rows: changedDocs } = await client.query('SELECT 1 FROM blog_docs WHERE blog_id = $1 AND drive_hash IS NOT NULL', [id]);
    if (changedDocs.length) return 'doc';
    const { rows: [blog] } = await client.query(`
      UPDATE blogs SET stage = 'drafting', version = version + 1, updated_by_user_id = $3, updated_at = iso_now()
      WHERE id = $1 AND version = $2 AND stage = 'senior_review'
      RETURNING title, body, faq, slug, seo_title, meta_description, summary
    `, [id, version, userId]);
    if (!blog) return 'blog';
    const { rows: [{ round }] } = await client.query(`
      INSERT INTO blog_drafting AS w (blog_id) VALUES ($1)
      ON CONFLICT (blog_id) DO UPDATE SET round = w.round + 1, tries = 0, problem = NULL, doing = '', busy_run = NULL, busy_until = NULL, started_at = iso_now()
      RETURNING round
    `, [id]);
    await client.query("INSERT INTO blog_drafting_steps (blog_id, round, step, result) VALUES ($1, $2, 'before', $3::jsonb)", [id, round, JSON.stringify({ note, by, ...blog })]);
    return 'sent';
  });
}

// The blog as it was before Content Studio wrote it again, with `at`: when that was asked for. Null when it wasn't.
export async function getTextBefore(id) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT s.result, s.finished_at FROM blog_drafting w JOIN blog_drafting_steps s ON s.blog_id = w.blog_id AND s.round = w.round AND s.step = 'before'
    WHERE w.blog_id = $1
  `, [id]);
  return rows.length ? { ...rows[0].result, at: rows[0].finished_at } : null;
}

// What each finished step of a blog's draft gave, by its name. `names`: only these steps.
export async function getFinishedSteps(id, names = null) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT s.step, s.result FROM blog_drafting w JOIN blog_drafting_steps s ON s.blog_id = w.blog_id AND s.round = w.round
    WHERE w.blog_id = $1 AND ($2::text[] IS NULL OR s.step = ANY($2))
  `, [id, names]);
  return Object.fromEntries(rows.map(row => [row.step, row.result]));
}

// ---------------------------------------------------------------- for the screens

// How it goes with a blog that Content Studio has: { stage, doing, problem, stopped }. `stopped`: it waits for a person.
// `doing` is '' while no run has it. Null when a person has the blog.
export async function getDrafting(id) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT b.stage, CASE WHEN w.busy_until >= iso_now() THEN w.doing ELSE '' END AS doing, w.problem, w.problem IS NOT NULL AND w.tries >= $2 AS stopped
    FROM blogs b LEFT JOIN blog_drafting w ON w.blog_id = b.id WHERE b.id = $1 AND b.stage = ANY($3::text[])
  `, [id, MAX_DRAFTING_TRIES, DRAFTING_STAGES]);
  return rows[0] || null;
}

// "Try again": the next run takes the blog on. False when there's nothing that stopped.
export async function tryDraftingAgain(id) {
  const db = await getDb();
  const { rows } = await db.query(`
    UPDATE blog_drafting w SET problem = NULL, tries = 0
    FROM blogs b WHERE w.blog_id = $1 AND b.id = w.blog_id AND b.stage = ANY($2::text[]) AND w.problem IS NOT NULL RETURNING w.blog_id
  `, [id, DRAFTING_STAGES]);
  return rows.length > 0;
}
