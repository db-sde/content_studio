-- What the checks of an automated blog found (blog automation, phase 6): for now the fact check, which compares every
-- figure with the knowledge base's facts (server/ai/blogFactCheck.js). One row per blog and check, the newest one.
-- Additive only; safe to re-run.

CREATE TABLE IF NOT EXISTS blog_checks (
  blog_id INTEGER NOT NULL REFERENCES blogs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  -- What it found. NULL until it's done for the first time.
  result JSONB,
  -- How many things in it a person should look at, for the board.
  to_look_at INTEGER NOT NULL DEFAULT 0,
  -- Which text it was: a blog whose text has another key now was changed since (textKey in blogsRepo.js).
  text_key TEXT,
  checked_at TEXT,
  -- Until when a check that's running now may take. One that's still here after that was stopped halfway.
  busy_until TEXT,
  -- Why the last one didn't work, in words for the person.
  problem TEXT,
  PRIMARY KEY (blog_id, kind)
);
