-- "Find the rules" in Blogs > Style learning (blog automation, phase 8): the rules for blogs that Claude found behind the
-- examples of migration 034, and what the Admin decided about them (server/repositories/blogStyleRulesRepo.js). The rules in
-- use are in the style version itself: editorial_style_versions.style_json, under "blogs".
-- Additive only; safe to re-run.
CREATE TABLE IF NOT EXISTS blog_style_proposals (
  id SERIAL PRIMARY KEY,
  -- open: Claude is looking for them, or they wait for the Admin. turned_on: they became a version. taken_back: the Admin
  -- went back to the rules before that version.
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'turned_on', 'taken_back')),
  busy_until TEXT, -- while Claude is looking
  problem TEXT, -- why the last try didn't work
  rules JSONB, -- [{ rule, state: new | changed | same, was, examples: [blog_style_edits.id] }]
  edit_ids INTEGER[], -- all the examples that Claude read for them
  found_at TEXT,
  version_id INTEGER REFERENCES editorial_style_versions(id), -- the version they became
  rules_before JSONB, -- the rules for blogs before it
  user_id INTEGER NOT NULL REFERENCES users(id), -- who asked for them last
  created_at TEXT NOT NULL DEFAULT iso_now()
);
-- One at a time.
CREATE UNIQUE INDEX IF NOT EXISTS blog_style_proposals_open ON blog_style_proposals (status) WHERE status = 'open';

-- The version that was turned on when this edit had been looked at. It then no longer counts as a new one.
ALTER TABLE blog_style_edits ADD COLUMN IF NOT EXISTS version_id INTEGER REFERENCES editorial_style_versions(id);
