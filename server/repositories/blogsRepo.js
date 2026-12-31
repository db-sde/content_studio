import { getDb } from '../db/index.js';
import { withTransaction } from '../db/pgPool.js';
import { DRAFTING_STAGES, MAX_DRAFTING_TRIES } from '../../src/config/blogs.js';

// Automated blogs (migration 026). What a stage means and who may move a blog is in src/config/blogs.js.

// The name a blog's AI calls are logged under (generation_logs.draft_id), next to the pages' own.
export const blogLogId = (id) => `blog_${id}`;

// Who changed a blog last. Without a person it was Content Studio, which writes the drafts.
const EDITOR_NAME = "COALESCE(editor.name, 'Content Studio')";

// The key of a blog's text, in SQL: it's another one as soon as anything changes that the fact check looks at. Links to our
// own pages (isOwnPage in src/config/blogs.js) don't count, nor does what's bold or protected: accepting a link or
// protecting a fact leaves the check as good as it was.
const OWN_LINK = '<a href="https??://(?:[a-z0-9-]+\\.)*degreebaba\\.com(?:[/?#][^"]*)?">(.*?)</a>';
const plainBody = (b) => `regexp_replace(regexp_replace(${b}.body, '</?(?:span|strong|em)[^>]*>', '', 'g'), '${OWN_LINK}', '\\1', 'g')`;
export const textKey = (b) => `md5(jsonb_build_array(${b}.title, ${plainBody(b)}, ${b}.faq, ${b}.seo_title, ${b}.meta_description, ${b}.summary)::text)`;

let listCache = { fingerprint: null, list: null };

// Every blog as the board shows it, without its text, and what its AI calls used per model: { blogs, usage }.
// `usage` says which of it is from `monthStart` on. Polled by every open board, so one small question first: has
// anything changed?
export async function listBlogs(monthStart) {
  const db = await getDb();
  const { rows: [stamp] } = await db.query(`
    SELECT
      (SELECT md5(string_agg(id || ':' || xmin::text, ',' ORDER BY id)) FROM blogs) AS blogs_fp,
      (SELECT md5(string_agg(blog_id || ':' || xmin::text, ',' ORDER BY blog_id)) FROM blog_docs) AS docs_fp,
      (SELECT md5(string_agg(blog_id || ':' || xmin::text, ',' ORDER BY blog_id)) FROM blog_drafting) AS drafting_fp,
      (SELECT md5(string_agg(blog_id || kind || ':' || xmin::text, ',' ORDER BY blog_id, kind)) FROM blog_checks) AS checks_fp,
      (SELECT md5(string_agg(id::text || ':' || name, ',' ORDER BY id)) FROM users) AS users_fp,
      (SELECT max(id) FROM generation_logs) AS newest_ai_call
  `);
  const fingerprint = JSON.stringify([stamp, monthStart]);
  if (listCache.fingerprint === fingerprint) return listCache.list;

  const [{ rows: blogs }, { rows: usage }] = await Promise.all([
    db.query(`
      SELECT b.id, b.stage, COALESCE(NULLIF(b.title, ''), b.topic) AS name, b.updated_at, b.senior_user_id,
        senior.name AS senior_name, ${EDITOR_NAME} AS updated_by_name,
        d.problem AS doc_problem, d.sheet_problem, d.drive_hash IS NOT NULL AS doc_changed, w.doing, w.problem AS draft_problem, w.problem IS NOT NULL AND w.tries >= $1 AS draft_stopped,
        c.checked_at IS NOT NULL AS facts_checked, c.to_look_at AS facts_to_look_at, c.text_key IS DISTINCT FROM ${textKey('b')} AS text_changed
      FROM blogs b LEFT JOIN users editor ON editor.id = b.updated_by_user_id LEFT JOIN users senior ON senior.id = b.senior_user_id
        LEFT JOIN blog_docs d ON d.blog_id = b.id LEFT JOIN blog_drafting w ON w.blog_id = b.id AND b.stage = ANY($2::text[])
        LEFT JOIN blog_checks c ON c.blog_id = b.id AND c.kind = 'facts'
      ORDER BY b.updated_at DESC, b.id DESC
    `, [MAX_DRAFTING_TRIES, DRAFTING_STAGES]),
    db.query(`
      SELECT b.id AS blog_id, g.created_at >= $1 AS this_month, g.model,
        COALESCE(SUM(g.input_tokens), 0)::float8 AS input_tokens, COALESCE(SUM(g.output_tokens), 0)::float8 AS output_tokens,
        COALESCE(SUM(g.cache_read_tokens), 0)::float8 AS cache_read_tokens, COALESCE(SUM(g.cache_write_tokens), 0)::float8 AS cache_write_tokens
      FROM blogs b JOIN generation_logs g ON g.draft_id = 'blog_' || b.id
      GROUP BY 1, 2, 3
    `, [monthStart])
  ]);
  listCache = { fingerprint, list: { blogs, usage } };
  return listCache.list;
}

export async function getBlog(id) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT b.*, ${textKey('b')} AS text_key, senior.name AS senior_name, author.name AS created_by_name, ${EDITOR_NAME} AS updated_by_name
    FROM blogs b JOIN users author ON author.id = b.created_by_user_id LEFT JOIN users editor ON editor.id = b.updated_by_user_id
    LEFT JOIN users senior ON senior.id = b.senior_user_id
    WHERE b.id = $1
  `, [id]);
  return rows[0] || null;
}

// What people wrote when they handed the blog on or sent it back, newest first.
export async function listBlogNotes(id) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT n.id, n.type, n.message, n.created_at, u.name AS by_name
    FROM notifications n JOIN users u ON u.id = n.created_by_user_id
    WHERE n.blog_id = $1 AND btrim(coalesce(n.message, '')) <> ''
    ORDER BY n.id DESC LIMIT 20
  `, [id]);
  return rows;
}

export async function addTopic({ topic, reason, keywords, userId }) {
  const db = await getDb();
  const { rows } = await db.query(`
    INSERT INTO blogs (topic, reason, keywords, created_by_user_id, updated_by_user_id) VALUES ($1, $2, $3::jsonb, $4, $4) RETURNING id
  `, [topic, reason, JSON.stringify(keywords), userId]);
  return rows[0].id;
}

// The columns a person fills in.
export const BLOG_FIELDS = ['topic', 'reason', 'angle', 'keywords', 'title', 'body', 'faq', 'slug', 'seo_title', 'meta_description', 'summary'];
const LISTS = ['keywords', 'faq'];

// Saves `changes` over version `version` of a blog that's still at `stage`. Returns the new version, or null when
// someone else saved or moved it in the meantime: nothing is written then. `client`: the transaction it's part of.
// `userId`: null when it's Content Studio.
export async function saveBlog(id, { version, stage, changes, userId }, client = null) {
  const db = client || await getDb();
  const fields = BLOG_FIELDS.filter(f => f in changes);
  const set = fields.map((f, i) => `${f} = $${i + 5}${LISTS.includes(f) ? '::jsonb' : ''}`);
  const values = fields.map(f => (LISTS.includes(f) ? JSON.stringify(changes[f]) : changes[f]));
  const { rows } = await db.query(`
    UPDATE blogs SET ${[...set, 'version = version + 1', 'updated_by_user_id = $4', 'updated_at = iso_now()'].join(', ')}
    WHERE id = $1 AND version = $2 AND stage = $3
    RETURNING version, updated_at, ${textKey('blogs')} AS text_key
  `, [id, version, stage, userId, ...values]);
  return rows[0] || null;
}

// `slug`, or "slug-2" and so on when another blog has it.
export async function freeSlug(slug, id) {
  if (!slug) return '';
  const db = await getDb();
  const { rows } = await db.query('SELECT slug FROM blogs WHERE id <> $1 AND starts_with(slug, $2)', [id, slug]);
  const taken = new Set(rows.map(row => row.slug));
  let free = slug;
  for (let n = 2; taken.has(free); n++) free = `${slug}-${n}`;
  return free;
}

// Moves a blog to another stage and tells whoever has it next, both or neither. Returns false when someone else
// saved or moved it in the meantime. `whenIdle`: also when Content Studio is working on it. `changes`: what else is
// new in the blog.
export async function moveBlog(id, { version, from, to, userId, seniorId = null, rejectionReason = '', notification = null, whenIdle = false, changes = {} }) {
  return withTransaction(async (client) => {
    const { rows } = await client.query(`
      UPDATE blogs SET stage = $4, senior_user_id = COALESCE($5::int, senior_user_id), rejection_reason = $6,
        version = version + 1, updated_by_user_id = $7, updated_at = iso_now()
      WHERE id = $1 AND version = $2 AND stage = $3
        AND (NOT $8::boolean OR NOT EXISTS (SELECT 1 FROM blog_drafting w WHERE w.blog_id = $1 AND w.busy_until >= iso_now()))
      RETURNING id
    `, [id, version, from, to, seniorId, rejectionReason, userId, whenIdle]);
    if (!rows.length) return false;
    if (Object.keys(changes).length) await saveBlog(id, { version: version + 1, stage: to, changes, userId }, client);
    if (notification) {
      await client.query('INSERT INTO notifications (blog_id, type, message, created_by_user_id, recipient_role) VALUES ($1, $2, $3, $4, $5)',
        [id, notification.type, notification.message, userId, notification.recipientRole]);
    }
    return true;
  });
}
