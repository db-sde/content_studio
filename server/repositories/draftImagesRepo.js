import { getDb } from '../db/index.js';

// See migrations_pg/017_draft_images.sql.

export async function recordUploadedImage({ draftId, url, fieldKey, filename, bytes, width, height, mime, userId }) {
  const db = await getDb();
  await db.query(`
    INSERT INTO draft_images (draft_id, url, field_key, filename, bytes, width, height, mime, uploaded_by_user_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    ON CONFLICT (draft_id, url) DO UPDATE SET field_key = EXCLUDED.field_key, filename = EXCLUDED.filename, bytes = EXCLUDED.bytes,
      width = EXCLUDED.width, height = EXCLUDED.height, mime = EXCLUDED.mime, uploaded_by_user_id = EXCLUDED.uploaded_by_user_id
  `, [draftId, url, fieldKey, filename, bytes, width, height, mime, userId]);
}

// What the editor shows for each image of a draft: { url, fieldKey, filename, bytes, width, height, mime }.
export async function listDraftImages(draftId) {
  const db = await getDb();
  const { rows } = await db.query(
    'SELECT url, field_key, filename, bytes, width, height, mime FROM draft_images WHERE draft_id = $1 AND filename IS NOT NULL',
    [draftId]
  );
  return rows.map(r => ({ url: r.url, fieldKey: r.field_key, filename: r.filename, bytes: r.bytes, width: r.width, height: r.height, mime: r.mime }));
}

// { url: attachmentId } for the images of a draft already sent to this WordPress site.
export async function getRememberedAttachments(draftId, site) {
  const db = await getDb();
  const { rows } = await db.query(
    'SELECT url, wp_attachment_id FROM draft_images WHERE draft_id = $1 AND wp_site = $2 AND wp_attachment_id IS NOT NULL',
    [draftId, site]
  );
  return Object.fromEntries(rows.map(r => [r.url, Number(r.wp_attachment_id)]));
}

export async function rememberAttachment({ draftId, url, fieldKey, site, attachmentId }) {
  const db = await getDb();
  await db.query(`
    INSERT INTO draft_images (draft_id, url, field_key, wp_site, wp_attachment_id, wp_attached_at)
    VALUES ($1, $2, $3, $4, $5, iso_now())
    ON CONFLICT (draft_id, url) DO UPDATE SET wp_site = EXCLUDED.wp_site, wp_attachment_id = EXCLUDED.wp_attachment_id,
      wp_attached_at = EXCLUDED.wp_attached_at, field_key = COALESCE(draft_images.field_key, EXCLUDED.field_key)
  `, [draftId, url, fieldKey, site, attachmentId]);
}
