-- Links to our own pages that a person didn't want in an automated blog (blog automation, phase 6). They aren't suggested
-- for that blog again. The suggestions themselves are the check 'links' in blog_checks (server/ai/blogLinks.js); one that a
-- person accepted is simply a link in the blog's text.
-- Additive only; safe to re-run.

CREATE TABLE IF NOT EXISTS blog_dropped_links (
  blog_id INTEGER NOT NULL REFERENCES blogs(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  PRIMARY KEY (blog_id, url)
);
