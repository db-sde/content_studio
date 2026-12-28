-- The knowledge base, continued: Claude reads each page for its facts, summary and keywords
-- (server/kb/facts.js). Additive only; safe to re-run.

-- What Claude read when it last found this page's facts: the text, what the page is about, the
-- instructions and the model, as one key. A page whose key is another one by now is read again.
ALTER TABLE kb_pages ADD COLUMN IF NOT EXISTS facts_key TEXT;
-- When that didn't work: the key it was tried with, how many times, and why.
ALTER TABLE kb_pages ADD COLUMN IF NOT EXISTS facts_failed_key TEXT;
ALTER TABLE kb_pages ADD COLUMN IF NOT EXISTS facts_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kb_pages ADD COLUMN IF NOT EXISTS facts_error TEXT;

-- The batch of pages Claude is reading now, if any. Its answers can take up to a day, so it has to
-- survive a restart.
ALTER TABLE kb_state ADD COLUMN IF NOT EXISTS facts_batch_id TEXT;

-- The program is part of what makes a fact one fact: a university's page may give its MBA and its BBA
-- the same fee.
DROP INDEX IF EXISTS idx_kb_facts_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_facts_one_per_page
  ON kb_facts (source_page_id, fact_type, coalesce(program_id, 0), unit_or_period, coalesce(year, 0), normalized_value);
