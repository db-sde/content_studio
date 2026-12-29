import { getDb } from '../db/index.js';

// The shared university and program list (migrations 019/020). Rows are never deleted, only made
// inactive - drafts hold their ids.

const UNIVERSITY_COLUMNS = {
  officialName: 'official_name', shortName: 'short_name', aliases: 'aliases', mode: 'mode', modeNote: 'mode_note', status: 'status'
};
const universityFromRow = (r) => ({
  id: r.id,
  officialName: r.official_name,
  shortName: r.short_name,
  aliases: r.aliases || [],
  mode: r.mode,
  modeNote: r.mode_note || null,
  status: r.status
});

// Every university, inactive ones included (the Admin's list shows them, and drafts may still have one).
export async function listUniversities() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT id, official_name, short_name, aliases, mode, mode_note, status
    FROM universities ORDER BY lower(short_name)
  `);
  return rows.map(universityFromRow);
}

export async function insertUniversity({ officialName, shortName, aliases, mode, modeNote, userId }) {
  const db = await getDb();
  const { rows } = await db.query(`
    INSERT INTO universities (official_name, short_name, aliases, mode, mode_note, created_by_user_id, updated_by_user_id)
    VALUES ($1, $2, $3, $4, $5, $6, $6)
    RETURNING id, official_name, short_name, aliases, mode, mode_note, status
  `, [officialName, shortName, aliases, mode, modeNote || null, userId]);
  return universityFromRow(rows[0]);
}

const PROGRAM_COLUMNS = { program: 'program', specialization: 'specialization', mode: 'mode', status: 'status' };
const programFromRow = (r) => ({
  id: r.id,
  universityId: r.university_id,
  program: r.program,
  specialization: r.specialization || null,
  mode: r.mode,
  status: r.status
});

// `changes` holds only the columns to change. Returns the updated row, or null if there is none.
async function updateRow(table, columns, where, changes, userId) {
  const keys = Object.keys(changes).filter(k => columns[k]);
  const whereKeys = Object.keys(where);
  const sets = keys.map((k, i) => `${columns[k]} = $${i + 1}`);
  const conditions = whereKeys.map((k, i) => `${k} = $${keys.length + 2 + i}`);
  const db = await getDb();
  const { rows } = await db.query(`
    UPDATE ${table} SET ${[...sets, `updated_by_user_id = $${keys.length + 1}`, 'updated_at = iso_now()'].join(', ')}
    WHERE ${conditions.join(' AND ')} RETURNING *
  `, [...keys.map(k => changes[k]), userId, ...whereKeys.map(k => where[k])]);
  return rows[0] || null;
}

export async function updateUniversity(id, changes, userId) {
  const row = await updateRow('universities', UNIVERSITY_COLUMNS, { id }, changes, userId);
  return row && universityFromRow(row);
}

// One university's programs: each program first, then its specializations.
export async function listPrograms(universityId) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT id, university_id, program, specialization, mode, status FROM programs
    WHERE university_id = $1
    ORDER BY lower(program), mode DESC, specialization IS NOT NULL, lower(specialization)
  `, [universityId]);
  return rows.map(programFromRow);
}

// Every university's programs, for matching documents to them.
export async function listAllPrograms() {
  const db = await getDb();
  const { rows } = await db.query('SELECT id, university_id, program, specialization, mode, status FROM programs ORDER BY id');
  return rows.map(programFromRow);
}

export async function insertProgram({ universityId, program, specialization, mode, userId }) {
  const db = await getDb();
  const { rows } = await db.query(`
    INSERT INTO programs (university_id, program, specialization, mode, created_by_user_id, updated_by_user_id)
    VALUES ($1, $2, $3, $4, $5, $5)
    RETURNING id, university_id, program, specialization, mode, status
  `, [universityId, program, specialization || null, mode, userId]);
  return programFromRow(rows[0]);
}

export async function updateProgram(universityId, id, changes, userId) {
  const row = await updateRow('programs', PROGRAM_COLUMNS, { id, university_id: universityId }, changes, userId);
  return row && programFromRow(row);
}
