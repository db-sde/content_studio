import { getDb } from '../db/index.js';
import { PARSER_USER_EMAIL } from '../integrations/parserImport.js';

// What the Admin's phone screens read (routes/review.js), and the approved / published record.

export async function recordDraftEvent({ draftId, type, userId, url = null }) {
  const db = await getDb();
  await db.query('INSERT INTO draft_events (draft_id, type, user_id, url) VALUES ($1, $2, $3, $4)', [draftId, type, userId, url]);
}

// Who last sent the page to the Admin, and what they wrote. Newest by id: created_at is to the second.
const SENT_TO_ADMIN = `
  LEFT JOIN LATERAL (
    SELECT sender.name AS sent_by, sender.role AS sent_by_role, n.message AS sent_note, n.created_at AS sent_at
    FROM notifications n JOIN users sender ON sender.id = n.created_by_user_id
    WHERE n.draft_id = drafts.id AND n.type = 'sent_to_admin'
    ORDER BY n.id DESC LIMIT 1
  ) sent ON TRUE`;
const LAST_APPROVED = `
  LEFT JOIN LATERAL (
    SELECT e.id AS approved_event_id, e.user_id AS approved_by_id, approver.name AS approved_by, e.created_at AS approved_at
    FROM draft_events e JOIN users approver ON approver.id = e.user_id
    WHERE e.draft_id = drafts.id AND e.type = 'approved'
    ORDER BY e.id DESC LIMIT 1
  ) approval ON TRUE`;
const LAST_PUBLISHED = `
  LEFT JOIN LATERAL (
    SELECT e.id AS published_event_id, e.created_at AS published_at
    FROM draft_events e WHERE e.draft_id = drafts.id AND e.type = 'published'
    ORDER BY e.id DESC LIMIT 1
  ) publication ON TRUE`;

// Pages waiting for the Admin: in Admin Review, or approved and not on WordPress as approved - never
// published, or approved again since. (A page published before these records began counts as done
// until it's approved again.)
//
// Each page's whole form is read, to say whether anything is missing, and the phone asks again every
// minute; so like listDrafts, one small question first - has anything this depends on changed? - and
// the pages only when it has. `summarize(rows)` turns them into the queue's items.
let queueCache = { fingerprint: null, items: null };
export async function listReviewQueue(summarize) {
  const db = await getDb();
  const stamp = await db.query(`
    SELECT
      (SELECT md5(string_agg(id || ':' || xmin::text, ',' ORDER BY id)) FROM drafts) AS drafts_fp,
      (SELECT md5(string_agg(id::text || ':' || name, ',' ORDER BY id)) FROM users) AS users_fp,
      (SELECT md5(string_agg(page_type || field_key || xmin::text, ',' ORDER BY page_type, field_key)) FROM field_settings) AS settings_fp,
      (SELECT md5(string_agg(page_type || field_key || xmin::text, ',' ORDER BY page_type, field_key)) FROM custom_fields) AS custom_fp,
      (SELECT max(id) FROM notifications) AS newest_notification,
      (SELECT max(id) FROM draft_events) AS newest_event
  `);
  const fingerprint = JSON.stringify(stamp.rows[0]);
  if (queueCache.items && queueCache.fingerprint === fingerprint) return queueCache.items;

  const { rows } = await db.query(`
    SELECT drafts.id, drafts.page_type, drafts.status, drafts.updated_at, drafts.wordpress_url, drafts.form_data_json,
           sent.*, approval.approved_by, approval.approved_at
    FROM drafts ${SENT_TO_ADMIN} ${LAST_APPROVED} ${LAST_PUBLISHED}
    WHERE drafts.status = 'admin_review'
       OR (drafts.status = 'approved'
           AND (drafts.wordpress_url IS NULL OR approval.approved_event_id > coalesce(publication.published_event_id, 0)))
    ORDER BY coalesce(CASE WHEN drafts.status = 'approved' THEN approval.approved_at ELSE sent.sent_at END, drafts.updated_at) DESC, drafts.id DESC
  `);
  const items = await summarize(rows);
  queueCache = { fingerprint, items };
  return items;
}

// The people and moments around one page, and the copy made when the interns handed it over.
export async function getReviewContext(draftId) {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT owner.name AS owner_name, drafts.source, drafts.assigned_to_user_id,
           sent.*, approval.*, publication.published_at, snapshot.form_data_json AS handed_over_json
    FROM drafts
    JOIN users owner ON owner.id = coalesce(drafts.assigned_to_user_id, drafts.created_by_user_id)
    ${SENT_TO_ADMIN} ${LAST_APPROVED} ${LAST_PUBLISHED}
    LEFT JOIN draft_review_snapshots snapshot ON snapshot.draft_id = drafts.id
    WHERE drafts.id = $1
  `, [draftId]);
  return rows[0] || null;
}

const ACTIVITY_LIMIT = 150;
const pageField = (key) => `(drafts.form_data_json::json)->>'${key}' AS ${key}`;

// Everything that moved a page or a blog lately, whoever did it: hand-offs with their notes, approvals and
// publishes, newest first. (The Activity panel on the desktop shows a person only their own - see
// listActivityForUser.) Notes are cut at 600 characters: the parser's can run to pages.
export async function listTeamActivity() {
  const db = await getDb();
  const { rows } = await db.query(`
    SELECT moves.*, actor.name AS by_name, actor.email = $1 AS by_parser, target.name AS to_name,
           COALESCE(NULLIF(blogs.title, ''), blogs.topic) AS blog_name, drafts.page_type, ${['university_name', 'program_name', 'spec_name', 'seo_title'].map(pageField).join(', ')}
    FROM (
      (SELECT 'n' || id AS id, id AS seq, draft_id, blog_id, type, left(message, 600) AS message, created_at,
              created_by_user_id AS by_user_id, recipient_role AS to_role, recipient_user_id AS to_user_id, NULL::text AS url
       FROM notifications ORDER BY id DESC LIMIT ${ACTIVITY_LIMIT})
      UNION ALL
      (SELECT 'e' || id, id, draft_id, blog_id, type, NULL::text, created_at, user_id, NULL::text, NULL::integer, url
       FROM draft_events ORDER BY id DESC LIMIT ${ACTIVITY_LIMIT})
    ) moves
    LEFT JOIN drafts ON drafts.id = moves.draft_id
    LEFT JOIN blogs ON blogs.id = moves.blog_id
    JOIN users actor ON actor.id = moves.by_user_id
    LEFT JOIN users target ON target.id = moves.to_user_id
    ORDER BY moves.created_at DESC, moves.seq DESC
    LIMIT ${ACTIVITY_LIMIT}
  `, [PARSER_USER_EMAIL]);
  return rows;
}
