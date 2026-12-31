import { getDb } from '../db/index.js';
import { withTransaction } from '../db/pgPool.js';

// A version's style has two parts. Under `blogs` is what only blogs follow: { rules }, found in Blogs > Style learning
// (blogStyleRulesRepo.js). The rest is for every text, and it's all that the pages' writers and the Style Review ever see.
export const withoutBlogs = (style) => Object.fromEntries(Object.entries(style).filter(([part]) => part !== 'blogs'));

export async function getActiveStyleVersion() {
  const db = await getDb();
  const { rows } = await db.query(`SELECT * FROM editorial_style_versions WHERE status = 'active' LIMIT 1`);
  return rows[0] || null;
}

export async function getAllStyleVersions() {
  const db = await getDb();
  const { rows } = await db.query(`SELECT * FROM editorial_style_versions ORDER BY created_at DESC`);
  return rows;
}

// Archives whichever version is currently active and activates a brand-new one in the same
// transaction — there's only ever meant to be one active row at a time (getActiveStyleVersion
// assumes exactly that), so this must never leave two active rows even briefly. The lock makes a second person who does the
// same wait, and start from this one. `change(now)`: the new style, from the one that's in use. Returns { id, before }.
async function activate(client, { version, change, notes }) {
  await client.query('LOCK TABLE editorial_style_versions IN SHARE ROW EXCLUSIVE MODE');
  const { rows: [now] } = await client.query(`UPDATE editorial_style_versions SET status = 'archived' WHERE status = 'active' RETURNING style_json`);
  const before = now ? JSON.parse(now.style_json) : {};
  const { rows: [{ id }] } = await client.query(`
    INSERT INTO editorial_style_versions (version, status, style_json, notes, activated_at)
    VALUES ($1, 'active', $2, $3, iso_now()) RETURNING id
  `, [version, JSON.stringify(change(before)), notes || null]);
  return { id, before };
}

// A new version from the Style Review: the blogs' rules stay as they are.
export async function createAndActivateStyleVersion({ version, styleJson, notes }) {
  await getDb();
  await withTransaction(client => activate(client, {
    version, notes, change: ({ blogs }) => ({ ...withoutBlogs(styleJson), ...(blogs ? { blogs } : {}) })
  }));
  return getActiveStyleVersion();
}

// A new version with other rules for blogs: everything else stays as it is. `client`: the transaction it's part of.
// Returns { id, rulesBefore }.
export async function changeBlogRules(client, { rules, notes }) {
  const { id, before } = await activate(client, { version: `v${Date.now()}`, notes, change: now => ({ ...now, blogs: { rules } }) });
  return { id, rulesBefore: before.blogs?.rules || [] };
}
