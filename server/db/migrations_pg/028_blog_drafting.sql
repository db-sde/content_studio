-- Content Studio writes the automated blogs' drafts itself (blog automation, phase 6). The job at Google does it
-- (server/blogDrafting/run.js), in small steps: whatever stops it, it goes on after the last step that's stored here,
-- so nothing is paid for twice.
-- Additive only; safe to re-run.

-- NULL: Content Studio changed the blog last, not a person.
ALTER TABLE blogs ALTER COLUMN updated_by_user_id DROP NOT NULL;

CREATE TABLE IF NOT EXISTS blog_drafting (
  blog_id INTEGER PRIMARY KEY REFERENCES blogs(id) ON DELETE CASCADE,
  -- Which draft of the blog this is. The steps of an earlier one don't count for it.
  round INTEGER NOT NULL DEFAULT 1,
  -- What's being done now, in words for the board: "Writing, 3 of 7".
  doing TEXT NOT NULL DEFAULT '',
  -- How often the blog was taken on since a step last worked. After a few times it waits for a person.
  tries INTEGER NOT NULL DEFAULT 0,
  -- Why it stopped, in words for the person.
  problem TEXT,
  -- Which run of the job has the blog, and until when. A run that was stopped halfway never gives it back itself.
  busy_run TEXT,
  busy_until TEXT,
  started_at TEXT NOT NULL DEFAULT iso_now()
);

CREATE TABLE IF NOT EXISTS blog_drafting_steps (
  blog_id INTEGER NOT NULL REFERENCES blogs(id) ON DELETE CASCADE,
  round INTEGER NOT NULL,
  step TEXT NOT NULL,
  result JSONB NOT NULL,
  finished_at TEXT NOT NULL DEFAULT iso_now(),
  PRIMARY KEY (blog_id, round, step)
);
