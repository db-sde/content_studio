import { getDb } from '../db/index.js';
import { withTransaction } from '../db/pgPool.js';
import { blogLogId } from './blogsRepo.js';

// What people changed in the wording of the blogs that Content Studio wrote (migration 034). Once a style version was turned on
// after an edit was looked at, it has that `version_id` and no longer counts as a new one (blogStyleRulesRepo.js).

// The sections that Claude wrote for a blog, as it answered: the draft's, and those a person had it write again.
export async function listWrittenSections(blogId) {
  const db = await getDb();
  const { rows } = await db.query("SELECT output FROM generation_logs WHERE draft_id = $1 AND field_key = 'section' ORDER BY id", [blogLogId(blogId)]);
  return rows.map(row => row.output);
}

// Stores a blog's edits (editsIn in server/blogStyle/compare.js) in place of its earlier ones. One that's there again stays the
// one it was: with its id, left out if the Admin left it out, and not new again if a style version has learned from it.
export async function replaceStyleEdits(blogId, edits, userId) {
  await withTransaction(async (client) => {
    await client.query('SELECT 1 FROM blogs WHERE id = $1 FOR UPDATE', [blogId]);
    const { rows: earlier } = await client.query('DELETE FROM blog_style_edits WHERE blog_id = $1 RETURNING id, before_text, after_text, left_out, version_id', [blogId]);
    const rows = edits.map((edit, position) => {
      const i = earlier.findIndex(e => e.before_text === edit.before && e.after_text === edit.after);
      const { id, left_out = false, version_id } = i < 0 ? {} : earlier.splice(i, 1)[0];
      return { id, position, part: edit.part, before_text: edit.before, after_text: edit.after, only_facts: edit.onlyFacts, left_out, version_id };
    });
    await client.query(`
      INSERT INTO blog_style_edits (id, blog_id, user_id, position, part, before_text, after_text, only_facts, left_out, version_id)
      SELECT COALESCE(e.id, nextval('blog_style_edits_id_seq')), $1, $2, e.position, e.part, e.before_text, e.after_text, e.only_facts, e.left_out, e.version_id
      FROM jsonb_to_recordset($3::jsonb)
        AS e(id int, position int, part text, before_text text, after_text text, only_facts boolean, left_out boolean, version_id int)
    `, [blogId, userId, JSON.stringify(rows)]);
  });
}

const MOST = 200; // on one page

// The new examples, the newest blog's first: [{ id, blogId, title, part, before, after, leftOut, by, at }].
export async function listStyleExamples() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT e.id, e.blog_id AS "blogId", COALESCE(NULLIF(b.title, ''), b.topic) AS title, e.part, e.before_text AS before, e.after_text AS after,
      e.left_out AS "leftOut", u.name AS by, e.created_at AS at
    FROM blog_style_edits e JOIN blogs b ON b.id = e.blog_id JOIN users u ON u.id = e.user_id
    WHERE NOT e.only_facts AND e.version_id IS NULL
    ORDER BY e.created_at DESC, e.blog_id DESC, e.position LIMIT ${MOST}
  `);
  return rows;
}

// How many new ones there are in all: { examples, leftOut, blogs, factFixes }. `examples` and the `blogs` they're from: without the
// ones left out.
export async function countStyleEdits() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT count(*) FILTER (WHERE NOT only_facts AND NOT left_out)::int AS examples, count(*) FILTER (WHERE left_out)::int AS "leftOut",
      count(DISTINCT blog_id) FILTER (WHERE NOT only_facts AND NOT left_out)::int AS blogs, count(*) FILTER (WHERE only_facts)::int AS "factFixes"
    FROM blog_style_edits WHERE version_id IS NULL
  `);
  return rows[0];
}

// False when the example isn't there any more.
export async function setExampleLeftOut(id, leftOut) {
  const db = await getDb();
  const { rows } = await db.query('UPDATE blog_style_edits SET left_out = $2 WHERE id = $1 AND NOT only_facts AND version_id IS NULL RETURNING id', [id, leftOut]);
  return rows.length > 0;
}
