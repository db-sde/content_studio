-- What Content Studio last wrote in a blog's row of the content sheet's "Blogs" tab (server/blogDocs/sheet.js): the
-- folder it links to, the blog's name and its stage. All empty before the blog has a row. A blog that differs from this
-- is due. With them, why the last try failed, in words for the person.
-- Writing a row changes the content sheet, which also has the list of the team's documents (the knowledge base). kb_state
-- keeps a fingerprint of that list, so that only a change to it has them all looked up again.
-- Additive only; safe to re-run.

ALTER TABLE blog_docs ADD COLUMN IF NOT EXISTS sheet_folder_id TEXT;
ALTER TABLE blog_docs ADD COLUMN IF NOT EXISTS sheet_name TEXT;
ALTER TABLE blog_docs ADD COLUMN IF NOT EXISTS sheet_stage TEXT;
ALTER TABLE blog_docs ADD COLUMN IF NOT EXISTS sheet_problem TEXT;
ALTER TABLE kb_state ADD COLUMN IF NOT EXISTS map_hash TEXT;
