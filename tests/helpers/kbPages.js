// A page of ours in the knowledge base, as if the sync had read it. `program`: its row in `programs`, or null. `url`: its
// address on WordPress, if it's live there. `keyword`: its main one. Returns its id.
// `facts`: [[type, value, unit, normalized value, whether its sentence is in the page, that sentence]].
import { embeddingOf } from './geminiStub.js';

export async function addKbPage(t, program, { title, text, facts = [], type = 'course', url = null, keyword = null }) {
  const { rows: [page] } = await t.query(`
    INSERT INTO kb_pages (source, drive_file_id, page_type, title, university_id, program_id, status, wp_status, wp_url, primary_keyword)
    VALUES ('drive', $1, $4, $1, $2, $3, 'indexed', CASE WHEN $5::text IS NULL THEN 'not_live' ELSE 'live' END, $5, $6) RETURNING id
  `, [title, program?.university_id ?? null, program?.id ?? null, type, url, keyword]);
  await t.query('INSERT INTO kb_sections (page_id, position, heading, text, token_count, embedding) VALUES ($1, 0, $2, $3, 10, $4::vector)', [page.id, title, text, `[${embeddingOf(text).join(',')}]`]);
  for (const [type, value, unit, normalized, found = true, quote = 'x'] of facts) {
    await t.query(`
      INSERT INTO kb_facts (source_page_id, university_id, program_id, fact_type, value, normalized_value, unit_or_period, source_quote, quote_found)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $9, $8)
    `, [page.id, program.university_id, program.id, type, value, normalized, unit, found, quote]);
  }
  return page.id;
}

// A university's online MBA, from the real list.
export async function mbaOf(t, university) {
  const { rows } = await t.query(`
    SELECT pr.id, pr.university_id, un.short_name FROM programs pr JOIN universities un ON un.id = pr.university_id
    WHERE $1 = ANY(un.aliases) AND pr.program = 'MBA' AND pr.specialization IS NULL ORDER BY pr.mode DESC, pr.id LIMIT 1
  `, [university]);
  return rows[0];
}
export const nmimsMba = (t) => mbaOf(t, 'NMIMS');
