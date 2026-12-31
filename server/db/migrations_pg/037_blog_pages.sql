-- Published automated blogs as pages of the knowledge base (blog automation, phase 9): later blogs link to them, and are
-- compared with them. Their text is read from WordPress (server/kb/blogPages.js). Additive only; safe to re-run.
ALTER TABLE kb_pages ADD COLUMN IF NOT EXISTS blog_id INTEGER UNIQUE REFERENCES blogs(id) ON DELETE CASCADE;

ALTER TABLE kb_pages DROP CONSTRAINT IF EXISTS kb_pages_source_check;
ALTER TABLE kb_pages ADD CONSTRAINT kb_pages_source_check CHECK (source IN ('drive', 'studio', 'blog'));

ALTER TABLE kb_pages DROP CONSTRAINT IF EXISTS kb_pages_one_source;
ALTER TABLE kb_pages ADD CONSTRAINT kb_pages_one_source CHECK (
  num_nonnulls(drive_file_id, draft_id, blog_id) = 1
  AND CASE source WHEN 'drive' THEN drive_file_id IS NOT NULL WHEN 'studio' THEN draft_id IS NOT NULL ELSE blog_id IS NOT NULL END
);

COMMENT ON COLUMN kb_pages.drive_revision IS
  'The version last seen: when the document was last edited in Drive or, for a page made in Content Studio, when its draft was. For an automated blog, when its post in WordPress was.';
