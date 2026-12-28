import { getDb } from '../db/index.js';
import { withTransaction } from '../db/pgPool.js';

// The knowledge base's tables (migration 022).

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

// Saves what's in Drive now: [{ fileId, title, pageType, universityId, programId, labelProblem, revision,
// status, error }], where status is 'pending' (can be read), 'failed' (can't be opened) or 'skipped' (not
// a page). A document that hasn't changed isn't written, so its status stays. Returns { added, changed }.
export async function saveDrivePages(docs) {
  const db = await getDb();
  const { rows } = await db.query(`
    INSERT INTO kb_pages (source, drive_file_id, title, page_type, university_id, program_id, label_problem, drive_revision, status, error)
    SELECT 'drive', d."fileId", d.title, d."pageType", d."universityId", d."programId", d."labelProblem", d.revision, d.status, d.error
    FROM jsonb_to_recordset($1::jsonb) AS d("fileId" text, title text, "pageType" text, "universityId" int, "programId" int,
      "labelProblem" text, revision text, status text, error text)
    ON CONFLICT (drive_file_id) DO UPDATE SET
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
  `, [JSON.stringify(docs)]);
  const added = rows.filter(r => r.added).length;
  return { added, changed: rows.length - added };
}

// Documents that are no longer in Drive. They're kept, marked as removed, in case they come back.
export async function markPagesRemoved(fileIdsStillThere) {
  const db = await getDb();
  const { rowCount } = await db.query(`
    UPDATE kb_pages SET status = 'removed', error = NULL, updated_at = iso_now()
    WHERE source = 'drive' AND status <> 'removed' AND NOT (drive_file_id = ANY($1::text[]))
  `, [fileIdsStillThere]);
  return rowCount;
}

// The next documents to read. One that Drive won't show has no revision: the list of documents
// (saveDrivePages) says when it can be read again.
export async function listDuePages(limit) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT id, drive_file_id, title, content_hash, attempts FROM kb_pages
    WHERE source = 'drive' AND status IN ('pending', 'failed') AND next_attempt_at <= iso_now() AND drive_revision IS NOT NULL
    ORDER BY next_attempt_at, id LIMIT $1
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
      WHERE p.status NOT IN ('removed', 'skipped') AND (cardinality($3::int[]) = 0 OR p.university_id = ANY($3::int[]))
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
