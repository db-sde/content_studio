-- Micro app drafts a Senior had already given to an intern before assigning one handed the draft
-- over (see assignDraftTo in routes/drafts.js) were left in Senior Review, where their intern could
-- open them but not edit or send them on. Hand those over now, as assigning one does today: to Intern
-- Editing, with the intern they were given to. Only drafts never yet sent on by an intern (the micro
-- app credits its own Document Parser account, the draft's creator, as the submitter), and only for an
-- active intern. Safe to re-run: a handed-over draft is no longer in Senior Review.
UPDATE drafts d
SET status = 'intern_editing', prioritized_at = NULL, updated_at = iso_now()
FROM users u
WHERE d.source = 'parser'
  AND d.status = 'senior_review'
  AND d.assigned_to_user_id = u.id
  AND u.role = 'intern'
  AND u.deactivated_at IS NULL
  AND (d.submitted_by_user_id IS NULL OR d.submitted_by_user_id = d.created_by_user_id);
