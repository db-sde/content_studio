import { getDb } from '../db/index.js';
import { withTransaction } from '../db/pgPool.js';
import { MAX_TOPIC_TRIES, TOPIC_LIMITS } from '../../src/config/topics.js';
import { saveBlog } from './blogsRepo.js';

// Finding topics for the automated blogs (migration 038): the settings, the searches, the keywords they gave, and what's known
// about each topic. The job at Google and the app's own server both work on topics. Whoever does has a topic, or a
// search, for itself while `busy_run` is its own id: every write here asks for that.

const isFree = (t) => `(${t}.busy_until IS NULL OR ${t}.busy_until < iso_now())`;

// ---------------------------------------------------------------- settings

// { competitors, seeds, otherSites, ignored, weights: { volume, difficulty, competitors, fit }, threshold, topicsPerSearch, monthly,
// updatedAt, updatedBy }. The last two are null while nobody has changed anything.
export async function getTopicSettings() {
  const db = await getDb();
  const { rows: [s] } = await db.query('SELECT s.*, u.name AS updated_by FROM blog_topic_settings s LEFT JOIN users u ON u.id = s.updated_by_user_id');
  return {
    competitors: s.competitors, seeds: s.seeds, otherSites: s.other_sites, ignored: s.ignored,
    weights: { volume: s.weight_volume, difficulty: s.weight_difficulty, competitors: s.weight_competitors, fit: s.weight_fit },
    threshold: s.threshold, topicsPerSearch: s.topics_per_search, monthly: s.monthly, updatedAt: s.updated_at, updatedBy: s.updated_by
  };
}

export async function saveTopicSettings({ competitors, seeds, otherSites, ignored, weights, threshold, topicsPerSearch, monthly }, userId) {
  const db = await getDb();
  await db.query(`
    UPDATE blog_topic_settings SET competitors = $1, seeds = $2, other_sites = $3, ignored = $4, weight_volume = $5, weight_difficulty = $6,
      weight_competitors = $7, weight_fit = $8, threshold = $9, topics_per_search = $10, monthly = $11, updated_by_user_id = $12, updated_at = iso_now()
  `, [competitors, seeds, otherSites, ignored, weights.volume, weights.difficulty, weights.competitors, weights.fit, threshold, topicsPerSearch, monthly, userId]);
}

// Puts one website on the list of competitors. False when the list is full.
export async function addCompetitor(site, userId) {
  const db = await getDb();
  const { rows } = await db.query(`
    UPDATE blog_topic_settings SET competitors = CASE WHEN $1 = ANY(competitors) THEN competitors ELSE array_append(competitors, $1) END,
      updated_by_user_id = $2, updated_at = iso_now()
    WHERE $1 = ANY(competitors) OR cardinality(competitors) < $3 RETURNING id
  `, [site, userId, TOPIC_LIMITS.competitors]);
  return rows.length > 0;
}

// ---------------------------------------------------------------- what's known about a topic

// Has a topic looked into from the start. `keyword`: its main one, '' when it has none yet. False when that's under way already. The
// keywords that an earlier check filled in are noted (`filled`): they belong to that one's main keyword.
export async function startTopic(blogId, keyword) {
  const db = await getDb();
  const { rows } = await db.query(`
    INSERT INTO blog_topics AS t (blog_id, keyword) VALUES ($1, $2)
    ON CONFLICT (blog_id) DO UPDATE SET keyword = EXCLUDED.keyword, doing = '', tries = 0, problem = NULL, busy_run = NULL, busy_until = NULL, finished_at = NULL,
      steps = jsonb_build_object('filled', CASE WHEN t.steps #>> '{keywords,kept}' = 'true' THEN '[]'::jsonb WHEN t.steps ? 'keywords' THEN jsonb_path_query_array(t.steps, '$.keywords.others[*].keyword')
        ELSE COALESCE(t.steps->'filled', '[]'::jsonb) END)
    WHERE ${isFree('t')} RETURNING blog_id
  `, [blogId, keyword]);
  return rows.length > 0;
}

// Lets a topic that had a problem go on after its last finished step.
export async function tryTopicAgain(blogId) {
  const db = await getDb();
  await db.query(`UPDATE blog_topics t SET tries = 0, problem = NULL WHERE blog_id = $1 AND finished_at IS NULL AND ${isFree('t')}`, [blogId]);
}

// The topics of a search that aren't finished and that nobody is working on.
export async function listOpenTopics(searchId) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT t.blog_id AS id FROM blog_topics t JOIN blogs b ON b.id = t.blog_id
    WHERE t.finished_at IS NULL AND b.stage = 'topic_suggested' AND ${isFree('t')} AND t.tries < $1 AND t.search_id = $2 ORDER BY t.blog_id
  `, [MAX_TOPIC_TRIES, searchId]);
  return rows.map(row => row.id);
}

// The same for the ones that no open search looks after: those that people added, and found ones that are checked once more.
export async function listOwnTopics() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT t.blog_id AS id FROM blog_topics t JOIN blogs b ON b.id = t.blog_id LEFT JOIN blog_topic_searches s ON s.id = t.search_id
    WHERE t.finished_at IS NULL AND (s.id IS NULL OR s.finished_at IS NOT NULL) AND b.stage = 'topic_suggested' AND ${isFree('t')} AND t.tries < $1 ORDER BY t.blog_id
  `, [MAX_TOPIC_TRIES]);
  return rows.map(row => row.id);
}

// Takes a topic on until `until`, for `run`: { blog, steps, searchId, keyword }. Null when there's nothing to do for it, or someone
// else has it.
export async function claimTopic(blogId, { run, until }) {
  return withTransaction(async (client) => {
    const { rows: [blog] } = await client.query("SELECT * FROM blogs WHERE id = $1 AND stage = 'topic_suggested' FOR UPDATE", [blogId]);
    if (!blog) return null;
    const { rows: [topic] } = await client.query(`
      UPDATE blog_topics t SET tries = tries + 1, problem = NULL, busy_run = $2, busy_until = $3
      WHERE blog_id = $1 AND finished_at IS NULL AND ${isFree('t')} AND tries < $4 RETURNING steps, search_id, keyword
    `, [blogId, run, until, MAX_TOPIC_TRIES]);
    return topic ? { blog, steps: topic.steps, searchId: topic.search_id, keyword: topic.keyword } : null;
  });
}

// Says what's being done now, and keeps the topic for longer. False when this run doesn't have it any more.
export async function startTopicStep(blogId, { run, doing, until }) {
  const db = await getDb();
  const { rows } = await db.query('UPDATE blog_topics SET doing = $3, busy_until = $4 WHERE blog_id = $1 AND busy_run = $2 RETURNING blog_id', [blogId, run, doing, until]);
  return rows.length > 0;
}

// Stores what a step gave. `changes`: what it also fills in in the blog, when nobody changed that since (`version`); `keyword`: the
// main one, when the step found it. Returns the blog's new version, or null when this run doesn't have the topic any more.
export async function finishTopicStep(blogId, { run, step, result, version, changes = {}, keyword = null }) {
  return withTransaction(async (client) => {
    await client.query('SELECT 1 FROM blogs WHERE id = $1 FOR UPDATE', [blogId]);
    const { rows } = await client.query(`
      UPDATE blog_topics SET steps = steps || jsonb_build_object($3::text, $4::jsonb), keyword = COALESCE($5, keyword), tries = 1 WHERE blog_id = $1 AND busy_run = $2 RETURNING blog_id
    `, [blogId, run, step, JSON.stringify(result), keyword]);
    if (!rows.length) return null;
    const saved = Object.keys(changes).length ? await saveBlog(blogId, { version, stage: 'topic_suggested', changes, userId: null }, client) : null;
    return saved?.version ?? version;
  });
}

// Gives the topic back. `finished`: everything is known. `problem`: why it stopped. `counts`: whether that was a try that didn't work.
export async function giveTopicBack(blogId, { run, finished = false, problem = null, counts = false }) {
  const db = await getDb();
  await db.query(`
    UPDATE blog_topics SET busy_run = NULL, busy_until = NULL, doing = '', problem = $3, tries = CASE WHEN $4::boolean THEN tries ELSE 0 END,
      finished_at = CASE WHEN $5::boolean THEN iso_now() END
    WHERE blog_id = $1 AND busy_run = $2
  `, [blogId, run, problem, counts, finished]);
}

const STOPPED_HALFWAY = 'The checks were stopped halfway.';
// { running, problem, stopped, doing, keyword, found, steps, finishedAt }, or null when it was never looked into. `stopped`: it
// waits for a person. `found`: when the search was that found it, if one did.
export async function getTopic(blogId) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT NOT ${isFree('t')} AS running, CASE WHEN t.busy_until < iso_now() AND t.tries >= $2 THEN $3 ELSE t.problem END AS problem,
      t.finished_at IS NULL AND t.tries >= $2 AND ${isFree('t')} AS stopped, t.doing, t.keyword, t.steps, t.finished_at AS "finishedAt", s.asked_at AS found
    FROM blog_topics t LEFT JOIN blog_topic_searches s ON s.id = t.search_id WHERE t.blog_id = $1
  `, [blogId, MAX_TOPIC_TRIES, STOPPED_HALFWAY]);
  return rows[0] || null;
}

let listCache = { fingerprint: null, topics: null };

// Every topic that waits for approval, as the list shows it, without the long parts. Polled by every open list, so one small
// question first: has anything changed?
export async function listTopics() {
  const db = await getDb();
  const { rows: [stamp] } = await db.query(`
    SELECT (SELECT md5(string_agg(id || ':' || xmin::text, ',' ORDER BY id)) FROM blogs WHERE stage = 'topic_suggested') AS blogs_fp,
      (SELECT md5(string_agg(t.blog_id || ':' || t.xmin::text, ',' ORDER BY t.blog_id)) FROM blog_topics t JOIN blogs b ON b.id = t.blog_id WHERE b.stage = 'topic_suggested') AS topics_fp,
      (SELECT count(*) FROM blog_topics WHERE busy_until >= iso_now()) AS busy, (SELECT count(*) FROM blog_topic_searches WHERE finished_at IS NULL) AS searches,
      (SELECT md5(string_agg(id::text || ':' || name, ',' ORDER BY id)) FROM users) AS users_fp
  `);
  const fingerprint = JSON.stringify(stamp);
  if (listCache.fingerprint === fingerprint) return listCache.topics;
  const { rows } = await db.query(`
    SELECT b.id, b.topic, b.angle <> '' AS "hasAngle", u.name AS "addedBy", t.blog_id IS NOT NULL AS "lookedInto", t.finished_at IS NOT NULL AS finished,
      COALESCE(t.busy_until >= iso_now(), false) AS running, t.doing, t.problem, t.finished_at IS NULL AND t.tries >= $1 AS stopped, s.finished_at IS NOT NULL AS "searchDone",
      COALESCE(NULLIF(t.keyword, ''), (SELECT k->>'keyword' FROM jsonb_array_elements(b.keywords) k WHERE k->>'role' = 'primary' LIMIT 1), '') AS keyword,
      t.steps #> '{keywords,primary}' AS numbers, (t.steps #>> '{pages,score}')::int AS score, (t.steps #>> '{pages,taken}')::boolean AS taken,
      t.steps #> '{pages,closest,0}' AS closest, (t.steps #>> '{decision,probability}')::float8 AS probability, (t.steps #>> '{decision,confidence}')::float8 AS confidence,
      (SELECT count(*) FILTER (WHERE (c->>'named')::boolean)::int FROM jsonb_array_elements(t.steps #> '{google,competitors}') c) AS named,
      (SELECT count(*) FILTER (WHERE NOT (c->>'named')::boolean)::int FROM jsonb_array_elements(t.steps #> '{google,competitors}') c) AS others
    FROM blogs b LEFT JOIN blog_topics t ON t.blog_id = b.id LEFT JOIN blog_topic_searches s ON s.id = t.search_id LEFT JOIN users u ON u.id = b.created_by_user_id
    WHERE b.stage = 'topic_suggested' ORDER BY score DESC NULLS LAST, b.id DESC
  `, [MAX_TOPIC_TRIES]);
  listCache = { fingerprint, topics: rows };
  return rows;
}

// ---------------------------------------------------------------- searches

// Asks for a search for topics. `userId`: null for the monthly one. False when there's one already that isn't finished; if that
// one is stuck, it may try again.
export async function askForSearch(userId) {
  const db = await getDb();
  const { rows } = await db.query(`
    INSERT INTO blog_topic_searches (asked_by_user_id) SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM blog_topic_searches WHERE finished_at IS NULL)
    ON CONFLICT DO NOTHING RETURNING id
  `, [userId]);
  if (!rows.length) await db.query(`UPDATE blog_topic_searches t SET tries = 0, problem = NULL WHERE finished_at IS NULL AND (problem IS NOT NULL OR tries >= $1) AND ${isFree('t')}`, [MAX_TOPIC_TRIES]);
  return rows.length > 0;
}

const SEARCH_STOPPED_HALFWAY = 'The search was stopped halfway.';
// The newest search, or null: { id, askedAt, askedBy, finishedAt, running, doing, problem, stopped, chosen, topics, ready }. `chosen`: what
// it found, { keywords, usable, topics }, all counts (blogTopics/run.js). `topics`: how many it suggests, `ready` of them with everything checked.
export async function getLastSearch() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT s.id, s.asked_at AS "askedAt", u.name AS "askedBy", s.finished_at AS "finishedAt", NOT ${isFree('s')} AS running, s.doing,
      CASE WHEN s.busy_until < iso_now() AND s.tries >= $1 THEN $2 ELSE s.problem END AS problem,
      s.finished_at IS NULL AND s.tries >= $1 AND ${isFree('s')} AS stopped, s.steps->'choose' AS chosen,
      (SELECT count(*)::int FROM blog_topics t WHERE t.search_id = s.id) AS topics, (SELECT count(*)::int FROM blog_topics t WHERE t.search_id = s.id AND t.finished_at IS NOT NULL) AS ready
    FROM blog_topic_searches s LEFT JOIN users u ON u.id = s.asked_by_user_id ORDER BY s.id DESC LIMIT 1
  `, [MAX_TOPIC_TRIES, SEARCH_STOPPED_HALFWAY]);
  return rows[0] || null;
}

// Takes the search on that isn't finished, if there's one: { id, steps }.
export async function claimSearch({ run, until }) {
  const db = await getDb();
  const { rows } = await db.query(`
    UPDATE blog_topic_searches s SET tries = tries + 1, problem = NULL, busy_run = $1, busy_until = $2
    WHERE finished_at IS NULL AND ${isFree('s')} AND tries < $3 RETURNING id, steps
  `, [run, until, MAX_TOPIC_TRIES]);
  return rows[0] || null;
}

export async function startSearchStep(id, { run, doing, until }) {
  const db = await getDb();
  const { rows } = await db.query('UPDATE blog_topic_searches SET doing = $3, busy_until = $4 WHERE id = $1 AND busy_run = $2 RETURNING id', [id, run, doing, until]);
  return rows.length > 0;
}

// `client`: the transaction it's part of.
export async function finishSearchStep(id, { run, step, result }, client = null) {
  const db = client || await getDb();
  const { rows } = await db.query(`
    UPDATE blog_topic_searches SET steps = steps || jsonb_build_object($3::text, $4::jsonb), tries = 1 WHERE id = $1 AND busy_run = $2 RETURNING id
  `, [id, run, step, JSON.stringify(result)]);
  return rows.length > 0;
}

export async function giveSearchBack(id, { run, finished = false, problem = null, counts = false }) {
  const db = await getDb();
  await db.query(`
    UPDATE blog_topic_searches SET busy_run = NULL, busy_until = NULL, doing = '', problem = $3, tries = CASE WHEN $4::boolean THEN tries ELSE 0 END,
      finished_at = CASE WHEN $5::boolean THEN iso_now() END
    WHERE id = $1 AND busy_run = $2
  `, [id, run, problem, counts, finished]);
}

// Puts the chosen topics on the list, and notes that this was done, both or neither. `topics`: [{ topic, keywords, numbers }], the
// keywords as a blog has them and `numbers` as the first step of a topic gives them. False when this run doesn't have the search any more.
export async function addFoundTopics(searchId, { run, topics, result }) {
  return withTransaction(async (client) => {
    if (!await finishSearchStep(searchId, { run, step: 'choose', result }, client)) return false;
    for (const { topic, keywords, numbers } of topics) {
      const { rows: [{ id }] } = await client.query('INSERT INTO blogs (topic, keywords) VALUES ($1, $2::jsonb) RETURNING id', [topic, JSON.stringify(keywords)]);
      await client.query('INSERT INTO blog_topics (blog_id, search_id, keyword, steps) VALUES ($1, $2, $3, $4::jsonb)', [id, searchId, numbers.primary.keyword, JSON.stringify({ keywords: numbers })]);
    }
    return true;
  });
}

// What the topics of a search have so far: [{ id, version, keywords, steps: { keywords, google } }], only those that go on.
export async function listTopicsOfSearch(searchId) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT b.id, b.version, b.keywords, jsonb_build_object('keywords', t.steps->'keywords', 'google', t.steps->'google') AS steps
    FROM blog_topics t JOIN blogs b ON b.id = t.blog_id
    WHERE t.search_id = $1 AND t.finished_at IS NULL AND b.stage = 'topic_suggested' AND NOT t.steps ? 'pages' ORDER BY b.id
  `, [searchId]);
  return rows;
}

// Puts other keywords and competitors in a topic that nobody works on or has changed.
export async function updateFoundTopic(blogId, { version, keywords, steps }) {
  return withTransaction(async (client) => {
    const saved = await saveBlog(blogId, { version, stage: 'topic_suggested', changes: { keywords }, userId: null }, client);
    if (!saved) return;
    await client.query(`UPDATE blog_topics t SET steps = steps || $2::jsonb WHERE blog_id = $1 AND ${isFree('t')}`, [blogId, JSON.stringify(steps)]);
  });
}

// ---------------------------------------------------------------- keywords

// Stores what DataForSEO said about keywords, over what it said before. `site`: the website that Google shows for them, each at its
// `position` with its `url`. `searchId`: the search that it's for.
export async function saveTopicKeywords(rows, { searchId, site = null }) {
  const once = [...new Map(rows.map(row => [row.keyword, row])).values()];
  if (!once.length) return;
  const db = await getDb();
  const column = (key) => once.map(row => row[key]);
  await db.query(`
    INSERT INTO blog_topic_keywords AS k (keyword, volume, difficulty, intent, core, sites, search_id)
    SELECT q.keyword, q.volume, q.difficulty, q.intent, q.core,
      CASE WHEN $8::text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object($8::text, jsonb_build_object('position', q.position, 'url', q.url)) END, $9
    FROM unnest($1::text[], $2::int[], $3::int[], $4::text[], $5::text[], $6::int[], $7::text[]) AS q(keyword, volume, difficulty, intent, core, position, url)
    ON CONFLICT (keyword) DO UPDATE SET volume = COALESCE(EXCLUDED.volume, k.volume), difficulty = COALESCE(EXCLUDED.difficulty, k.difficulty),
      intent = COALESCE(EXCLUDED.intent, k.intent), core = COALESCE(EXCLUDED.core, k.core),
      sites = CASE WHEN k.search_id = EXCLUDED.search_id THEN k.sites ELSE '{}'::jsonb END || EXCLUDED.sites, search_id = EXCLUDED.search_id, looked_at = iso_now()
  `, [column('keyword'), column('volume'), column('difficulty'), column('intent'), column('core'), once.map(row => row.position ?? null), once.map(row => row.url ?? null), site, searchId]);
}

const KEYWORD_COLUMNS = 'keyword, volume, difficulty, intent, core, sites';
export async function listKeywordsOfSearch(searchId) {
  const db = await getDb();
  const { rows } = await db.query(`SELECT ${KEYWORD_COLUMNS} FROM blog_topic_keywords WHERE search_id = $1`, [searchId]);
  return rows;
}

// Stored keywords that have one of these words in them, the most searched ones first.
export async function findStoredKeywords(words, limit = 300) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT ${KEYWORD_COLUMNS} FROM blog_topic_keywords k WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) w WHERE strpos(k.keyword, w) > 0)
    ORDER BY volume DESC NULLS LAST, keyword LIMIT $2
  `, [words, limit]);
  return rows;
}

// Which websites the searches saw for a keyword: { "site.com": { position, url } }.
export async function sitesOfKeyword(keyword) {
  const db = await getDb();
  const { rows } = await db.query('SELECT sites FROM blog_topic_keywords WHERE keyword = $1', [keyword.toLowerCase()]);
  return rows[0]?.sites || {};
}

// At the end of a search: our pages' keywords get their number of searches, and keywords that haven't come up for months go.
export async function tidyTopicKeywords() {
  const db = await getDb();
  await db.query(`
    UPDATE kb_keywords k SET search_volume = t.volume, updated_at = iso_now() FROM blog_topic_keywords t
    WHERE t.keyword = lower(k.keyword) AND t.volume IS NOT NULL AND k.search_volume IS DISTINCT FROM t.volume
  `);
  await db.query('DELETE FROM blog_topic_keywords WHERE looked_at < iso_future(-24 * 100)');
}

// ---------------------------------------------------------------- what we have already

// Every blog's topic and main keyword, whatever became of it: what was rejected isn't suggested again either.
export async function listTopicsSoFar() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT b.topic, (SELECT k->>'keyword' FROM jsonb_array_elements(b.keywords) k WHERE k->>'role' = 'primary' LIMIT 1) AS keyword FROM blogs b
  `);
  return rows;
}

// The automated blogs that are on their way and aren't pages of ours yet, as pages to compare with: another topic that was approved
// counts like a page.
export async function listBlogsOnTheirWay(exceptId = null) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT b.id AS "blogId", COALESCE(NULLIF(b.title, ''), b.topic) AS title, 'blog' AS type, false AS live, b.summary,
      (SELECT k->>'keyword' FROM jsonb_array_elements(b.keywords) k WHERE k->>'role' = 'primary' LIMIT 1) AS keyword
    FROM blogs b WHERE b.stage NOT IN ('topic_suggested', 'rejected', 'published') AND b.id IS DISTINCT FROM $1
  `, [exceptId]);
  return rows.filter(row => row.keyword);
}
