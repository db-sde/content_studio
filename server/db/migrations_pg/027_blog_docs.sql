-- Each automated blog's Google Doc, in a folder of its own in Google Drive (server/blogDocs/sync.js). Apart from
-- blogs, because the job at Google writes this and people write that.
-- Additive only; safe to re-run.

CREATE TABLE IF NOT EXISTS blog_docs (
  blog_id INTEGER PRIMARY KEY REFERENCES blogs(id) ON DELETE CASCADE,

  -- The folder's id is chosen and stored before the folder is made, so that trying again can't make a second one.
  -- Google doesn't allow that for a Doc: one that was made without its id getting here is found by its label.
  folder_id TEXT,
  doc_id TEXT UNIQUE,

  -- What's in the Doc: the blog's version, and marks (hashes) of the text sent to Google and of the same text as
  -- Google gives it back.
  synced_version INTEGER,
  synced_at TEXT,
  sent_hash TEXT,
  doc_hash TEXT,
  -- When Google says the Doc last changed, as far as we've looked at it.
  doc_modified_at TEXT,

  -- Someone changed the text in the Doc itself. What it says now, until a person pulls it into Content Studio.
  -- While this is here, nothing is written to the Doc.
  drive_copy JSONB,
  drive_hash TEXT,
  drive_changed_at TEXT,
  drive_changed_by TEXT NOT NULL DEFAULT '',

  -- Why the last try failed, in words for the person. It's tried again at every run of the job.
  problem TEXT,
  -- A run of the job is busy with this blog until then.
  busy_until TEXT
);
