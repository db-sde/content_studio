-- What the Admin set for the automated blogs (blog automation, phase 7), in one row. For now that's about Copyscape,
-- which looks for a blog's text on other websites and is paid for every search (server/ai/blogCopies.js).
-- Additive only; safe to re-run.

CREATE TABLE IF NOT EXISTS blog_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- Which drafts Content Studio has checked by itself: every one for the first 30 days and then 1 in 5 if all were clean,
  -- every one, or 1 in 5 (COPYSCAPE_RULES in src/config/blogs.js).
  copyscape_rule TEXT NOT NULL DEFAULT 'first_month' CHECK (copyscape_rule IN ('first_month', 'every', 'one_in_five')),
  -- A blog with more copied text than this, in percent, is marked for the Senior.
  copyscape_limit INTEGER NOT NULL DEFAULT 15 CHECK (copyscape_limit BETWEEN 1 AND 99),
  -- Both NULL while nobody has changed anything.
  updated_by_user_id INTEGER REFERENCES users(id),
  updated_at TEXT
);
INSERT INTO blog_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
