import { getDb } from '../db/index.js';
import { withTransaction } from '../db/pgPool.js';
import { changeBlogRules } from './styleVersionsRepo.js';

// The rules that only blogs follow: the ones in use, and those that "Find the rules" proposes (migration 035). There's at most
// one open proposal.

const STOPPED = 'The last try was stopped halfway.';
const IDLE = '(busy_until IS NULL OR busy_until < iso_now())';
// Versions have names like v1767190000000. People count them.
const numberOf = (id) => `(SELECT count(*)::int FROM editorial_style_versions counted WHERE counted.id <= ${id})`;

// { number, since, rules: [rule] }
export async function getStyleInUse() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT ${numberOf('v.id')} AS number, v.activated_at AS since, COALESCE(v.style_json::jsonb #> '{blogs,rules}', '[]'::jsonb) AS rules
    FROM editorial_style_versions v WHERE v.status = 'active'
  `);
  return rows[0];
}

// The open one: { id, running, problem, rules, examples, outdated }. `rules` is null until Claude found some, `examples` is how
// many it read, and `outdated` says that the Admin left out one of those since. Null when there's none.
export async function getProposal() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT id, NOT ${IDLE} AS running, CASE WHEN busy_until < iso_now() THEN $1 ELSE problem END AS problem, rules, cardinality(edit_ids) AS examples,
      EXISTS (SELECT 1 FROM blog_style_edits e WHERE e.id = ANY(edit_ids) AND e.left_out) AS outdated
    FROM blog_style_proposals WHERE status = 'open'
  `, [STOPPED]);
  return rows[0] || null;
}

// Notes that Claude is looking, until `until` at the latest. False when it is already.
export async function startProposal(until, userId) {
  const db = await getDb();
  const { rows } = await db.query(`
    INSERT INTO blog_style_proposals AS p (busy_until, user_id) VALUES ($1, $2)
    ON CONFLICT (status) WHERE status = 'open' DO UPDATE SET busy_until = EXCLUDED.busy_until, user_id = EXCLUDED.user_id, problem = NULL
      WHERE p.busy_until IS NULL OR p.busy_until < iso_now()
    RETURNING id
  `, [until, userId]);
  return rows.length > 0;
}

// Stores how the try that was started with the same `until` ended: with `found`, { rules, editIds }, or with a `problem`. What an
// earlier one found stays when this one didn't work.
export async function finishProposal(until, { found = null, problem = null }) {
  const db = await getDb();
  await db.query(`
    UPDATE blog_style_proposals SET busy_until = NULL, problem = $2, rules = COALESCE($3::jsonb, rules), edit_ids = COALESCE($4::int[], edit_ids),
      found_at = CASE WHEN $3::jsonb IS NULL THEN found_at ELSE iso_now() END
    WHERE status = 'open' AND busy_until = $1
  `, [until, problem, found && JSON.stringify(found.rules), found && found.editIds]);
}

// Keeps the version that's in use. The examples stay, for another try. False when this proposal isn't waiting any more.
export async function dropProposal(id) {
  const db = await getDb();
  const { rows } = await db.query(`DELETE FROM blog_style_proposals WHERE id = $1 AND status = 'open' AND ${IDLE} RETURNING id`, [id]);
  return rows.length > 0;
}

// Makes the proposal a new version and turns that on. The edits it's about are done with: the examples Claude read, the ones the
// Admin left out, and the corrected facts. False when it isn't waiting any more.
export async function turnOnProposal(id) {
  await getDb();
  return withTransaction(async (client) => {
    const { rows: [proposal] } = await client.query(
      `SELECT rules, edit_ids FROM blog_style_proposals WHERE id = $1 AND status = 'open' AND rules IS NOT NULL AND ${IDLE} FOR UPDATE`, [id]
    );
    if (!proposal) return false;
    const version = await changeBlogRules(client, {
      rules: proposal.rules.map(r => r.rule), notes: `New rules for blogs, from ${proposal.edit_ids.length} edits (Style learning)`
    });
    await client.query(
      "UPDATE blog_style_proposals SET status = 'turned_on', busy_until = NULL, problem = NULL, version_id = $2, rules_before = $3::jsonb WHERE id = $1",
      [id, version.id, JSON.stringify(version.rulesBefore)]
    );
    await client.query(
      'UPDATE blog_style_edits SET version_id = $1 WHERE version_id IS NULL AND (id = ANY($2::int[]) OR left_out OR only_facts)', [version.id, proposal.edit_ids]
    );
    return true;
  });
}

const NEWEST_TURNED_ON = "FROM blog_style_proposals WHERE status = 'turned_on' ORDER BY id DESC LIMIT 1";

// The newest change of the rules that the Admin can take back: { id, number }, with the version it became. Null when there's none.
export async function getLastTurnedOn() {
  const db = await getDb();
  const { rows } = await db.query(`SELECT id, ${numberOf('version_id')} AS number ${NEWEST_TURNED_ON}`);
  return rows[0] || null;
}

// Goes back to the rules before that change, as a new version: what else changed in the style since then stays. The examples
// behind it are new ones again. False when it isn't the newest change any more, or a proposal is open.
export async function takeBackTurnedOn(id) {
  await getDb();
  return withTransaction(async (client) => {
    const { rows: [last] } = await client.query(`SELECT id, version_id, rules_before, ${numberOf('version_id')} AS number ${NEWEST_TURNED_ON} FOR UPDATE`);
    const { rows: open } = await client.query(`SELECT id FROM blog_style_proposals WHERE status = 'open' AND (rules IS NOT NULL OR NOT ${IDLE})`);
    if (last?.id !== id || open.length) return false;
    await changeBlogRules(client, { rules: last.rules_before, notes: `Back to the rules for blogs before version ${last.number} (Style learning)` });
    await client.query("UPDATE blog_style_proposals SET status = 'taken_back' WHERE id = $1", [id]);
    await client.query('UPDATE blog_style_edits SET version_id = NULL WHERE version_id = $1', [last.version_id]);
    return true;
  });
}
