// One-time: gives every draft made before the shared university list its university_id, wherever the
// name typed in it clearly means one university in the list. The rest - unknown names, and names that
// fit more than one ("Shobhit University" is both the online and the distance one) - are listed for
// someone to open and pick. Until then those can't be sent on or approved.
//
//   npm run db:link-universities              shows what it would do, changes no draft
//   npm run db:link-universities -- --apply   does it
//
// Only the id is added: the name stays as typed (the page may be live under it), and so do "last
// edited" and who edited it. Safe to run again - drafts that have an id are left alone.
import { fileURLToPath } from 'node:url';
import { getDb } from './index.js';
import { listUniversities } from '../repositories/universitiesRepo.js';
import {
  UNIVERSITY_ID_KEY, UNIVERSITY_NAME_KEY, hasUniversity, universityIdOf, matchUniversity, suggestUniversities
} from '../../src/config/universities.js';

const TITLE_FIELDS = { course: 'program_name', specialization: 'spec_name', university: 'university_full_name' };

export async function linkDraftUniversities({ apply = false } = {}) {
  const db = await getDb();
  const universities = await listUniversities();
  const { rows } = await db.query('SELECT id, page_type, status, form_data_json FROM drafts ORDER BY created_at, id');

  const result = { linked: [], unmatched: [], alreadyLinked: 0, noUniversity: 0, changedMeanwhile: [] };
  for (const row of rows) {
    if (!hasUniversity(row.page_type)) continue;
    const formData = JSON.parse(row.form_data_json);
    if (universityIdOf(formData)) { result.alreadyLinked++; continue; }
    const name = String(formData[UNIVERSITY_NAME_KEY] || '').trim();
    if (!name) { result.noUniversity++; continue; }

    const draft = { id: row.id, pageType: row.page_type, status: row.status, title: formData[TITLE_FIELDS[row.page_type]] || '(untitled)', name };
    const { match } = matchUniversity(name, universities);
    if (!match) {
      result.unmatched.push({ ...draft, suggestions: suggestUniversities(name, universities).map(u => u.shortName) });
      continue;
    }
    if (apply) {
      // Only if nobody saved the draft since it was read: their change must not be overwritten.
      const { rowCount } = await db.query('UPDATE drafts SET form_data_json = $1 WHERE id = $2 AND form_data_json = $3',
        [JSON.stringify({ ...formData, [UNIVERSITY_ID_KEY]: match.id }), row.id, row.form_data_json]);
      if (!rowCount) { result.changedMeanwhile.push(draft); continue; }
    }
    result.linked.push({ ...draft, university: match.shortName });
  }
  return result;
}

function report({ linked, unmatched, alreadyLinked, noUniversity, changedMeanwhile }, apply) {
  const names = new Map();
  for (const d of linked) {
    const key = `"${d.name}" -> ${d.university}`;
    names.set(key, (names.get(key) || 0) + 1);
  }
  console.log(`\n${apply ? 'Matched' : 'Would match'} ${linked.length} draft(s):`);
  for (const [key, count] of [...names.entries()].sort()) console.log(`  ${key}  (${count})`);

  console.log(`\nNeeds someone to pick the university: ${unmatched.length} draft(s)`);
  for (const d of unmatched) {
    console.log(`  ${d.id}  ${d.pageType}, ${d.status}  "${d.name}"  ${d.title}`);
    if (d.suggestions.length) console.log(`      maybe: ${d.suggestions.join(', ')}`);
  }
  if (changedMeanwhile.length) console.log(`\nBeing edited just now, so left alone - run this again: ${changedMeanwhile.map(d => d.id).join(', ')}`);
  console.log(`\nAlready matched: ${alreadyLinked}. No university filled in yet: ${noUniversity}.`);
  if (!apply) console.log('\nNo draft was changed. To do it: npm run db:link-universities -- --apply');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const apply = process.argv.includes('--apply');
  linkDraftUniversities({ apply })
    .then(result => { report(result, apply); process.exit(0); })
    .catch(e => { console.error('[link-universities] failed:', e); process.exit(1); });
}
