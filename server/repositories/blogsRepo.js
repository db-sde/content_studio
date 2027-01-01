import { getDb } from '../db/index.js';
import { withTransaction } from '../db/pgPool.js';
import { postStatus } from './blogWordpressRepo.js';
import { DRAFTING_STAGES, MAX_DRAFTING_TRIES, isInWordPress } from '../../src/config/blogs.js';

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
// The same for the comparison with our own pages, which only looks at the text and the FAQ: the title and the SEO details
// are often filled in after it.
export const wordingKey = (b) => `md5(jsonb_build_array(${plainBody(b)}, ${b}.faq)::text)`;
// And for the search on other websites, which gets the text only.
export const bodyKey = (b) => `md5(${plainBody(b)})`;
const allKeys = (b) => `${textKey(b)} AS text_key, ${wordingKey(b)} AS wording_key, ${bodyKey(b)} AS body_key`;

// The start of this month in India, as the database writes times.
function startOfMonth(now = new Date()) {
  const inIndia = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const start = Date.UTC(inIndia.getUTCFullYear(), inIndia.getUTCMonth(), 1) - 5.5 * 60 * 60 * 1000;
  return new Date(start).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

let listCache = { fingerprint: null, list: null };

// Every blog as the board shows it, without its text, what its AI calls used per model, how many went live this month, and how
// many topics Content Studio found that wait for approval: { blogs, usage, publishedThisMonth, foundTopics }. Those topics aren't
// blogs on the board before they're approved: they have a list of their own (blogTopicsRepo.js). Their searches' usage has no blog_id.
// `usage` says which of it is from this month. Polled by every open board, so one small question first: has
// anything changed? The same answer is the same object.
export async function listBlogs() {
  const db = await getDb();
  const monthStart = startOfMonth();
  const { rows: [stamp] } = await db.query(`
    SELECT
      (SELECT md5(string_agg(id || ':' || xmin::text, ',' ORDER BY id)) FROM blogs) AS blogs_fp,
      (SELECT md5(string_agg(blog_id || ':' || xmin::text, ',' ORDER BY blog_id)) FROM blog_docs) AS docs_fp,
      (SELECT md5(string_agg(blog_id || ':' || xmin::text, ',' ORDER BY blog_id)) FROM blog_wordpress) AS posts_fp,
      (SELECT md5(string_agg(blog_id || ':' || xmin::text, ',' ORDER BY blog_id)) FROM blog_drafting) AS drafting_fp,
      (SELECT md5(string_agg(blog_id || kind || ':' || xmin::text, ',' ORDER BY blog_id, kind)) FROM blog_checks) AS checks_fp,
      (SELECT md5(string_agg(id::text || ':' || name, ',' ORDER BY id)) FROM users) AS users_fp,
      (SELECT xmin::text FROM blog_settings) AS settings_fp,
      (SELECT count(*)::int FROM blog_topics t JOIN blogs b ON b.id = t.blog_id WHERE t.search_id IS NOT NULL AND b.stage = 'topic_suggested' AND t.finished_at IS NOT NULL) AS found_topics,
      (SELECT max(id) FROM generation_logs) AS newest_ai_call
  `);
  const fingerprint = JSON.stringify([stamp, monthStart]);
  if (listCache.fingerprint === fingerprint) return listCache.list;

  const [{ rows: blogs }, { rows: usage }] = await Promise.all([
    db.query(`
      SELECT b.id, b.stage, COALESCE(NULLIF(b.title, ''), b.topic) AS name, b.updated_at, b.senior_user_id,
        senior.name AS senior_name, ${EDITOR_NAME} AS updated_by_name,
        d.problem AS doc_problem, d.sheet_problem, d.drive_hash IS NOT NULL AS doc_changed, w.doing, w.problem AS draft_problem, w.problem IS NOT NULL AND w.tries >= $1 AS draft_stopped,
        c.checked_at IS NOT NULL AS facts_checked, c.to_look_at AS facts_to_look_at, c.text_key IS DISTINCT FROM ${textKey('b')} AS text_changed,
        CASE WHEN o.to_look_at > 0 THEN CASE WHEN o.text_key = ${wordingKey('b')} THEN o.to_look_at ELSE 0 END ELSE 0 END AS parts_repeated,
        p.percent AS copied_percent, p.percent > s.copyscape_limit AS copied_over, CASE WHEN p.percent IS NOT NULL THEN p.text_key IS DISTINCT FROM ${bodyKey('b')} END AS copied_changed,
        to_jsonb(x) AS post
      FROM blogs b LEFT JOIN users editor ON editor.id = b.updated_by_user_id LEFT JOIN users senior ON senior.id = b.senior_user_id
        LEFT JOIN blog_docs d ON d.blog_id = b.id LEFT JOIN blog_drafting w ON w.blog_id = b.id AND b.stage = ANY($2::text[])
        LEFT JOIN blog_checks c ON c.blog_id = b.id AND c.kind = 'facts' LEFT JOIN blog_checks o ON o.blog_id = b.id AND o.kind = 'overlap'
        LEFT JOIN (SELECT blog_id, text_key, (result->>'percent')::float8 AS percent FROM blog_checks WHERE kind = 'copies') p ON p.blog_id = b.id
        LEFT JOIN blog_wordpress x ON x.blog_id = b.id AND b.stage IN ('wp_draft', 'published')
        CROSS JOIN blog_settings s
      WHERE NOT (b.stage = 'topic_suggested' AND b.created_by_user_id IS NULL)
      ORDER BY b.updated_at DESC, b.id DESC
    `, [MAX_DRAFTING_TRIES, DRAFTING_STAGES]),
    db.query(`
      SELECT b.id AS blog_id, g.created_at >= $1 AS this_month, g.model,
        COALESCE(SUM(g.input_tokens), 0)::float8 AS input_tokens, COALESCE(SUM(g.output_tokens), 0)::float8 AS output_tokens,
        COALESCE(SUM(g.cache_read_tokens), 0)::float8 AS cache_read_tokens, COALESCE(SUM(g.cache_write_tokens), 0)::float8 AS cache_write_tokens
      FROM (SELECT id, 'blog_' || id AS log_id FROM blogs UNION ALL SELECT NULL, 'topics_' || id FROM blog_topic_searches) b
        JOIN generation_logs g ON g.draft_id = b.log_id
      GROUP BY 1, 2, 3
    `, [monthStart])
  ]);
  const publishedThisMonth = blogs.filter(({ stage, post }) => stage === 'published' && post?.published_at >= monthStart).length;
  listCache = { fingerprint, list: { blogs: blogs.map(blog => ({ ...blog, post: postStatus(blog.post) })), usage, publishedThisMonth, foundTopics: stamp.found_topics } };
  return listCache.list;
}

// What a phone's list of blogs says besides that: who sent each one to the Admin last, when, and whether with a note; how
// many words it has and how many links to our own pages.
const WORDS_OF_BODY = `regexp_replace(regexp_replace(replace(b.body, chr(160), ' '), '</?(?:a|span|strong|em)(?:\\s[^>]*)?>', '', 'g'), '<[^>]+>', ' ', 'g')`;
let reviewCache = { blogs: null, items: null };

// The blogs that wait for the Admin, and the approved ones on their way to the website. Polled by an open phone.
export async function listBlogsToReview() {
  const { blogs } = await listBlogs();
  if (reviewCache.blogs === blogs) return reviewCache.items;
  const waiting = blogs.filter(blog => ['admin_review', 'wp_draft'].includes(blog.stage));
  const db = await getDb();
  const { rows } = waiting.length ? await db.query(`
    SELECT b.id, sent.by_name AS sent_by, sent.created_at AS sent_at, COALESCE(btrim(sent.message), '') <> '' AS has_note,
      (SELECT count(*)::int FROM regexp_matches(${WORDS_OF_BODY}, '\\S+', 'g')) AS words,
      (SELECT count(*)::int FROM regexp_matches(b.body, '${OWN_LINK}', 'g')) AS own_links
    FROM blogs b LEFT JOIN LATERAL (
      SELECT u.name AS by_name, n.created_at, n.message FROM notifications n JOIN users u ON u.id = n.created_by_user_id
      WHERE n.blog_id = b.id AND n.type = 'sent_to_admin' ORDER BY n.id DESC LIMIT 1
    ) sent ON TRUE
    WHERE b.id = ANY($1::int[])
  `, [waiting.map(blog => blog.id)]) : { rows: [] };
  const more = new Map(rows.map(row => [row.id, row]));
  const items = waiting.map(blog => ({ ...blog, ...more.get(blog.id) }));
  reviewCache = { blogs, items };
  return items;
}

export async function getBlog(id) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT b.*, ${allKeys('b')}, senior.name AS senior_name, COALESCE(author.name, 'Content Studio') AS created_by_name, ${EDITOR_NAME} AS updated_by_name
    FROM blogs b LEFT JOIN users author ON author.id = b.created_by_user_id LEFT JOIN users editor ON editor.id = b.updated_by_user_id
    LEFT JOIN users senior ON senior.id = b.senior_user_id
    WHERE b.id = $1
  `, [id]);
  return rows[0] || null;
}

// The other blogs that share the most of `phrases`, with their text. Only those that aren't published yet: the others are
// pages in the knowledge base.
export async function findBlogsToCompare(id, phrases, limit = 5) {
  const db = await getDb();
  const { rows } = await db.query(`
    WITH asked AS MATERIALIZED (
      SELECT phraseto_tsquery('english', words) AS words FROM unnest($2::text[]) AS words
    ), texts AS MATERIALIZED (
      SELECT id, to_tsvector('english', regexp_replace(body || ' ' || faq::text, '<[^>]+>', ' ', 'g')) AS words
      FROM blogs WHERE id <> $1 AND stage NOT IN ('rejected', 'published') AND body <> ''
    ), shared AS (
      SELECT texts.id, count(*) AS times FROM texts JOIN asked ON texts.words @@ asked.words WHERE numnode(asked.words) > 3
      GROUP BY texts.id ORDER BY times DESC, texts.id LIMIT $3
    )
    SELECT b.id, COALESCE(NULLIF(b.title, ''), b.topic) AS name, b.body, b.faq FROM shared JOIN blogs b ON b.id = shared.id ORDER BY shared.times DESC, b.id
  `, [id, phrases, limit]);
  return rows;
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

// Who sent the blog to the Admin last, when, and with what note, if any: { by_name, created_at, message }. Null when nobody did.
export async function getHandOver(id) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT n.id, u.name AS by_name, n.created_at, COALESCE(n.message, '') AS message
    FROM notifications n JOIN users u ON u.id = n.created_by_user_id
    WHERE n.blog_id = $1 AND n.type = 'sent_to_admin'
    ORDER BY n.id DESC LIMIT 1
  `, [id]);
  return rows[0] || null;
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
    RETURNING version, updated_at, ${allKeys('blogs')}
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

// Moves a blog to another stage and tells whoever has it next, both or neither. Returns 'moved', or why not: 'blog'
// (someone else saved or moved it in the meantime; with `whenIdle` also when Content Studio is working on it), 'doc'
// (with `docPulledIn`: someone changed its Google Doc, and that isn't pulled in yet), or with `notInWordPress`: 'post'
// (WordPress has it) or 'sending' (it's on its way there at this moment). `changes`: what else is new in the
// blog. `event`: what Activity should say about it when nobody is notified (draft_events).
export async function moveBlog(id, { version, from, to, userId, seniorId = null, rejectionReason = '', notification = null, event = null, whenIdle = false, docPulledIn = false, notInWordPress = false, changes = {} }) {
  return withTransaction(async (client) => {
    if (notInWordPress) {
      // The blog is locked before its post is looked at: a run of the job that takes it on does the same (claimBlogPost).
      await client.query('SELECT 1 FROM blogs WHERE id = $1 FOR UPDATE', [id]);
      const { rows: [post] } = await client.query('SELECT post_id, post_status, busy_until >= iso_now() AS busy FROM blog_wordpress WHERE blog_id = $1', [id]);
      if (post?.busy) return 'sending';
      if (isInWordPress(post)) return 'post';
    }
    if (docPulledIn && (await client.query('SELECT 1 FROM blog_docs WHERE blog_id = $1 AND drive_hash IS NOT NULL', [id])).rows.length) return 'doc';
    const { rows } = await client.query(`
      UPDATE blogs SET stage = $4, senior_user_id = COALESCE($5::int, senior_user_id), rejection_reason = $6,
        version = version + 1, updated_by_user_id = $7, updated_at = iso_now()
      WHERE id = $1 AND version = $2 AND stage = $3
        AND (NOT $8::boolean OR NOT EXISTS (SELECT 1 FROM blog_drafting w WHERE w.blog_id = $1 AND w.busy_until >= iso_now()))
      RETURNING id
    `, [id, version, from, to, seniorId, rejectionReason, userId, whenIdle]);
    if (!rows.length) return 'blog';
    // Approved again, it gets a new draft.
    if (notInWordPress) await client.query('DELETE FROM blog_wordpress WHERE blog_id = $1', [id]);
    if (Object.keys(changes).length) await saveBlog(id, { version: version + 1, stage: to, changes, userId }, client);
    if (notification) {
      await client.query('INSERT INTO notifications (blog_id, type, message, created_by_user_id, recipient_role) VALUES ($1, $2, $3, $4, $5)',
        [id, notification.type, notification.message, userId, notification.recipientRole]);
    }
    if (event) await client.query('INSERT INTO draft_events (blog_id, type, user_id) VALUES ($1, $2, $3)', [id, event, userId]);
    return 'moved';
  });
}
