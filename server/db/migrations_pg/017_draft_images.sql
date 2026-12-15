-- Hero / Certificate images on drafts (server/routes/draftImages.js). A field holds the image's
-- Cloudinary address; this table remembers, per draft and address:
--   - what was uploaded (file name, size, pixel size, type) for the editor to show - NULL for an
--     image that arrived another way (sent from the micro app);
--   - the WordPress media item it became when the page was published, on which site, so a
--     re-publish with the same image reuses it instead of adding another copy to the media library.
-- Additive only; safe to re-run.
CREATE TABLE IF NOT EXISTS draft_images (
  draft_id TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  field_key TEXT,
  filename TEXT,
  bytes INTEGER,
  width INTEGER,
  height INTEGER,
  mime TEXT,
  uploaded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT iso_now(),
  wp_site TEXT,
  wp_attachment_id INTEGER,
  wp_attached_at TEXT,
  PRIMARY KEY (draft_id, url)
);
