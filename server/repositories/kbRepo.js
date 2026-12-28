import { getDb } from '../db/index.js';

// The knowledge base's tables (migration 022).

// A document is read again when it's new or back again, was edited, or is now labelled as something else.
const LABEL_CHANGED = `(kb_pages.page_type, kb_pages.university_id, kb_pages.program_id)
  IS DISTINCT FROM (EXCLUDED.page_type, EXCLUDED.university_id, EXCLUDED.program_id)`;
const TO_READ = `(EXCLUDED.status = 'pending' AND (
  kb_pages.status IN ('removed', 'skipped')
  OR kb_pages.drive_revision IS DISTINCT FROM EXCLUDED.drive_revision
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
