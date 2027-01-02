import { getDb } from '../db/index.js';
import { withTransaction } from '../db/pgPool.js';
import { isInWordPress } from '../../src/config/blogs.js';

// The approved blogs' posts in WordPress (migration 036), written by server/blogWordpress.

// Every approved blog that isn't published yet, how its Google Doc stands, and its post if there is one. Or only the one with
// this `id`.
export async function listApprovedBlogs(id = null) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT b.id, b.version, b.slug, d.synced_version, COALESCE(d.drive_hash IS NOT NULL, FALSE) AS doc_changed,
      w.site, w.post_id, w.post_status, w.sent_version, w.problem
    FROM blogs b LEFT JOIN blog_docs d ON d.blog_id = b.id LEFT JOIN blog_wordpress w ON w.blog_id = b.id
    WHERE b.stage = 'wp_draft' AND ($1::int IS NULL OR b.id = $1) ORDER BY b.id
  `, [id]);
  return rows;
}

// Takes an approved blog on until `until`, for one run of the job or for publishing it: { ...its row, blog, doc }. Null when
// someone else has it, or when the Admin took the approval back. That locks the blog, too (moveBlog in blogsRepo.js), so it's one or the other.
export async function claimBlogPost(id, until) {
  const db = await getDb();
  const { rows } = await db.query(`
    WITH approved AS (SELECT id FROM blogs WHERE id = $1 AND stage = 'wp_draft' FOR UPDATE)
    INSERT INTO blog_wordpress (blog_id, busy_until) SELECT id, $2::text FROM approved
    ON CONFLICT (blog_id) DO UPDATE SET busy_until = EXCLUDED.busy_until WHERE blog_wordpress.busy_until IS NULL OR blog_wordpress.busy_until < iso_now()
    RETURNING *
  `, [id, until]);
  if (!rows.length) return null;
  const [{ rows: [blog] }, { rows: [doc] }] = await Promise.all([
    db.query('SELECT id, version, title, body, faq, slug, seo_title, meta_description, summary FROM blogs WHERE id = $1', [id]),
    db.query('SELECT doc_id, doc_modified_at, doc_hash FROM blog_docs WHERE blog_id = $1', [id])
  ]);
  return { ...rows[0], blog, doc: doc || null };
}

const COLUMNS = ['site', 'post_id', 'post_status', 'details', 'address', 'published_at', 'sent_version', 'sent_at', 'problem', 'busy_until'];
// `patch` as the columns and values of an UPDATE, whose first values are `before`.
function setOf(patch, before) {
  const columns = COLUMNS.filter(c => c in patch);
  const places = columns.map((c, i) => `$${before.length + i + 1}${c === 'details' ? '::jsonb' : ''}`);
  return { columns, places, set: columns.map((c, i) => `${c} = ${places[i]}`).join(', '), values: [...before, ...columns.map(c => (c === 'details' ? JSON.stringify(patch[c]) : patch[c]))] };
}

export async function saveBlogPost(id, patch) {
  const db = await getDb();
  const { set, values } = setOf(patch, [id]);
  await db.query(`UPDATE blog_wordpress SET ${set} WHERE blog_id = $1`, values);
}

// What a look at the blog's post found. Returns whether that's new. Nothing is written when it was about something that's no
// longer so: another post, or a blog that has been published in the meantime.
export async function noteBlogPost(id, postId, patch) {
  const db = await getDb();
  const { columns, places, set, values } = setOf(patch, [id, postId]);
  const { rows } = await db.query(`
    UPDATE blog_wordpress SET ${set}
    WHERE blog_id = $1 AND post_id = $2 AND EXISTS (SELECT 1 FROM blogs WHERE id = $1 AND stage = 'wp_draft')
      AND (${columns.map((c, i) => `${c} IS DISTINCT FROM ${places[i]}`).join(' OR ')})
    RETURNING blog_id
  `, values);
  return rows.length > 0;
}

// The blog is live: `post` has its address, since when, and what else a look found. `userId`: the Admin who published it here.
// Without one, somebody did that in WordPress; that waits while someone is publishing it here. Returns whether it's new.
export async function setPublished(id, { address, published_at: publishedAt, details }, userId = null) {
  return withTransaction(async (client) => {
    const { rows } = await client.query(`
      UPDATE blogs SET stage = 'published', version = version + 1, updated_by_user_id = $2, updated_at = iso_now()
      WHERE id = $1 AND stage = 'wp_draft'
        AND ($2::int IS NOT NULL OR NOT EXISTS (SELECT 1 FROM blog_wordpress w WHERE w.blog_id = $1 AND w.busy_until >= iso_now()))
      RETURNING id
    `, [id, userId]);
    if (!rows.length) return false;
    const { set, values } = setOf({ post_status: 'publish', address, published_at: publishedAt, problem: null, ...(details ? { details } : {}) }, [id]);
    await client.query(`UPDATE blog_wordpress SET ${set} WHERE blog_id = $1`, values);
    if (userId) await client.query("INSERT INTO draft_events (blog_id, type, user_id, url) VALUES ($1, 'published', $2, $3)", [id, userId, address]);
    return true;
  });
}

// The published blogs on this website: [{ id, postId, known }]. `known`: the knowledge base has it already.
export async function listPublishedBlogs(site) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT b.id, w.post_id AS "postId", EXISTS (SELECT 1 FROM kb_pages p WHERE p.blog_id = b.id) AS known
    FROM blogs b JOIN blog_wordpress w ON w.blog_id = b.id WHERE b.stage = 'published' AND w.site = $1 ORDER BY b.id
  `, [site]);
  return rows;
}

// The same problem for several blogs: WordPress couldn't be asked at all, say.
export async function savePostProblem(ids, problem) {
  const db = await getDb();
  await db.query(`
    INSERT INTO blog_wordpress (blog_id, problem) SELECT unnest($1::int[]), $2::text
    ON CONFLICT (blog_id) DO UPDATE SET problem = EXCLUDED.problem
  `, [ids, problem]);
}

// A row as the screens get it. `there`: WordPress has it now. `complete`: with everything Content Studio puts in it.
// `details`: what else it has (migration 036), or null before the first look, and while our login can't see it.
export const postStatus = (row) => row && {
  there: isInWordPress(row),
  complete: row.sent_version != null,
  status: row.post_status,
  site: row.site?.replace(/^https?:\/\//, ''),
  url: row.post_id && `${row.site}/wp-admin/post.php?post=${row.post_id}&action=edit`,
  previewUrl: row.post_id && `${row.site}/?p=${row.post_id}&preview=true`,
  address: row.address,
  publishedAt: row.published_at,
  details: row.post_status === 'no_access' ? null : row.details,
  sentAt: row.sent_at,
  problem: row.problem
};

// How a blog's post stands, for its page. Null before the job's first try.
export async function getBlogPost(id) {
  const db = await getDb();
  const { rows } = await db.query('SELECT * FROM blog_wordpress WHERE blog_id = $1', [id]);
  return postStatus(rows[0] || null);
}
