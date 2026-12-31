-- What people changed in the wording of the blogs that Content Studio wrote (blog automation, phase 8): the examples that
-- its writing style learns from (server/blogStyle/collect.js). They're found when a blog goes to the Admin, and
-- replace the ones of the last time.
-- Additive only; safe to re-run.
CREATE TABLE IF NOT EXISTS blog_style_edits (
  id SERIAL PRIMARY KEY,
  blog_id INTEGER NOT NULL REFERENCES blogs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, -- in the blog, from its start
  part TEXT NOT NULL CHECK (part IN ('body', 'faq')),
  before_text TEXT NOT NULL,
  after_text TEXT NOT NULL,
  -- Only a figure, a protected fact or a keyword was changed. That isn't style, so it's counted and never an example.
  only_facts BOOLEAN NOT NULL,
  -- Who sent the blog to the Admin with it.
  user_id INTEGER NOT NULL REFERENCES users(id),
  -- An example that the Admin doesn't want to be learned from.
  left_out BOOLEAN NOT NULL DEFAULT false,
  created_at TEXT NOT NULL DEFAULT iso_now(),
  UNIQUE (blog_id, position)
);
