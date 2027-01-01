import { getDb } from '../db/index.js';
import { withTransaction } from '../db/pgPool.js';

// The knowledge base's pages, sections, sync and usage (migrations 022 to 025, and 037). Its facts are in kbFactsRepo.js.

// A document is read again when it's new or back again, was edited or renamed, or is now labelled as
// something else.
const LABEL_CHANGED = `(kb_pages.page_type, kb_pages.university_id, kb_pages.program_id)
  IS DISTINCT FROM (EXCLUDED.page_type, EXCLUDED.university_id, EXCLUDED.program_id)`;
const TO_READ = `(EXCLUDED.status = 'pending' AND (
  kb_pages.status IN ('removed', 'skipped')
  OR (kb_pages.drive_revision, kb_pages.title) IS DISTINCT FROM (EXCLUDED.drive_revision, EXCLUDED.title)
  OR ${LABEL_CHANGED}))`;
// Can't be opened, or isn't a page.
const SET_ASIDE = `EXCLUDED.status <> 'pending'`;

// A page is a document in Drive, a draft in Content Studio, or an automated blog that's live.
const SOURCE_ID = { drive: 'drive_file_id', studio: 'draft_id', blog: 'blog_id' };
const idType = (source) => (source === 'blog' ? 'int' : 'text');

// Saves what there is now: [{ id (the document's, draft's or blog's), title, pageType, universityId, programId, labelProblem,
// revision, status, error }], where status is 'pending' (can be read), 'failed' (can't be opened) or 'skipped' (not
// a page). A document that hasn't changed isn't written, so its status stays. Returns { added, changed }.
export async function savePages(source, docs) {
  const db = await getDb();
  const { rows } = await db.query(`
    INSERT INTO kb_pages (source, ${SOURCE_ID[source]}, title, page_type, university_id, program_id, label_problem, drive_revision, status, error)
    SELECT $2, d.id, d.title, d."pageType", d."universityId", d."programId", d."labelProblem", d.revision, d.status, d.error
    FROM jsonb_to_recordset($1::jsonb) AS d(id ${idType(source)}, title text, "pageType" text, "universityId" int, "programId" int,
      "labelProblem" text, revision text, status text, error text)
    ON CONFLICT (${SOURCE_ID[source]}) DO UPDATE SET
      title = EXCLUDED.title,
      page_type = EXCLUDED.page_type,
      university_id = EXCLUDED.university_id,
      program_id = EXCLUDED.program_id,
      label_problem = EXCLUDED.label_problem,
      drive_revision = EXCLUDED.drive_revision,
      content_hash = CASE WHEN ${LABEL_CHANGED} THEN NULL ELSE kb_pages.content_hash END,
      status = CASE WHEN ${SET_ASIDE} OR ${TO_READ} THEN EXCLUDED.status ELSE kb_pages.status END,
      error = CASE WHEN ${SET_ASIDE} OR ${TO_READ} THEN EXCLUDED.error ELSE kb_pages.error END,
      attempts = CASE WHEN ${TO_READ} THEN 0 ELSE kb_pages.attempts END,
      next_attempt_at = CASE WHEN ${TO_READ} THEN iso_now() ELSE kb_pages.next_attempt_at END,
      updated_at = iso_now()
    WHERE ${TO_READ}
      OR (${SET_ASIDE} AND (kb_pages.status, kb_pages.error) IS DISTINCT FROM (EXCLUDED.status, EXCLUDED.error))
      OR (kb_pages.title, kb_pages.label_problem) IS DISTINCT FROM (EXCLUDED.title, EXCLUDED.label_problem)
      OR ${LABEL_CHANGED}
    RETURNING (xmax = 0) AS added
  `, [JSON.stringify(docs), source]);
  const added = rows.filter(r => r.added).length;
  return { added, changed: rows.length - added };
}

// Documents and drafts that are no longer there, and blogs that aren't live any more. They're kept, marked as removed, in
// case they come back.
export async function markPagesRemoved(source, idsStillThere) {
  const db = await getDb();
  const { rowCount } = await db.query(`
    UPDATE kb_pages SET status = 'removed', error = NULL, updated_at = iso_now()
    WHERE source = $2 AND status <> 'removed' AND NOT (${SOURCE_ID[source]} = ANY($1::${idType(source)}[]))
  `, [idsStillThere, source]);
  return rowCount;
}

// The next pages to read. A document that Drive won't show has no revision: the list of documents (savePages)
// says when it can be read again.
export async function listDuePages(limit) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT p.id, p.drive_file_id, p.draft_id, p.blog_id, w.post_id, p.title, p.content_hash, p.attempts
    FROM kb_pages p LEFT JOIN blog_wordpress w ON w.blog_id = p.blog_id
    WHERE p.status IN ('pending', 'failed') AND p.next_attempt_at <= iso_now() AND p.drive_revision IS NOT NULL
    ORDER BY p.next_attempt_at, p.id LIMIT $1
  `, [limit]);
  return rows;
}

const INDEXED = `status = 'indexed', error = NULL, attempts = 0, indexed_at = iso_now(), updated_at = iso_now()`;

// Replaces a page's sections, all in one go so a search never sees half of them.
// `sections`: [{ heading, text, tokenCount, embedding }], embedding as an array of numbers.
export async function savePageSections(pageId, { contentHash, sections }) {
  // Postgres keeps about 7 digits of each number, so more needn't be sent.
  const rows = sections.map((s, position) => ({ ...s, position, embedding: `[${s.embedding.map(v => Number(v.toPrecision(7))).join(',')}]` }));
  await withTransaction(async (client) => {
    await client.query('DELETE FROM kb_sections WHERE page_id = $1', [pageId]);
    await client.query(`
      INSERT INTO kb_sections (page_id, position, heading, text, token_count, embedding)
      SELECT $1::int, s.position, s.heading, s.text, s."tokenCount", s.embedding::vector
      FROM jsonb_to_recordset($2::jsonb) AS s(position int, heading text, text text, "tokenCount" int, embedding text)
    `, [pageId, JSON.stringify(rows)]);
    await client.query(`UPDATE kb_pages SET ${INDEXED}, content_hash = $2 WHERE id = $1`, [pageId, contentHash]);
  });
}

// The document was edited, but its text came to the same.
export async function markPageUnchanged(pageId) {
  const db = await getDb();
  await db.query(`UPDATE kb_pages SET ${INDEXED} WHERE id = $1`, [pageId]);
}

// Its old sections stay, so search still finds the page.
export async function markPageFailed(pageId, { error, nextAttemptAt }) {
  const db = await getDb();
  await db.query(`
    UPDATE kb_pages SET status = 'failed', error = $2, attempts = attempts + 1, next_attempt_at = $3, updated_at = iso_now() WHERE id = $1
  `, [pageId, error, nextAttemptAt]);
}

// The sections closest to a question, best first. Each section is ranked twice, by meaning and by the words
// in it, and the two ranks are added up (reciprocal rank fusion: a place near the top of either list counts
// most). Sections of the program that was asked for count for more, and so, less, do related ones.
// `universityIds`: only these universities' pages; empty for all pages.
export async function findSections({ embedding, words, universityIds, programIds, relatedProgramIds, limit }) {
  const db = await getDb();
  const { rows } = await db.query(`
    WITH asked AS (
      SELECT replace(plainto_tsquery('english', $2)::text, '&', '|')::tsquery AS words
    ), pool AS (
      SELECT s.id, p.program_id, s.embedding <=> $1::vector AS distance, ts_rank(s.search_words, asked.words) AS words
      FROM kb_sections s JOIN kb_pages p ON p.id = s.page_id CROSS JOIN asked
      WHERE p.status NOT IN ('removed', 'skipped') AND p.source <> 'blog' AND (cardinality($3::int[]) = 0 OR p.university_id = ANY($3::int[]))
    ), ranked AS (
      SELECT id, program_id, 1.0 / (60 + rank() OVER (ORDER BY distance))
        + CASE WHEN words > 0 THEN 1.0 / (60 + rank() OVER (ORDER BY words DESC)) ELSE 0 END AS score
      FROM pool
    ), best AS (
      SELECT id, score * CASE WHEN program_id = ANY($4::int[]) THEN 1.6 WHEN program_id = ANY($5::int[]) THEN 1.2 ELSE 1 END AS score
      FROM ranked ORDER BY 2 DESC, id LIMIT $6
    )
    SELECT s.id, s.page_id, p.title, p.page_type, p.university_id, p.program_id, p.wp_url, p.drive_file_id, s.heading, s.text
    FROM best JOIN kb_sections s ON s.id = best.id JOIN kb_pages p ON p.id = s.page_id
    ORDER BY best.score DESC, s.id
  `, [`[${embedding.join(',')}]`, words, universityIds, programIds, relatedProgramIds, limit]);
  return rows.map(r => ({
    id: r.id, pageId: r.page_id, title: r.title, pageType: r.page_type, universityId: r.university_id, programId: r.program_id,
    wpUrl: r.wp_url, driveFileId: r.drive_file_id, heading: r.heading, text: r.text
  }));
}

// A page (`p`) that's live on WordPress, and still one of ours.
export const LIVE_PAGE = `p.wp_status = 'live' AND p.status NOT IN ('removed', 'skipped')`;

export async function countLivePages() {
  const db = await getDb();
  const { rows } = await db.query(`SELECT count(DISTINCT p.wp_url)::int AS n FROM kb_pages p WHERE ${LIVE_PAGE}`);
  return rows[0].n;
}

// The sections of our pages to compare a text's wording with, each once: { pageId, title, type, wpUrl, driveFileId, text }.
// They're the closest ones by meaning (`embeddings`: one for each part of the text), and the ones that have the most of its
// `phrases`, [{ part, words }]. A phrase needs three words that say something: "it is one of the" is everywhere.
export async function findSectionsToCompare({ embeddings, phrases, closest = 10, repeating = 5 }) {
  const db = await getDb();
  const { rows } = await db.query(`
    WITH asked AS MATERIALIZED (
      SELECT q.part, q.embedding::vector AS embedding FROM unnest($1::text[]) WITH ORDINALITY AS q(embedding, part)
    ), distances AS MATERIALIZED (
      SELECT asked.part, s.id, s.embedding <=> asked.embedding AS distance
      FROM kb_sections s JOIN kb_pages p ON p.id = s.page_id CROSS JOIN asked WHERE p.status NOT IN ('removed', 'skipped')
    ), alike AS (
      SELECT id, row_number() OVER (PARTITION BY part ORDER BY distance, id) AS place FROM distances
    ), phrases AS MATERIALIZED (
      SELECT q.part, phraseto_tsquery('english', q.words) AS words FROM unnest($2::int[], $3::text[]) AS q(part, words)
    ), shared AS (
      SELECT s.id, row_number() OVER (PARTITION BY phrases.part ORDER BY count(*) DESC, s.id) AS place
      FROM phrases JOIN kb_sections s ON s.search_words @@ phrases.words JOIN kb_pages p ON p.id = s.page_id
      WHERE numnode(phrases.words) > 3 AND p.status NOT IN ('removed', 'skipped') GROUP BY phrases.part, s.id
    ), chosen AS (
      SELECT id FROM alike WHERE place <= $4 UNION SELECT id FROM shared WHERE place <= $5
    )
    SELECT p.id AS "pageId", p.title, p.page_type AS type, p.wp_url AS "wpUrl", p.drive_file_id AS "driveFileId", s.text
    FROM chosen JOIN kb_sections s ON s.id = chosen.id JOIN kb_pages p ON p.id = s.page_id ORDER BY p.id, s.position
  `, [embeddings.map(e => `[${e.join(',')}]`), phrases.map(p => p.part), phrases.map(p => p.words), closest, repeating]);
  return rows;
}

// The live pages closest to any of several questions (`embeddings`), each question's best one first, then each one's
// second best, and so on. The pages of these universities and programs come in between, the closest first. `without`:
// addresses that aren't wanted, without a "/" at the end.
export async function findLivePages({ embeddings, universityIds, programIds, without, limit }) {
  const db = await getDb();
  // The distances come first, on their own: sorting whole embeddings takes 50 times as long.
  const { rows } = await db.query(`
    WITH asked AS MATERIALIZED (
      SELECT q.n, q.embedding::vector AS embedding FROM unnest($1::text[]) WITH ORDINALITY AS q(embedding, n)
    ), distances AS MATERIALIZED (
      SELECT asked.n, s.page_id, s.embedding <=> asked.embedding AS distance
      FROM kb_sections s JOIN kb_pages p ON p.id = s.page_id CROSS JOIN asked
      WHERE ${LIVE_PAGE} AND rtrim(p.wp_url, '/') <> ALL($4::text[])
    ), places AS (
      SELECT page_id, min(distance) AS distance, row_number() OVER (PARTITION BY n ORDER BY min(distance), page_id) AS place FROM distances GROUP BY n, page_id
    ), close AS (
      SELECT page_id, min(distance) AS distance, min(place) AS place FROM places GROUP BY page_id
    ), pages AS (
      SELECT p.*, close.distance, close.place,
        COALESCE(p.program_id = ANY($3::int[]) OR (p.page_type = 'university' AND p.university_id = ANY($2::int[])), false) AS named
      FROM close JOIN kb_pages p ON p.id = close.page_id
    ), ranked AS (
      SELECT *, LEAST(place, CASE WHEN named THEN row_number() OVER (PARTITION BY named ORDER BY distance, id) END) AS rank FROM pages
    ), once AS (
      SELECT DISTINCT ON (wp_url) * FROM ranked ORDER BY wp_url, rank, id
    )
    SELECT wp_url AS url, title, page_type AS type, university_id AS "universityId", primary_keyword AS keyword, summary
    FROM once ORDER BY rank, distance, id LIMIT $5
  `, [embeddings.map(e => `[${e.join(',')}]`), universityIds, programIds, without, limit]);
  return rows;
}

// All our pages that have a main keyword, to compare a new topic with (server/blogTopics/steps.js), without their texts.
export async function listPagesToCompare() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT p.id, p.title, p.page_type AS type, ${LIVE_PAGE} AS live, p.wp_url AS url, p.drive_file_id AS "driveFileId", p.primary_keyword AS keyword
    FROM kb_pages p WHERE p.status NOT IN ('removed', 'skipped') AND btrim(COALESCE(p.primary_keyword, '')) <> '' ORDER BY p.id
  `);
  return rows;
}

// The pages closest to an embedding, the best first: their ids.
export async function findPagesAlike(embedding, limit) {
  const db = await getDb();
  const { rows } = await db.query(`
    WITH distances AS MATERIALIZED (
      SELECT s.page_id, s.embedding <=> $1::vector AS distance FROM kb_sections s JOIN kb_pages p ON p.id = s.page_id WHERE p.status NOT IN ('removed', 'skipped')
    )
    SELECT page_id AS id FROM distances GROUP BY page_id ORDER BY min(distance), page_id LIMIT $2
  `, [`[${embedding.join(',')}]`, limit]);
  return rows.map(row => row.id);
}

export async function getPageSummaries(ids) {
  const db = await getDb();
  const { rows } = await db.query('SELECT id, summary FROM kb_pages WHERE id = ANY($1::int[])', [ids]);
  return new Map(rows.map(row => [row.id, row.summary || '']));
}

// What one AI call for the knowledge base used (step: facts, embed or search).
export async function recordKbUsage({ step, pageId = null, model, batch = false, inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0 }) {
  const db = await getDb();
  await db.query(`
    INSERT INTO kb_usage (step, page_id, model, batch, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
  `, [step, pageId, model, batch, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens]);
}

// Tokens used since a time, added up per model (and apart for batch calls, which cost half).
export async function sumKbUsage(since) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT model, batch, SUM(input_tokens)::float8 AS input_tokens, SUM(output_tokens)::float8 AS output_tokens,
      SUM(cache_read_tokens)::float8 AS cache_read_tokens, SUM(cache_write_tokens)::float8 AS cache_write_tokens
    FROM kb_usage WHERE created_at >= $1 GROUP BY model, batch
  `, [since]);
  return rows;
}

// What each page is, without its text: for telling which ones are the same page (tagging.js pageKey). `readable` is
// false for one that never could be read: not shared, or empty.
export async function listPageLabels() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT id, source, page_type AS "pageType", title, university_id AS "universityId", program_id AS "programId",
      NOT (status = 'failed' AND content_hash IS NULL) AS readable
    FROM kb_pages WHERE status NOT IN ('removed', 'skipped')
  `);
  return rows;
}

// Drafts that an Admin approved, or that are live: the live ones first, then the newest. Only their names, in
// the draft's own field names; the text is read later. `draftId`: only that one.
export async function listFinishedDrafts(pageTypes, draftId = null) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT d.id, d.page_type, d.status, d.updated_at, d.wordpress_url, d.source_filename,
      f.form->>'university_id' AS university_id, f.form->>'university_name' AS university_name,
      f.form->>'program_name' AS program_name, f.form->>'spec_name' AS spec_name, f.form->>'seo_title' AS seo_title
    FROM drafts d CROSS JOIN LATERAL (SELECT d.form_data_json::json AS form OFFSET 0) f
    WHERE (d.status = 'approved' OR d.wordpress_url IS NOT NULL) AND d.page_type = ANY($1::text[]) AND ($2::text IS NULL OR d.id = $2)
    ORDER BY d.wordpress_url IS NULL, d.updated_at DESC, d.id
  `, [pageTypes, draftId]);
  return rows;
}

// Each page's address on WordPress, or null when it isn't live: [{ id, url }].
export async function saveLivePages(pages) {
  const db = await getDb();
  await db.query(`
    UPDATE kb_pages p SET wp_url = l.url, wp_status = CASE WHEN l.url IS NULL THEN 'not_live' ELSE 'live' END, updated_at = iso_now()
    FROM jsonb_to_recordset($1::jsonb) AS l(id int, url text) WHERE p.id = l.id AND p.wp_url IS DISTINCT FROM l.url
  `, [JSON.stringify(pages)]);
}

// What is known of the pages that are automated blogs: [{ id (the blog's), url }], `url` being null when no blog may link to it.
// Their summary and keywords are the blog's own, which don't change any more once it's live.
export async function saveBlogDetails(blogs) {
  const db = await getDb();
  await db.query(`
    UPDATE kb_pages p SET wp_url = l.url, wp_status = CASE WHEN l.url IS NULL THEN 'not_live' ELSE 'live' END, summary = NULLIF(b.summary, ''),
      primary_keyword = (SELECT lower(k->>'keyword') FROM jsonb_array_elements(b.keywords) k WHERE k->>'role' = 'primary' LIMIT 1), updated_at = iso_now()
    FROM jsonb_to_recordset($1::jsonb) AS l(id int, url text) JOIN blogs b ON b.id = l.id
    WHERE p.blog_id = l.id AND (p.wp_url IS DISTINCT FROM l.url OR p.summary IS DISTINCT FROM NULLIF(b.summary, ''))
  `, [JSON.stringify(blogs)]);
  await db.query(`
    INSERT INTO kb_keywords (page_id, keyword, role)
    SELECT p.id, lower(k->>'keyword'), k->>'role' FROM kb_pages p JOIN blogs b ON b.id = p.blog_id CROSS JOIN LATERAL jsonb_array_elements(b.keywords) k
    WHERE p.blog_id = ANY($1::int[]) AND k->>'role' IN ('primary', 'secondary')
    ON CONFLICT (page_id, lower(keyword)) DO NOTHING
  `, [blogs.map(blog => blog.id)]);
}

// ---------------------------------------------------------------- the sync

// Leaves word for the next sync, whichever server runs it. `full`: compare everything, and try the pages that
// failed again. `draftId`: this draft was published just now.
export async function saveSyncWish({ full = false, draftId = null }) {
  const db = await getDb();
  await db.query(`
    UPDATE kb_state SET full_sync_asked_at = CASE WHEN $1::boolean THEN iso_now() ELSE full_sync_asked_at END,
      published_draft_ids = CASE WHEN $2::text IS NULL THEN published_draft_ids ELSE array_append(array_remove(published_draft_ids, $2::text), $2::text) END
    WHERE id = 1
  `, [full, draftId]);
}

// Only one server syncs at a time: the one whose name is on the row, until `until`. Returns how far the last
// sync got and what was asked for since, which is this sync's to do now; or null when another one is at it. A full
// sync that was asked for counts as due until one has succeeded (endSync).
export async function takeSyncLease(owner, until) {
  const db = await getDb();
  const { rows } = await db.query(`
    WITH before AS (SELECT * FROM kb_state WHERE id = 1 AND (locked_until IS NULL OR locked_until < iso_now()) FOR UPDATE)
    UPDATE kb_state s SET locked_by = $1, locked_until = $2, full_sync_asked_at = NULL, published_draft_ids = '{}',
      last_full_check_at = CASE WHEN before.full_sync_asked_at IS NULL THEN before.last_full_check_at END
    FROM before WHERE s.id = before.id
    RETURNING before.drive_page_token AS "pageToken", before.map_hash AS "mapHash", before.last_full_check_at AS "lastFullCheckAt",
      before.full_sync_asked_at IS NOT NULL AS "fullAsked", before.published_draft_ids AS "publishedDraftIds"
  `, [owner, until]);
  return rows[0] || null;
}

export async function renewSyncLease(owner, until) {
  const db = await getDb();
  await db.query('UPDATE kb_state SET locked_until = $2 WHERE id = 1 AND locked_by = $1', [owner, until]);
}

// `problem`: what went wrong, or null. `fullCheckDone`: everything was compared, and nothing went wrong with that.
export async function endSync(owner, { problem, fullCheckDone }) {
  const db = await getDb();
  await db.query(`
    UPDATE kb_state SET locked_by = NULL, locked_until = NULL, last_error = $2,
      last_full_check_at = CASE WHEN $3::boolean THEN iso_now() ELSE last_full_check_at END
    WHERE id = 1 AND locked_by = $1
  `, [owner, problem, fullCheckDone]);
}

// Drive has been checked up to `pageToken`; the others are given when the list of documents was read.
export async function saveDriveCheck({ pageToken, mapHash = null, listProblems = null }) {
  const db = await getDb();
  await db.query(`
    UPDATE kb_state SET drive_page_token = $1, last_synced_at = iso_now(), list_problems = coalesce($2, list_problems),
      map_hash = coalesce($3, map_hash)
    WHERE id = 1
  `, [pageToken, listProblems && JSON.stringify(listProblems), mapHash]);
}

// Pages that failed are tried again now, not when their turn comes.
export async function retryFailedPages() {
  const db = await getDb();
  await db.query(`
    UPDATE kb_pages SET facts_attempts = 0, next_attempt_at = CASE WHEN status = 'failed' THEN iso_now() ELSE next_attempt_at END
    WHERE status = 'failed' OR facts_attempts > 0
  `);
}

// ---------------------------------------------------------------- the Admin's screen

const COUNTED = `status NOT IN ('removed', 'skipped')`;

export async function getSyncState() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT last_synced_at AS "lastSyncedAt", last_error AS problem, list_problems AS "listProblems",
      coalesce(locked_until > iso_now(), false) AS syncing, full_sync_asked_at IS NOT NULL AS asked,
      coalesce(locked_until <= iso_now(), false) AS "stoppedHalfway", facts_batch_id IS NOT NULL AS "readingFacts"
    FROM kb_state WHERE id = 1
  `);
  const { listProblems, ...state } = rows[0];
  return { ...state, ...(listProblems ? JSON.parse(listProblems) : { lockedFolders: [], leftOut: [] }) };
}

// [{ pageType, total, indexed, failed, live, lastChangedAt, lastTitle }]
export async function countPagesByType() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT page_type AS "pageType", count(*)::int AS total, (count(*) FILTER (WHERE status = 'indexed'))::int AS indexed,
      (count(*) FILTER (WHERE status = 'failed'))::int AS failed, count(DISTINCT wp_url)::int AS live,
      max(drive_revision) AS "lastChangedAt", (array_agg(title ORDER BY drive_revision DESC NULLS LAST, id))[1] AS "lastTitle"
    FROM kb_pages WHERE ${COUNTED} GROUP BY page_type
  `);
  return rows;
}

// Pages that couldn't be read, then the ones that were read but have no facts: it isn't clear what they're
// about, or Claude couldn't read them. `total` counts the ones past the limit too.
export async function listPagesWithProblems(limit) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT id, title, page_type AS "pageType", drive_file_id AS "driveFileId", draft_id AS "draftId", blog_id AS "blogId",
      CASE WHEN status = 'failed' THEN error ELSE coalesce(label_problem, facts_error) END AS reason, (count(*) OVER ())::int AS total
    FROM kb_pages WHERE ${COUNTED} AND (status = 'failed' OR label_problem IS NOT NULL OR (facts_error IS NOT NULL AND facts_attempts > 0))
    ORDER BY status = 'failed' DESC, lower(title), id LIMIT $1
  `, [limit]);
  return { total: rows[0]?.total || 0, pages: rows.map(({ total: _total, ...page }) => page) };
}
