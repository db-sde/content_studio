// Single source of truth for "can this user edit this field right now" — consulted by App.jsx's
// per-field renderer and reused by the JSON slide-over's bulk-apply (Phase 6) so both paths
// enforce the exact same rule.
//
// Rules:
// - Senior or Admin: always true. Admin has every permission Senior has, plus the final
//   approve-and-publish step — never more locked than Senior, never less.
// - Intern, non-AI field, draft still with the Intern (intern_editing): true.
// - Intern, AI field: true only if the Senior has explicitly unlocked it for this draft
//   (allowInternAiEdit) AND the draft is still with the Intern - except fields marked
//   internWritable (University pages' AI fields, see schemas.js), which the Intern may always fill.
// - Intern, hand-filled field the Admin set to "Senior & Admin only" (internWritable false, see
//   config/fieldSettings.js): false.
// - Intern, AI field on a draft from the micro app (fromDocument): true while the draft is with them -
//   its text came from the Word document, not the AI, and correcting it is the Intern's job there.
// - Intern who isn't this draft's owner (isDraftOwner false): always false - they can read it, not edit it.
//   (A micro app page in the interns' bucket counts as every intern's - see isInInternBucket.)
// - Anything else (draft in senior_review/admin_review/approved, etc.): false for the Intern.
// - An image (IMAGE) on an approved draft: false for everyone - it's what gets published; reopen the
//   draft to change it.
// The interns' bucket: a page from the micro app that's with the interns (Intern Editing) but not yet
// any one intern's. The micro app doesn't know who should write it up, so any intern may open and edit
// it; the first to save changes takes it (claimFromBucket in routes/drafts.js), and from then on it's
// theirs alone, like any assigned draft. A Senior/Admin can still give it to a named intern.
export function isInInternBucket(draft) {
  return !!draft && draft.source === 'parser' && draft.status === 'intern_editing' && !draft.assigned_to_user_id;
}

export function canEditField(field, { role, draftStatus, allowInternAiEdit, isDraftOwner = true, fromDocument = false }) {
  if (field.type === 'IMAGE' && draftStatus === 'approved') return false;
  if (role === 'senior' || role === 'admin') return true;

  // An Intern may only edit a draft that is theirs - another Intern's work is read-only for them.
  if (!isDraftOwner) return false;

  const internHasTurn = draftStatus === 'intern_editing';
  if (!internHasTurn) return false;

  if (field.aiAssist) return !!field.internWritable || !!allowInternAiEdit || !!fromDocument;
  return field.internWritable !== false;
}

// Explains a locked field to an Intern — a plain grayed-out box with no reason reads as broken
// rather than as "wait for AI" or "wait for the Senior/Admin". Mirrors canEditField's exact
// branches so the two can never disagree about whether/why a field is locked. Returns null when
// editable.
export function getLockReason(field, { role, draftStatus, allowInternAiEdit, isDraftOwner = true, fromDocument = false }) {
  if (field.type === 'IMAGE' && draftStatus === 'approved') return 'Approved - reopen to change';
  if (role === 'senior' || role === 'admin') return null;
  if (!isDraftOwner) return 'Assigned to another intern';
  if (draftStatus === 'admin_review') return 'With Admin for review';
  if (draftStatus !== 'intern_editing') return 'With Senior for review';
  if (field.aiAssist && !field.internWritable && !allowInternAiEdit && !fromDocument) return 'AI-generated field';
  if (!field.aiAssist && field.internWritable === false) return 'Filled by Senior/Admin';
  return null;
}
