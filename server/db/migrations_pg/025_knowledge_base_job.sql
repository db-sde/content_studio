-- The knowledge base, continued: what one server asks for and another one does. The app shows the Admin's screen
-- and publishes pages, while the sync itself may run somewhere else (server/kb/sync.js). Additive only; safe to
-- re-run.

-- An Admin pressed "Sync now", and no sync has started since.
ALTER TABLE kb_state ADD COLUMN IF NOT EXISTS full_sync_asked_at TEXT;
-- Drafts that went live since the last sync, to be taken in at the next one.
ALTER TABLE kb_state ADD COLUMN IF NOT EXISTS published_draft_ids TEXT[] NOT NULL DEFAULT '{}';
-- Claude couldn't be asked for facts the last time (no credit, a wrong key, an outage): one page goes first.
ALTER TABLE kb_state ADD COLUMN IF NOT EXISTS facts_one_page_first BOOLEAN NOT NULL DEFAULT false;
