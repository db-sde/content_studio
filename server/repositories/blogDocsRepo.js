import { getDb } from '../db/index.js';
import { withTransaction } from '../db/pgPool.js';
import { saveBlog } from './blogsRepo.js';

// The blogs' Google Docs (migration 027). The job at Google writes this (server/blogDocs/sync.js); the app shows it.

// Every blog that has a text, and how its Doc stands, without either text. `waiting`: someone changed the Doc in Drive,
// and that isn't pulled into Content Studio yet.
export async function listBlogDocs() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT b.id, b.version, d.doc_id, d.synced_version, d.doc_modified_at, d.problem, d.drive_hash IS NOT NULL AS waiting
    FROM blogs b LEFT JOIN blog_docs d ON d.blog_id = b.id
    WHERE b.body <> '' AND b.stage NOT IN ('topic_suggested', 'topic_approved', 'rejected')
    ORDER BY b.id
  `);
  return rows;
}

// The ids of everything made in Drive for the blogs.
export async function listBlogFileIds() {
  const db = await getDb();
  const { rows } = await db.query('SELECT folder_id, doc_id FROM blog_docs');
  return new Set(rows.flatMap(row => [row.folder_id, row.doc_id]).filter(Boolean));
}

// Takes a blog on until `until`, for one run of the job: { ...its Doc's row, blog }. Null when another run has it.
export async function claimBlogDoc(id, until) {
  const db = await getDb();
  const { rows } = await db.query(`
    INSERT INTO blog_docs (blog_id, busy_until) VALUES ($1, $2)
    ON CONFLICT (blog_id) DO UPDATE SET busy_until = EXCLUDED.busy_until WHERE blog_docs.busy_until IS NULL OR blog_docs.busy_until < iso_now()
    RETURNING *
  `, [id, until]);
  if (!rows.length) return null;
  const { rows: [blog] } = await db.query('SELECT id, version, topic, title, body, faq, slug, seo_title, meta_description, summary FROM blogs WHERE id = $1', [id]);
  return { ...rows[0], blog };
}

const COLUMNS = [
  'folder_id', 'doc_id', 'synced_version', 'synced_at', 'sent_hash', 'doc_hash', 'doc_modified_at',
  'drive_copy', 'drive_hash', 'drive_changed_at', 'drive_changed_by', 'problem', 'busy_until'
];
export async function saveBlogDoc(id, patch) {
  const db = await getDb();
  const columns = COLUMNS.filter(c => c in patch);
  const values = columns.map(c => (c === 'drive_copy' && patch[c] ? JSON.stringify(patch[c]) : patch[c]));
  await db.query(`UPDATE blog_docs SET ${columns.map((c, i) => `${c} = $${i + 2}${c === 'drive_copy' ? '::jsonb' : ''}`).join(', ')} WHERE blog_id = $1`, [id, ...values]);
}

// The same problem for several blogs: Google couldn't be reached at all, say.
export async function saveDocProblem(ids, problem) {
  const db = await getDb();
  await db.query(`
    INSERT INTO blog_docs (blog_id, problem) SELECT unnest($1::int[]), $2::text
    ON CONFLICT (blog_id) DO UPDATE SET problem = EXCLUDED.problem
  `, [ids, problem]);
}

// How a blog's Doc stands, for its page. Null before the job has seen the blog.
export async function getBlogDoc(id) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT doc_id, synced_version, synced_at, problem, drive_hash, drive_changed_at, drive_changed_by FROM blog_docs WHERE blog_id = $1
  `, [id]);
  return rows[0] || null;
}

// What the Doc says since someone changed it there: { drive_copy, drive_hash }. Null when nobody did.
export async function getDriveCopy(id) {
  const db = await getDb();
  const { rows } = await db.query('SELECT drive_copy, drive_hash FROM blog_docs WHERE blog_id = $1 AND drive_hash IS NOT NULL', [id]);
  return rows[0] || null;
}

// Puts what the Doc says in the blog. From then on the two are in step, so the job has nothing to write. `hash`: which
// text of the Doc the person was looking at; `sentHash`: see content.js. Returns 'pulled', or what changed in the
// meantime ('doc' or 'blog'): nothing is written then.
export async function pullDriveCopy(id, { hash, sentHash, version, stage, changes, userId }) {
  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT 1 FROM blog_docs WHERE blog_id = $1 AND drive_hash = $2 FOR UPDATE', [id, hash]);
    if (!rows.length) return 'doc';
    const saved = await saveBlog(id, { version, stage, changes, userId }, client);
    if (!saved) return 'blog';
    await client.query(`
      UPDATE blog_docs SET doc_hash = drive_hash, drive_copy = NULL, drive_hash = NULL, drive_changed_at = NULL, drive_changed_by = '',
        synced_version = $2, synced_at = iso_now(), sent_hash = $3
      WHERE blog_id = $1
    `, [id, saved.version, sentHash]);
    return 'pulled';
  });
}
