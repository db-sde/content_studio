-- Each approved blog's own post in WordPress (blog automation, phase 9). The job at Google makes it, as a draft
-- (server/blogWordpress/send.js). A row is here from the first try until the Admin takes the approval back.
-- Additive only; safe to re-run.
CREATE TABLE IF NOT EXISTS blog_wordpress (
  blog_id INTEGER PRIMARY KEY REFERENCES blogs(id) ON DELETE CASCADE,

  -- The website it's on, and its number there. Stored as soon as WordPress has made it, so there's never a second one.
  site TEXT,
  post_id INTEGER,
  -- How it stood at the last look: WordPress's own word (draft, pending, future, private, publish, trash), 'gone' when it was
  -- deleted for good, 'other_site' since blogs go to another website than the one it's on, or 'no_access' since someone else
  -- was made its author, so that our login can't see it.
  post_status TEXT,
  -- What it had then: { title, mainImage, images, categories, tags }, the last two by name.
  details JSONB,
  -- Its address on the website. It only works for readers once the blog is live, and that's since `published_at`.
  address TEXT,
  published_at TEXT,

  -- The version of the blog that's in it. NULL until its SEO details are in it, too.
  sent_version INTEGER,
  sent_at TEXT,

  -- Why the last try failed or what's wrong with it, in words for the person.
  problem TEXT,
  -- A run of the job is busy with this blog until then.
  busy_until TEXT
);
