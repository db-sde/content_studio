-- Pages from the micro app now land in the interns' bucket - Intern Editing with no intern yet, which
-- any intern may open and edit, the first to save taking it (isInInternBucket in
-- src/utils/permissions.js) - instead of waiting in Senior Review for a Senior to pick an intern.

-- Every intern is told when one arrives: a notification type of its own.
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('sent_to_senior', 'reverted_to_intern', 'sent_to_admin', 'reverted_to_senior',
                  'assigned_to_intern', 'unassigned_from_intern', 'sent_to_interns'));

-- Pages already waiting in Senior Review that no intern has had yet go to the bucket too. Only those
-- never sent on by an intern (the micro app credits its own Document Parser account, the draft's
-- creator, as the submitter) and given to no one (016 handed over the ones given to an intern).
-- Safe to re-run: a moved draft is no longer in Senior Review.
UPDATE drafts
SET status = 'intern_editing', prioritized_at = NULL, updated_at = iso_now()
WHERE source = 'parser'
  AND status = 'senior_review'
  AND assigned_to_user_id IS NULL
  AND (submitted_by_user_id IS NULL OR submitted_by_user_id = created_by_user_id);
