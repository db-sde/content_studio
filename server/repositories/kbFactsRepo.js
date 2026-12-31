import { getDb } from '../db/index.js';
import { withTransaction } from '../db/pgPool.js';

// The knowledge base's facts (migrations 022 and 023), and which pages Claude still has to read for them.

// The programs a page's facts can be about (the same ones as subjectOf in kb/facts.js): a University page's change
// when an Admin changes the list.
const PROGRAMS = `(
  SELECT string_agg(concat_ws(' ', pr.id, pr.mode, pr.program, pr.specialization), ',' ORDER BY pr.id) FROM programs pr
  WHERE pr.university_id = p.university_id
    AND CASE WHEN p.page_type = 'university' THEN pr.status = 'active' AND pr.specialization IS NULL ELSE pr.id = p.program_id END
)`;

// What a page's facts depend on, as one key: see kb_pages.facts_key. $1 is the instructions' version and the
// model.
const KEY = `md5(format('%s:%s:%s:%s:%s:%s', $1::text, p.content_hash, p.page_type, p.university_id, ${PROGRAMS}, p.label_problem IS NULL))`;

// A page's text is put together again from its sections: they leave out only their own (first) heading.
const PAGE = `
  SELECT p.id, p.title, p.page_type, p.university_id, p.program_id, p.label_problem, p.facts_key, ${KEY} AS key,
    (SELECT string_agg(concat_ws(E'\\n', '## ' || nullif(split_part(s.heading, ' | ', 1), ''), s.text), E'\\n\\n' ORDER BY s.position)
     FROM kb_sections s WHERE s.page_id = p.id) AS text
  FROM kb_pages p`;

const MAX_ATTEMPTS = 3;
// An automated blog gives none (server/kb/blogPages.js).
const IS_DUE = `p.source <> 'blog' AND p.status IN ('indexed', 'failed') AND p.content_hash IS NOT NULL AND p.facts_key IS DISTINCT FROM ${KEY}
  AND NOT (p.facts_failed_key IS NOT DISTINCT FROM ${KEY} AND p.facts_attempts >= ${MAX_ATTEMPTS})`;

// Whether any page is, without fetching its text.
export async function factsAreDue(version) {
  const db = await getDb();
  const { rows } = await db.query(`SELECT EXISTS (SELECT FROM kb_pages p WHERE ${IS_DUE}) AS due`, [version]);
  return rows[0].due;
}

export async function listPagesDueForFacts(version, limit) {
  const db = await getDb();
  const { rows } = await db.query(`${PAGE} WHERE ${IS_DUE} ORDER BY p.id LIMIT $2`, [version, limit]);
  return rows;
}

export async function getPageForFacts(version, pageId) {
  const db = await getDb();
  const { rows } = await db.query(`${PAGE} WHERE p.id = $2`, [version, pageId]);
  return rows[0] || null;
}

// `batchId`: the batch Claude is answering, or null. `onePageFirst`: see facts.js.
export async function getFactsState() {
  const db = await getDb();
  const { rows } = await db.query('SELECT facts_batch_id AS "batchId", facts_one_page_first AS "onePageFirst" FROM kb_state WHERE id = 1');
  return rows[0];
}

export async function saveFactsState({ batchId, onePageFirst }) {
  const db = await getDb();
  await db.query('UPDATE kb_state SET facts_batch_id = $1, facts_one_page_first = $2 WHERE id = 1', [batchId, onePageFirst]);
}

export async function listFactsOfPage(pageId) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT id, university_id AS "universityId", program_id AS "programId", fact_type AS type, value, normalized_value AS normalized,
      unit_or_period AS unit, year, source_quote AS quote, quote_found AS "quoteFound", checked_at AS "checkedAt"
    FROM kb_facts WHERE source_page_id = $1 ORDER BY id
  `, [pageId]);
  return rows;
}

// What Claude found in a page: its summary, keywords and facts. Of the page's older facts, those in `keepIds`
// stay (and stay checked). All in one go.
export async function savePageFacts(page, { summary, primaryKeyword, secondaryKeywords, facts, keepIds }) {
  const keywords = [primaryKeyword, ...secondaryKeywords].filter(Boolean).map((keyword, i) => ({ keyword, role: i || !primaryKeyword ? 'secondary' : 'primary' }));
  await withTransaction(async (client) => {
    await client.query('DELETE FROM kb_facts WHERE source_page_id = $1 AND id <> ALL($2::int[])', [page.id, keepIds]);
    await client.query(`
      INSERT INTO kb_facts (source_page_id, university_id, program_id, fact_type, value, normalized_value, unit_or_period, year, source_quote, quote_found)
      SELECT $1::int, $2::int, f."programId", f.type, f.value, f.normalized, f.unit, f.year, f.quote, f."quoteFound"
      FROM jsonb_to_recordset($3::jsonb) AS f("programId" int, type text, value text, normalized text, unit text, year int, quote text, "quoteFound" boolean)
      ON CONFLICT (source_page_id, fact_type, coalesce(program_id, 0), unit_or_period, coalesce(year, 0), normalized_value) DO UPDATE SET
        value = EXCLUDED.value, source_quote = EXCLUDED.source_quote, quote_found = EXCLUDED.quote_found, updated_at = iso_now()
    `, [page.id, page.university_id, JSON.stringify(facts)]);
    // A keyword that stays keeps its search volume.
    await client.query('DELETE FROM kb_keywords WHERE page_id = $1 AND lower(keyword) <> ALL($2::text[])', [page.id, keywords.map(k => k.keyword)]);
    await client.query(`
      INSERT INTO kb_keywords (page_id, keyword, role)
      SELECT $1::int, k.keyword, k.role FROM jsonb_to_recordset($2::jsonb) AS k(keyword text, role text)
      ON CONFLICT (page_id, lower(keyword)) DO UPDATE SET role = EXCLUDED.role, updated_at = iso_now()
    `, [page.id, JSON.stringify(keywords)]);
    await client.query(`
      UPDATE kb_pages SET summary = $2, primary_keyword = $3, facts_key = $4, facts_failed_key = NULL, facts_attempts = 0, facts_error = NULL,
        updated_at = iso_now() WHERE id = $1
    `, [page.id, summary || null, primaryKeyword || null, page.key]);
  });
}

// The page's earlier facts stay.
export async function markFactsFailed(page, error) {
  const db = await getDb();
  await db.query(`
    UPDATE kb_pages SET facts_attempts = CASE WHEN facts_failed_key = $2 THEN facts_attempts + 1 ELSE 1 END, facts_failed_key = $2,
      facts_error = $3, updated_at = iso_now() WHERE id = $1
  `, [page.id, page.key, error]);
}

// `found`: [{ id, quoteFound }]
export async function setQuotesFound(found) {
  const db = await getDb();
  await db.query(`
    UPDATE kb_facts f SET quote_found = q."quoteFound", updated_at = iso_now()
    FROM jsonb_to_recordset($1::jsonb) AS q(id int, "quoteFound" boolean) WHERE f.id = q.id
  `, [JSON.stringify(found)]);
}

// Marks a fact as checked by a person (`userId`), or as not checked (null). One that isn't in its page can't be:
// the page has to be put right first. Returns whether it was marked.
export async function setFactChecked(id, userId) {
  const db = await getDb();
  const { rows } = await db.query(`
    UPDATE kb_facts SET checked_by_user_id = $2::int, checked_at = CASE WHEN $2::int IS NULL THEN NULL ELSE iso_now() END, updated_at = iso_now()
    WHERE id = $1 AND (quote_found OR $2::int IS NULL) RETURNING id
  `, [id, userId]);
  return rows.length > 0;
}

// Every fact with its status:
//   no_source: the page doesn't have the sentence it was taken from, or that sentence has another figure
//   conflict: another page says something else about the same thing. A specialization's page is compared with
//     its course's and the other specializations', but for fees only with its course's: one specialization often
//     costs more than another. Two pages agree when they have a value in common (a page may give one fee per
//     specialization), and a difference that a person has checked on both pages is accepted.
//     A rank without a year agrees with a page that has it for any year. Eligibility and placements are
//     sentences, too different in wording to compare.
//   matches: none of these.
const WITH_STATUS = `
  WITH facts AS (
    SELECT f.*, p.title AS page_title, p.page_type, p.drive_file_id, p.wp_url, p.draft_id, pr.mode, pr.program, pr.specialization,
      concat_ws('|', f.university_id, pr.mode, pr.program) AS subject,
      CASE WHEN f.fact_type = 'naac' THEN 0 ELSE coalesce(f.year, 0) END AS of_year
    FROM kb_facts f JOIN kb_pages p ON p.id = f.source_page_id LEFT JOIN programs pr ON pr.id = f.program_id
    WHERE p.status NOT IN ('removed', 'skipped')
  ), stated AS (
    SELECT subject, fact_type, unit_or_period, of_year, source_page_id, max(specialization) AS specialization,
      array_agg(DISTINCT normalized_value) AS stated_values, bool_and(checked_at IS NOT NULL) AS checked
    FROM facts WHERE quote_found AND fact_type NOT IN ('eligibility', 'placement') GROUP BY 1, 2, 3, 4, 5
  ), any_year AS (
    SELECT subject, fact_type, unit_or_period, source_page_id, array_agg(DISTINCT normalized_value) AS all_values
    FROM facts WHERE quote_found GROUP BY 1, 2, 3, 4
  ), conflicts AS (
    SELECT DISTINCT a.subject, a.fact_type, a.unit_or_period, a.of_year, a.source_page_id
    FROM stated a
    JOIN stated b USING (subject, fact_type, unit_or_period)
    JOIN any_year aa ON (aa.subject, aa.fact_type, aa.unit_or_period, aa.source_page_id) = (a.subject, a.fact_type, a.unit_or_period, a.source_page_id)
    JOIN any_year bb ON (bb.subject, bb.fact_type, bb.unit_or_period, bb.source_page_id) = (b.subject, b.fact_type, b.unit_or_period, b.source_page_id)
    WHERE a.source_page_id <> b.source_page_id AND NOT (a.checked AND b.checked)
      AND (a.fact_type <> 'fee' OR a.specialization IS NULL OR b.specialization IS NULL OR a.specialization = b.specialization) AND CASE
      WHEN a.of_year = b.of_year THEN NOT a.stated_values && b.stated_values
      WHEN a.of_year = 0 THEN NOT a.stated_values && bb.all_values
      WHEN b.of_year = 0 THEN NOT b.stated_values && aa.all_values
      ELSE false END
  ), labelled AS (
    SELECT f.*, CASE WHEN NOT f.quote_found THEN 'no_source' WHEN c.subject IS NOT NULL THEN 'conflict' ELSE 'matches' END AS status
    FROM facts f LEFT JOIN conflicts c ON c.subject = f.subject AND c.fact_type = f.fact_type AND c.unit_or_period = f.unit_or_period
      AND c.of_year = f.of_year AND c.source_page_id = f.source_page_id
  )`;

// { total, checked, noSource, conflicts }: `conflicts` counts what is disagreed on, not the facts involved.
export async function countFacts() {
  const db = await getDb();
  const { rows } = await db.query(`${WITH_STATUS}
    SELECT count(*)::int AS total, count(checked_at)::int AS checked, (count(*) FILTER (WHERE status = 'no_source'))::int AS "noSource",
      (count(DISTINCT (subject, fact_type, unit_or_period)) FILTER (WHERE status = 'conflict'))::int AS conflicts
    FROM labelled
  `);
  return rows[0];
}

// What a text about these pages and programs may say: their facts, each once however many pages have it, without
// the ones that have no source. `status` is 'conflict' for one that our pages disagree on. `everywhereIds`: programs of
// many universities, of which only the facts of these `types` count, and of the fees only the total.
export async function listFactsForWriting({ pageIds, programIds, everywhereIds = [], types = [], limit = 150 }) {
  const db = await getDb();
  const { rows } = await db.query(`${WITH_STATUS}, wanted AS (
      SELECT DISTINCT ON (subject, specialization, fact_type, unit_or_period, of_year, normalized_value)
        subject, university_id, mode, program, specialization, fact_type, value, unit_or_period, year, source_quote, status, source_page_id = ANY($1::int[]) AS on_page
      FROM labelled WHERE status <> 'no_source' AND (source_page_id = ANY($1::int[]) OR program_id = ANY($2::int[])
        OR (program_id = ANY($4::int[]) AND fact_type = ANY($5::text[]) AND (fact_type <> 'fee' OR unit_or_period = 'total')))
      ORDER BY subject, specialization, fact_type, unit_or_period, of_year, normalized_value, status = 'conflict' DESC, source_page_id = ANY($1::int[]) DESC, id
    )
    SELECT un.short_name AS university, w.mode, w.program, w.specialization, w.fact_type AS type, w.value, w.unit_or_period AS unit, w.year,
      w.source_quote AS quote, w.status
    FROM wanted w JOIN universities un ON un.id = w.university_id
    ORDER BY w.on_page DESC, w.subject, w.specialization NULLS FIRST, w.fact_type, w.unit_or_period LIMIT $3
  `, [pageIds, programIds, limit, everywhereIds, types]);
  return rows;
}

// What our pages say about these universities and programs, to compare a text with: each fact once, with every page that
// has it (the ones a person checked first), without the ones that have no source. `values`: also the facts of these
// universities' other courses that have one of these values. `everywhereIds` and `types` as above. Of what our pages
// disagree on, every side is there; `thing` is the same for all of them.
// A text may name so many universities that there are more facts than `limit`. The first ones are then what these
// universities say about the programs in `everywhereIds`, then what they say about themselves (NAAC, NIRF).
export async function listFactsToCompare({ universityIds, programIds, values = [], everywhereIds = [], types = [], limit = 400 }) {
  const db = await getDb();
  const { rows } = await db.query(`${WITH_STATUS}, wanted AS (
      SELECT id, status, subject, fact_type, unit_or_period FROM labelled
      WHERE status <> 'no_source' AND ((university_id = ANY($1::int[]) AND (program_id IS NULL OR program_id = ANY($2::int[])
          OR (normalized_value = ANY($3::text[]) AND specialization IS NULL)))
        OR (program_id = ANY($4::int[]) AND fact_type = ANY($5::text[]) AND (fact_type <> 'fee' OR unit_or_period = 'total')))
    ), compared AS (
      SELECT l.*, l.id IN (SELECT id FROM wanted) AS named FROM labelled l
      WHERE l.id IN (SELECT id FROM wanted) OR (l.status = 'conflict'
        AND (l.subject, l.fact_type, l.unit_or_period) IN (SELECT subject, fact_type, unit_or_period FROM wanted WHERE status = 'conflict'))
    )
    SELECT un.short_name AS university, c.mode, c.program, c.specialization, c.fact_type AS type, min(c.value) AS value,
      c.normalized_value AS normalized, c.unit_or_period AS unit, max(c.year) AS year, min(c.source_quote) AS quote, CASE WHEN bool_or(c.status = 'conflict') THEN 'conflict' ELSE 'matches' END AS status,
      concat_ws('|', c.subject, c.fact_type, c.unit_or_period) AS thing,
      jsonb_agg(jsonb_build_object('title', c.page_title, 'type', c.page_type, 'wpUrl', c.wp_url, 'driveFileId', c.drive_file_id,
        'checkedAt', c.checked_at, 'checkedBy', u.name) ORDER BY c.checked_at IS NULL, c.specialization IS NOT NULL, c.source_page_id) AS pages
    FROM compared c JOIN universities un ON un.id = c.university_id LEFT JOIN users u ON u.id = c.checked_by_user_id
    GROUP BY un.short_name, c.subject, c.mode, c.program, c.specialization, c.fact_type, c.unit_or_period, c.of_year, c.normalized_value
    ORDER BY bool_or(c.named) DESC, min(CASE WHEN c.university_id <> ALL($1::int[]) THEN 3 WHEN c.program_id = ANY($4::int[]) THEN 0 WHEN c.program_id IS NULL THEN 1 ELSE 2 END),
      c.specialization IS NOT NULL, c.subject, c.specialization,
      c.fact_type, c.unit_or_period, c.of_year, c.normalized_value
    LIMIT $6
  `, [universityIds, programIds, values, everywhereIds, types, limit]);
  return rows;
}

// `toLookAt`: only the ones in conflict or without a source. The same thing's facts come one after another.
export async function listFacts({ toLookAt = false, limit = 100 } = {}) {
  const db = await getDb();
  const { rows } = await db.query(`${WITH_STATUS}
    SELECT l.id, un.short_name AS university, l.mode, l.program, l.specialization, l.fact_type AS type, l.value, l.unit_or_period AS unit, l.year,
      l.source_quote AS quote, l.status, l.checked_at AS "checkedAt", u.name AS "checkedBy",
      l.source_page_id AS "pageId", l.page_title AS "pageTitle", l.page_type AS "pageType", l.drive_file_id AS "driveFileId", l.draft_id AS "draftId"
    FROM labelled l JOIN universities un ON un.id = l.university_id LEFT JOIN users u ON u.id = l.checked_by_user_id
    WHERE NOT $1::boolean OR l.status <> 'matches'
    ORDER BY lower(un.short_name), l.subject, l.fact_type, l.unit_or_period, l.source_page_id, l.id LIMIT $2
  `, [toLookAt, limit]);
  return rows;
}
