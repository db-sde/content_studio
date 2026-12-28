-- The knowledge base, continued: what the sync with Drive (server/kb/sync.js) has to tell the Admin.
-- Additive only; safe to re-run.

-- What was wrong with the list of documents itself when it was last read: folders that can't be opened, and
-- rows of the content sheet that have no document. { "lockedFolders": [...], "leftOut": [...] }
ALTER TABLE kb_state ADD COLUMN IF NOT EXISTS list_problems TEXT;

COMMENT ON COLUMN kb_pages.drive_revision IS
  'The version last seen: when the document was last edited in Drive or, for a page made in Content Studio, when its draft was.';
