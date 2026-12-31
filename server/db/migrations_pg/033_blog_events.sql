-- When a blog was approved, and by whom (blog automation, phase 8): the Admin's phone shows it in Activity next to the
-- pages' approvals (reviewRepo.js), so it's kept in the same table. Like a notification (migration 026), a row is about
-- a page or a blog.
-- Additive only; safe to re-run.
ALTER TABLE draft_events ALTER COLUMN draft_id DROP NOT NULL;
ALTER TABLE draft_events ADD COLUMN IF NOT EXISTS blog_id INTEGER REFERENCES blogs(id) ON DELETE CASCADE;
ALTER TABLE draft_events DROP CONSTRAINT IF EXISTS draft_events_one_subject;
ALTER TABLE draft_events ADD CONSTRAINT draft_events_one_subject CHECK (num_nonnulls(draft_id, blog_id) = 1);
CREATE INDEX IF NOT EXISTS idx_draft_events_blog_id ON draft_events (blog_id) WHERE blog_id IS NOT NULL;
