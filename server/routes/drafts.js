import { Router } from 'express';
import { getDb } from '../db/index.js';
import { asyncRoute } from '../middleware/errorHandler.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { imageGenerationLimiter } from '../middleware/limits.js';
import { requireAiBudget } from '../ai/budget.js';
import { createDraft, getDraftById, getDraftStatusInfo, getDraftOwnerId, listDrafts, updateDraftFormData, updateDraftStatus, setAllowInternAiEdit, setDraftPriority, setDraftSubmittedBy, setDraftAssignee, claimDraftFromBucket, setWordpressPublishInfo, deleteDraft } from '../repositories/draftsRepo.js';
import { getUserById, listActiveInterns } from '../repositories/usersRepo.js';
import { generateAllAiFields } from '../ai/batchGenerate.js';
import { getGenerationLogsByDraft, getGenerationUsageForDraft } from '../repositories/generationLogsRepo.js';
import { getEvaluationLogsByDraft, getEvaluationUsageForDraft } from '../repositories/evaluationLogsRepo.js';
import { getFieldRecordsByDraft } from '../repositories/fieldRecordsRepo.js';
import { computeCostUsdForUsage, usdToInr } from '../ai/pricing.js';
import { canEditFieldServer } from '../utils/serverPermissions.js';
import { isInInternBucket } from '../../src/utils/permissions.js';
import { validateFactsOnly, validateState, transformToACF } from '../../src/config/schemas.js';
import { createNotification, listDraftRemarks } from '../repositories/notificationsRepo.js';
import { recordDraftEvent } from '../repositories/reviewRepo.js';
import { publishDraftToWordPress } from '../integrations/wordpressClient.js';
import { pageTitle } from '../integrations/wordpressAcf.js';
import { generateImages, getGenerationStatus, getImageHistory, regenerateImage, getCurrentPrompt, patchPrompt, deleteImage } from '../integrations/imagePipelineClient.js';
import { upsertDirectoryEntry } from '../repositories/directoryRepo.js';
import { getEffectiveSchemas, getPublishSchemas } from '../repositories/fieldSettingsRepo.js';
import { listUniversities } from '../repositories/universitiesRepo.js';
import { UNIVERSITY_ID_KEY, UNIVERSITY_NAME_KEY, hasUniversity, universityIdOf, isUniversityUnmatched, needsUniversityLink, linkUniversity } from '../../src/config/universities.js';
import { aiFieldsOf, fieldsOutOfInternReach } from '../../src/config/fieldSettings.js';
import crypto from 'node:crypto';
import { withTransaction } from '../db/pgPool.js';
import { getInitialState } from '../../src/config/schemas.js';
import { isSummaryPageType, SUMMARY_AI_FIELDS, readingTimeOf } from '../../src/config/summaryPages.js';
import { generateSummaryFields, generateSummary, generateSeo } from '../ai/blogSummary.js';
import { acceptSummaryDocument, documentText, safeFilename, UPLOAD_SOURCE } from '../integrations/summaryDocument.js';
import { queueChatbotSync } from '../integrations/chatbotSync.js';
import { readPublishedPage } from '../kb/sync.js';
import { registerDraftImageRoutes } from './draftImages.js';
import { getRememberedAttachments, rememberAttachment } from '../repositories/draftImagesRepo.js';
import { config } from '../config.js';

export const draftsRouter = Router();

const DRAFT_ID_RE = /^draft_\d+$/;

// The field holding this page type's display title varies (a university's name field isn't a
// course's) — shared by the directory-entry upsert on approve (below) and the
// publish-to-wordpress route further down.
const TITLE_FIELD_BY_PAGE_TYPE = {
  university: 'university_name',
  course: 'program_name',
  specialization: 'spec_name',
  blog: 'seo_title',
  category: 'seo_title'
};

const DRAFT_STATUSES = ['intern_editing', 'senior_review', 'admin_review', 'approved'];

// Notification to raise when an Admin force-sets a draft directly to this status via the
// 'admin-set-status' override below (bypassing the normal named hand-off actions) — same
// recipient logic as the closest-matching named action, so the affected role still finds out even
// when the Admin skipped the usual path to get there. No entry for 'admin_review'/'approved': the
// Admin doing this already knows (nothing to notify about their own action), and nothing "sent" a
// draft to Approved in the hand-off sense.
const ADMIN_OVERRIDE_NOTIFY = {
  intern_editing: (draft) => ({ type: 'reverted_to_intern', ...internRecipientOf(draft) }),
  senior_review: () => ({ type: 'reverted_to_senior', recipientRole: 'senior' })
};

// Applied after ANY transition (a named STATUS_ACTIONS entry or the Admin override) that lands a
// university/course draft on 'approved' — feeds the searchable Linked University/Linked Course
// dropdowns. Idempotent (ON CONFLICT DO UPDATE), so re-running it for an already-approved draft
// just refreshes the same row rather than duplicating it.
async function upsertDirectoryIfApproved(draft, updated) {
  if (updated.status !== 'approved') return;
  const titleField = TITLE_FIELD_BY_PAGE_TYPE[draft.page_type];
  if (!titleField || !['university', 'course'].includes(draft.page_type)) return;
  const displayName = updated.form_data[titleField];
  if (!displayName) return;
  // A course's own university_name disambiguates it from a same-named course at a different
  // university (e.g. two universities both approved as "MBA in Finance") — null for universities,
  // which have nothing above them to disambiguate against.
  const secondaryLabel = draft.page_type === 'course' ? (updated.form_data.university_name || null) : null;
  await upsertDirectoryEntry({ draftId: draft.id, pageType: draft.page_type, displayName, secondaryLabel });
}

function notFound() {
  const err = new Error('Draft not found'); err.status = 404; return err;
}

// Why an incomplete draft can't move on. An older draft can look finished and still have a university
// that was typed in before the shared list existed, so that one is named.
function incompleteError(draft, { invalidFields }, message = 'This draft still has required fields missing') {
  const unmatched = invalidFields[UNIVERSITY_NAME_KEY] && isUniversityUnmatched(draft.form_data);
  const err = new Error(unmatched ? `Pick this page's university from the list first - "${draft.form_data[UNIVERSITY_NAME_KEY]}" isn't matched to it yet` : message);
  err.status = 409;
  return err;
}

async function loadDraftOr404(id) {
  if (!DRAFT_ID_RE.test(id)) throw notFound();
  const draft = await getDraftById(id);
  if (!draft) throw notFound();
  return draft;
}

// A draft belongs to one Intern at a time: whoever a Senior/Admin assigned it to, or - if it was
// never assigned - whoever created it (see getDraftOwnerId). A revert-to-intern notification goes
// to exactly that user. Interns may only edit drafts they own; a different Intern can still open one
// to read it, but not change it. Seniors and Admins are never restricted - they review and edit
// every draft by design. A micro app page in the interns' bucket is every intern's until one of them
// takes it (claimFromBucket).
function isDraftOwnerOrNotIntern(user, draft) {
  return user.role !== 'intern' || getDraftOwnerId(draft) === user.id || isInInternBucket(draft);
}

// An intern working on a page in the interns' bucket takes it: from now on it's theirs alone, like a
// draft assigned to them. Called before their first change is written (a save, an image, Generate
// All, sending it on). Anyone else, or a draft not in the bucket, is returned unchanged. If another
// intern took it a moment earlier, says so (409) rather than writing over their work.
async function claimFromBucket(user, draft) {
  if (user.role !== 'intern' || !isInInternBucket(draft)) return draft;
  const claimed = await claimDraftFromBucket(draft.id, user.id);
  if (claimed) return claimed;
  throw await takenByAnotherIntern(draft.id);
}

// The error for an intern whose change to a micro app page lost the race: someone else has it now.
async function takenByAnotherIntern(draftId) {
  const latest = await getDraftById(draftId);
  const holder = latest?.assigned_to_user_id ? await getUserById(latest.assigned_to_user_id) : null;
  const err = new Error(`${holder?.name || 'Another intern'} has already picked up this page - it's theirs now, so your changes weren't saved.`);
  err.status = 409;
  err.code = 'taken_by_another_intern';
  return err;
}

// Who to tell when a draft comes back to the interns: its intern - or, for a micro app page no intern
// has taken yet, every intern (it's back in their bucket).
function internRecipientOf(draft) {
  return draft.source === 'parser' && !draft.assigned_to_user_id
    ? { recipientRole: 'intern' }
    : { recipientUserId: getDraftOwnerId(draft) };
}

// Hero / Certificate image uploads (GET /:id/images, POST /:id/images/:fieldKey) - see draftImages.js.
registerDraftImageRoutes(draftsRouter, { loadDraftOr404, isDraftOwnerOrNotIntern, claimFromBucket });

function assertCanActAsOwner(user, draft) {
  if (!isDraftOwnerOrNotIntern(user, draft)) {
    const err = new Error('This draft belongs to another intern - only the intern it is assigned to can edit it');
    err.status = 403;
    throw err;
  }
}

draftsRouter.get('/', asyncRoute(async (req, res) => {
  res.json({ drafts: await listDrafts() });
}));

// Interns a Senior/Admin can hand a draft to - registered before '/:id' so "assignable-interns"
// isn't swallowed by the draft-id route.
draftsRouter.get('/assignable-interns', asyncRoute(async (req, res) => {
  if (!['senior', 'admin'].includes(req.currentUser.role)) {
    const err = new Error('Only a senior or admin can assign drafts'); err.status = 403; throw err;
  }
  res.json({ interns: await listActiveInterns() });
}));

draftsRouter.post('/', asyncRoute(async (req, res) => {
  const { pageType } = req.body || {};
  if (!pageType) {
    const err = new Error('pageType is required'); err.status = 400; throw err;
  }

  const id = `draft_${Date.now()}`;
  const draft = await createDraft({ id, pageType, formData: {}, createdByUserId: req.currentUser.id });
  res.json({ draft });
}));

// Bulk actions on the drafts selected in the Saved Drafts list - one request for the lot, each draft
// checked by the same rules as its single-draft action, so one draft failing (say, required fields
// missing for Approved) doesn't stop the rest. Body: { ids, action, ... }:
//   - action 'delete': deletes them (an Intern only their own, as for a single draft).
//   - action 'move': `targetStatus` and/or `assignTo` (an intern's user id, or null to clear the
//     assignment). An Admin can move a draft to any status; a Senior only the ways they can move one
//     draft (Intern Editing -> Senior Review -> Admin Review, or back to Intern Editing), never to
//     Approved. Both together hand drafts to an intern at a stage - e.g.
//     "Intern Editing, with Harshita". The intern is assigned first (a micro app page sent to Intern
//     Editing with no intern goes to the interns' bucket), which is allowed for an approved draft too
//     because the same move takes it out of Approved. The intern is told once per draft, not twice.
// Returns { done: [id], unchanged: [id], failed: [{ id, error }] }.
const BULK_LIMIT = 500;
// The status moves a Senior can make one draft at a time, as the named action each one is.
const SENIOR_MOVES = {
  'intern_editing>senior_review': 'send-to-senior',
  'senior_review>admin_review': 'send-to-admin',
  'senior_review>intern_editing': 'revert-to-intern'
};
const STATUS_WORDS = { intern_editing: 'Intern Editing', senior_review: 'Senior Review', admin_review: 'Admin Review', approved: 'Approved' };
draftsRouter.post('/bulk', asyncRoute(async (req, res) => {
  const { ids, action, targetStatus, message } = req.body || {};
  const hasAssign = Object.prototype.hasOwnProperty.call(req.body || {}, 'assignTo');
  const assignTo = req.body?.assignTo ?? null;
  const role = req.currentUser.role;
  if (!Array.isArray(ids) || !ids.length || ids.length > BULK_LIMIT || !ids.every(id => typeof id === 'string')) {
    const err = new Error(`ids must be a list of 1-${BULK_LIMIT} draft ids`); err.status = 400; throw err;
  }
  if (action === 'move') {
    if (!['senior', 'admin'].includes(role)) {
      const err = new Error('Only a senior or admin can move or assign drafts'); err.status = 403; throw err;
    }
    if (!targetStatus && !hasAssign) {
      const err = new Error('Choose a status, an intern, or both'); err.status = 400; throw err;
    }
    if (targetStatus && !DRAFT_STATUSES.includes(targetStatus)) {
      const err = new Error(`targetStatus must be one of: ${DRAFT_STATUSES.join(', ')}`); err.status = 400; throw err;
    }
    if (targetStatus === 'approved' && role !== 'admin') {
      const err = new Error('Only an admin can approve drafts'); err.status = 403; throw err;
    }
    if (hasAssign && targetStatus === 'approved') {
      const err = new Error('An approved draft has no intern - choose another status to assign an intern'); err.status = 400; throw err;
    }
  } else if (action !== 'delete') {
    const err = new Error('action must be "delete" or "move"'); err.status = 400; throw err;
  }

  const done = [], unchanged = [], failed = [];
  for (const id of [...new Set(ids)]) {
    try {
      let draft = await getDraftById(id);
      if (!draft) { const err = new Error('Draft not found'); err.status = 404; throw err; }
      if (action === 'delete') {
        assertMayDelete(draft, req.currentUser);
        await deleteDraft(id);
        done.push(id);
        continue;
      }
      const moveStatus = targetStatus && targetStatus !== draft.status;
      const sameAssignee = hasAssign && (draft.assigned_to_user_id ?? null) === (assignTo === null ? null : Number(assignTo));
      // Re-picking a micro app draft's intern still hands it over (see assignDraftTo), as in the Intern column.
      const doAssign = hasAssign && (!sameAssignee || (!targetStatus && assignTo !== null && awaitsHandOver(draft)));
      if (!moveStatus && !doAssign) { unchanged.push(id); continue; }
      // A Senior moves drafts only the ways they can one by one (SENIOR_MOVES), checked before
      // anything changes - with the intern this move assigns, if any, already counted.
      let seniorMove = null;
      if (moveStatus && role !== 'admin') {
        seniorMove = SENIOR_MOVES[`${draft.status}>${targetStatus}`];
        if (!seniorMove) {
          const err = new Error(`A senior can't move a draft from ${STATUS_WORDS[draft.status]} to ${STATUS_WORDS[targetStatus]} - an Admin can`); err.status = 403; throw err;
        }
        await checkStatusAction(doAssign ? { ...draft, assigned_to_user_id: assignTo === null ? null : Number(assignTo) } : draft, seniorMove, req.currentUser);
      }
      let ownerChanged = false;
      // An approved draft may be reassigned here because this same move takes it out of Approved.
      if (doAssign) ({ draft, ownerChanged } = await assignDraftTo(draft, assignTo, req.currentUser, { leavingApproved: moveStatus, handOver: !targetStatus }));
      // The new intern was just told about the hand-off; a second "sent back to you" is noise.
      const notify = !(ownerChanged && targetStatus === 'intern_editing');
      if (seniorMove) await applyStatusAction(draft, seniorMove, req.currentUser, { message, notify });
      else if (moveStatus) await adminSetStatus(draft, targetStatus, req.currentUser, { message, notify });
      done.push(id);
    } catch (e) {
      if (!e.status || e.status >= 500) console.error(`[drafts] bulk ${action} failed for ${id}:`, e.message);
      failed.push({ id, error: e.message });
    }
  }
  res.json({ done, unchanged, failed });
}));

draftsRouter.get('/:id', asyncRoute(async (req, res) => {
  res.json({ draft: await loadDraftOr404(req.params.id) });
}));

// --- Blog & Category Summary (see src/config/summaryPages.js) ----------------------------------------
// A writer uploads the page as a Word file; the app reads its text, writes the summary and the SEO
// title/description, and creates the draft - with the document kept alongside it - in the uploader's
// hands, like a draft they started themselves.
//
// `uploadKey` (sent by the browser, from the file's name, size and date) makes the upload safe to send
// twice: the same user uploading the same file for the same page type gets the draft it already made,
// not a second one - and a second request arriving while the first is still writing waits for it
// instead of paying for the AI again.
const summaryUploadsInFlight = new Map();

draftsRouter.post(
  '/summary-upload',
  rateLimit({ windowMs: 5 * 60 * 1000, max: 10, keyFn: (req) => req.currentUser.id }),
  requireAiBudget,
  acceptSummaryDocument,
  asyncRoute(async (req, res) => {
    const pageType = String(req.body?.pageType || '');
    if (!isSummaryPageType(pageType)) {
      const err = new Error('Choose whether this is a blog post or a category page.'); err.status = 400; throw err;
    }
    if (!req.file) {
      const err = new Error('Choose a Word document (.docx) to summarize.'); err.status = 400; throw err;
    }
    const key = String(req.body?.uploadKey || '') || crypto.createHash('sha256').update(req.file.buffer).digest('hex');
    const sourceRef = crypto.createHash('sha256').update(`${req.currentUser.id}|${pageType}|${key}`).digest('hex').slice(0, 40);

    const db = await getDb();
    const existingDraft = async () => {
      const { rows } = await db.query('SELECT id FROM drafts WHERE source = $1 AND source_ref = $2', [UPLOAD_SOURCE, sourceRef]);
      return rows[0] ? getDraftById(rows[0].id) : null;
    };
    const already = await existingDraft();
    if (already) {
      res.json({ draft: already, existed: true });
      return;
    }

    let job = summaryUploadsInFlight.get(sourceRef);
    if (!job) {
      job = (async () => {
        const text = await documentText(req.file.buffer);
        const id = `draft_${Date.now()}${Math.floor(Math.random() * 1000)}`;
        const { fields, seoError } = await generateSummaryFields({ draftId: id, pageType, text });
        const formData = { ...getInitialState(pageType), ...fields };
        if (pageType === 'blog') formData.reading_time = readingTimeOf(text);
        // What the AI wrote, kept so the editor can tell a field changed by hand before replacing it.
        formData.generated_values = { ...fields };
        const filename = safeFilename(req.file.originalname);
        try {
          await withTransaction(async (client) => {
            await client.query(`
              INSERT INTO drafts (id, page_type, form_data_json, created_by_user_id, last_edited_by_user_id, source, source_ref, source_filename)
              VALUES ($1, $2, $3, $4, $4, $5, $6, $7)
            `, [id, pageType, JSON.stringify(formData), req.currentUser.id, UPLOAD_SOURCE, sourceRef, filename]);
            await client.query('INSERT INTO draft_source_documents (draft_id, filename, content) VALUES ($1, $2, $3)', [id, filename, req.file.buffer]);
          });
        } catch (e) {
          const raced = e.code === '23505' ? await existingDraft() : null; // the same upload, finished first
          if (raced) return { draft: raced, existed: true, seoError: null };
          throw e;
        }
        return { draft: await getDraftById(id), existed: false, seoError };
      })().finally(() => summaryUploadsInFlight.delete(sourceRef));
      summaryUploadsInFlight.set(sourceRef, job);
    }
    const result = await job;
    res.status(result.existed ? 200 : 201).json(result);
  })
);

// Rewrites one of the summary page's AI fields from its stored document. Allowed to whoever may edit
// that field and holds the draft right now (the owner while it's with the intern, the senior during
// senior review, the admin during admin review) - the same rule as the other AI fields. Returns the
// new text; the editor puts it in the field and saves as usual.
const SUMMARY_STAGE_BY_ROLE = { senior: 'senior_review', admin: 'admin_review' };

draftsRouter.post(
  '/:id/summary-regenerate',
  rateLimit({ windowMs: 5 * 60 * 1000, max: 40, keyFn: (req) => req.currentUser.id }),
  requireAiBudget,
  asyncRoute(async (req, res) => {
    const draft = await loadDraftOr404(req.params.id);
    if (!isSummaryPageType(draft.page_type)) {
      const err = new Error('Only blog and category summaries are regenerated this way'); err.status = 400; throw err;
    }
    const fieldKey = String(req.body?.fieldKey || '');
    if (!SUMMARY_AI_FIELDS.includes(fieldKey)) {
      const err = new Error('fieldKey must be complete_page_summary, seo_title or meta_description'); err.status = 400; throw err;
    }
    const isOwner = isDraftOwnerOrNotIntern(req.currentUser, draft) && (req.currentUser.role === 'intern' || getDraftOwnerId(draft) === req.currentUser.id);
    const holdsIt = draft.status === 'intern_editing' ? isOwner : draft.status === SUMMARY_STAGE_BY_ROLE[req.currentUser.role];
    const schema = (await getEffectiveSchemas())[draft.page_type];
    const mayEdit = canEditFieldServer(draft.page_type, fieldKey, {
      role: req.currentUser.role, draftStatus: draft.status, allowInternAiEdit: !!draft.allow_intern_ai_edit, isDraftOwner: isDraftOwnerOrNotIntern(req.currentUser, draft)
    }, schema);
    if (!holdsIt || !mayEdit) {
      const err = new Error('This draft is not with you right now, so its fields can\'t be regenerated'); err.status = 403; throw err;
    }

    const db = await getDb();
    const { rows } = await db.query('SELECT content FROM draft_source_documents WHERE draft_id = $1', [draft.id]);
    if (!rows[0]) {
      const err = new Error('The original document isn\'t stored with this draft, so this field can\'t be regenerated.'); err.status = 409; throw err;
    }
    const text = await documentText(Buffer.from(rows[0].content));
    const value = fieldKey === 'complete_page_summary'
      ? await generateSummary({ draftId: draft.id, pageType: draft.page_type, text })
      : (await generateSeo({ draftId: draft.id, pageType: draft.page_type, text }))[fieldKey];
    res.json({ fieldKey, value });
  })
);

// Cheap status check for the open-draft poll (see getDraftStatusInfo) - everything the client
// compares, none of the draft's content.
draftsRouter.get('/:id/status', asyncRoute(async (req, res) => {
  if (!DRAFT_ID_RE.test(req.params.id)) throw notFound();
  const info = await getDraftStatusInfo(req.params.id);
  if (!info) throw notFound();
  res.json(info);
}));

// Server-side backstop for field-level locking: the UI already disables locked inputs and the
// JSON edit-mode already filters its bulk-apply through canEditField, but until now nothing
// stopped a direct PUT from overwriting a locked field (e.g. an Intern editing an AI field, or
// anyone editing at all once a draft has left intern_editing). Any key the caller isn't allowed
// to touch is silently kept at its current value rather than rejecting the whole save — a normal
// autosave from a partially-locked form legitimately includes unchanged locked-field values.
draftsRouter.put('/:id', asyncRoute(async (req, res) => {
  const draft = await loadDraftOr404(req.params.id);
  const { formData } = req.body || {};
  if (!formData || typeof formData !== 'object') {
    const err = new Error('formData is required'); err.status = 400; throw err;
  }

  const permissionCtx = {
    role: req.currentUser.role,
    draftStatus: draft.status,
    allowInternAiEdit: !!draft.allow_intern_ai_edit,
    isDraftOwner: isDraftOwnerOrNotIntern(req.currentUser, draft),
    // A micro app draft's text fields hold the Word document's text, which its Intern corrects.
    fromDocument: draft.source === 'parser'
  };

  const schema = (await getEffectiveSchemas())[draft.page_type];
  let safeFormData = { ...draft.form_data };
  const skippedKeys = [];
  let appliedChanges = 0;
  const pickedUniversity = hasUniversity(draft.page_type) && UNIVERSITY_ID_KEY in formData
    && universityIdOf(formData) !== universityIdOf(draft.form_data);
  Object.keys(formData).forEach(key => {
    if (key === UNIVERSITY_ID_KEY) return; // goes with the name - below
    const incoming = formData[key];
    const changed = JSON.stringify(incoming) !== JSON.stringify(draft.form_data[key]);
    if (!changed) return;
    if (canEditFieldServer(draft.page_type, key, permissionCtx, schema)) {
      safeFormData[key] = incoming;
      appliedChanges++;
    } else {
      skippedKeys.push(key);
    }
  });

  // The university's id and name are one field to the caller - whoever may change the name picks the
  // id - and they're made to agree with the shared list here, whatever was sent (see linkUniversity).
  if (pickedUniversity) {
    if (canEditFieldServer(draft.page_type, UNIVERSITY_NAME_KEY, permissionCtx, schema)) {
      safeFormData[UNIVERSITY_ID_KEY] = universityIdOf(formData);
      appliedChanges++;
    } else if (!skippedKeys.includes(UNIVERSITY_NAME_KEY)) {
      skippedKeys.push(UNIVERSITY_NAME_KEY);
    }
  }
  if (appliedChanges > 0 && hasUniversity(draft.page_type) && needsUniversityLink(draft.form_data, safeFormData)) {
    safeFormData = linkUniversity(draft.form_data, safeFormData, await listUniversities());
    const same = (key) => JSON.stringify(safeFormData[key]) === JSON.stringify(draft.form_data[key]);
    if (Object.keys({ ...draft.form_data, ...safeFormData }).every(same)) appliedChanges = 0;
  }

  // Nothing the caller is allowed to change actually differs from what's stored - don't write. The
  // client autosaves on a timer whether or not anything was typed, and every one of those used to
  // rewrite the whole draft and bump its updated_at (which also made "Last Edited" lie and reshuffled
  // the list order). Skipping the write keeps both the database quiet and the timestamp honest.
  if (appliedChanges === 0) {
    // An intern whose changes to a micro app page were all refused because another intern picked it up
    // first is told so - otherwise their autosave would quietly drop the work.
    if (skippedKeys.length && req.currentUser.role === 'intern' && draft.source === 'parser'
      && draft.status === 'intern_editing' && !permissionCtx.isDraftOwner) {
      throw await takenByAnotherIntern(draft.id);
    }
    res.json({ draft, skippedKeys: skippedKeys.length ? skippedKeys : undefined });
    return;
  }

  // An intern's first change to a page in the interns' bucket takes it (claimFromBucket).
  await claimFromBucket(req.currentUser, draft);

  // Only stamp "last edited by" when something was actually changed - autosave fires on a timer
  // regardless of edits, and a Senior merely having a draft open must not displace the Intern
  // who really last changed it.
  const updated = await updateDraftFormData(req.params.id, safeFormData, appliedChanges > 0 ? req.currentUser.id : undefined);
  res.json({ draft: updated, skippedKeys: skippedKeys.length ? skippedKeys : undefined });
}));

draftsRouter.delete('/:id', asyncRoute(async (req, res) => {
  const draft = await loadDraftOr404(req.params.id);
  assertMayDelete(draft, req.currentUser);
  await deleteDraft(req.params.id);
  res.json({ ok: true });
}));

// An Intern may delete a draft only if they both created it AND still own it - a draft a Senior
// handed them to work on isn't theirs to delete, and one they created but had taken away isn't
// theirs any more.
function assertMayDelete(draft, currentUser) {
  const internMayDelete = draft.created_by_user_id === currentUser.id && getDraftOwnerId(draft) === currentUser.id;
  if (!['senior', 'admin'].includes(currentUser.role) && !internMayDelete) {
    const err = new Error('Only a senior, an admin, or the intern who created and still owns this draft can delete it'); err.status = 403; throw err;
  }
}

// Senior or Admin per-draft toggle that additionally unlocks aiAssist fields for the Intern while
// the draft is still intern_editing (see src/utils/permissions.js's canEditField).
draftsRouter.patch('/:id/allow-intern-ai-edit', asyncRoute(async (req, res) => {
  await loadDraftOr404(req.params.id);
  if (!['senior', 'admin'].includes(req.currentUser.role)) {
    const err = new Error('Only a senior or admin can change this setting'); err.status = 403; throw err;
  }
  const { allow } = req.body || {};
  const draft = await setAllowInternAiEdit(req.params.id, !!allow);
  res.json({ draft });
}));

// Senior/Admin hands a draft to a specific Intern. The new assignee becomes the draft's owner - the
// only Intern who can edit it from now on - and is notified; so is the intern it was taken from. `userId: null` clears the assignment so
// ownership falls back to whoever created the draft. Allowed at any stage short of Approved, so a
// bounced-back draft can be moved to a different Intern, not just a freshly created one.
draftsRouter.patch('/:id/assign', asyncRoute(async (req, res) => {
  const draft = await loadDraftOr404(req.params.id);
  if (!['senior', 'admin'].includes(req.currentUser.role)) {
    const err = new Error('Only a senior or admin can assign drafts'); err.status = 403; throw err;
  }
  const { draft: updated, handedOver } = await assignDraftTo(draft, (req.body || {}).userId, req.currentUser);
  res.json({ draft: updated, handedOver });
}));

// A micro app draft still waiting in Senior Review that no intern has sent on yet - the micro app credits
// its own Document Parser account (the draft's creator) as the submitter; an intern sending it on
// replaces that. Giving one to an intern hands it over to them (assignDraftTo).
function awaitsHandOver(draft) {
  const neverWithIntern = !draft.submitted_by_user_id || draft.submitted_by_user_id === draft.created_by_user_id;
  return draft.source === 'parser' && draft.status === 'senior_review' && neverWithIntern;
}

// Hands `draft` to an intern (userId) or clears the assignment (null), notifying the new and the
// previous intern. Shared by the single-draft route and the bulk action. Returns { draft, ownerChanged }.
// `leavingApproved`: the caller is moving the draft out of Approved in the same step (bulk move).
// `handOver` (default on): a draft from the micro app still waiting in Senior Review, never yet sent on
// by an intern, goes to Intern Editing when it's given to an intern - so the intern can work on it
// straight away, as on a draft made here (which starts with its intern). Off when the caller moves the
// draft somewhere itself (a bulk move with a status chosen). The result's `handedOver` says it happened.
async function assignDraftTo(draft, rawUserId, currentUser, { leavingApproved = false, handOver = true } = {}) {
  if (draft.status === 'approved' && !leavingApproved) {
    const err = new Error('An approved draft cannot be reassigned - reopen it first'); err.status = 409; throw err;
  }

  const userId = rawUserId === null || rawUserId === undefined ? null : Number(rawUserId);
  let target = null;
  if (userId !== null) {
    if (!Number.isInteger(userId)) {
      const err = new Error('userId must be an integer or null'); err.status = 400; throw err;
    }
    target = await getUserById(userId);
    if (!target || target.role !== 'intern' || target.deactivated_at) {
      const err = new Error('Drafts can only be assigned to an active intern'); err.status = 400; throw err;
    }
  }

  const previousOwnerId = getDraftOwnerId(draft);
  let updated = await setDraftAssignee(draft.id, userId);
  const newOwnerId = getDraftOwnerId(updated);

  // "Never sent on by an intern": the micro app credits its own Document Parser account (the draft's
  // creator) as the submitter; an intern sending it to the Senior replaces that.
  const handedOver = handOver && userId !== null && awaitsHandOver(draft);
  if (handedOver) {
    await updateDraftStatus(draft.id, 'intern_editing');
    updated = await setDraftPriority(draft.id, false); // a first hand-over, not a "sent back"
  }

  // Nothing to tell anyone if the owner didn't actually change (re-selecting the current intern) -
  // unless that re-selection just handed the draft over, which the intern needs to hear about.
  if (newOwnerId !== previousOwnerId || handedOver) {
    const me = currentUser.id;

    // The new owner is told only for a real assignment to an intern - not for an unassign, where the
    // "new owner" is just the creator (possibly a Senior) getting their own draft back.
    if (userId !== null && newOwnerId !== me) {
      await createNotification({
        draftId: draft.id,
        type: 'assigned_to_intern',
        createdByUserId: me,
        recipientUserId: newOwnerId
      });
    }

    // The previous owner is told they lost it - but only if they were an (active) intern; a Senior or
    // Admin who created the draft was never "working on it" in that sense and loses nothing.
    if (previousOwnerId !== me && previousOwnerId !== newOwnerId) {
      const previousOwner = await getUserById(previousOwnerId);
      if (previousOwner && previousOwner.role === 'intern' && !previousOwner.deactivated_at) {
        const newOwner = target || await getUserById(newOwnerId);
        await createNotification({
          draftId: draft.id,
          type: 'unassigned_from_intern',
          message: userId !== null
            ? `Reassigned to ${newOwner?.name || 'another intern'}`
            : draft.source === 'parser'
              ? 'Assignment cleared - back in the interns\' bucket'
              : `Assignment cleared - back with ${newOwner?.name || 'its creator'}`,
          createdByUserId: me,
          recipientUserId: previousOwnerId
        });
      }
    }
  }

  return { draft: updated, ownerChanged: newOwnerId !== previousOwnerId || handedOver, handedOver };
}

// Batch-generates the listed AI fields (only those the Admin's field settings make AI-generated,
// with label and instructions taken from those settings), merges the results into
// the draft's form data, and auto-transitions status to senior_review. Used for both the
// Intern's initial "Generate All AI Fields" (onlyEmpty: false) and the post-revert
// "Generate Empty Fields" (onlyEmpty: true) — the latter must check emptiness against this
// draft's own stored form_data, which is why the client is required to save its current facts
// via PUT immediately before calling this (see draftsClient.generateAllFields). Only while the
// draft is actually at intern_editing — but usable by any role sitting on it at that stage, not
// literally Intern-only: a Senior or Admin who originates their own draft (skipping the Intern
// step entirely) needs the same way to turn filled-in facts into generated narrative fields.
// Rate-limited since a single call can fan out to ~10 real Claude+GPT round trips.
draftsRouter.post(
  '/:id/generate-all-fields',
  rateLimit({ windowMs: 5 * 60 * 1000, max: 10, keyFn: (req) => req.currentUser.id }),
  requireAiBudget,
  asyncRoute(async (req, res) => {
    const draft = await loadDraftOr404(req.params.id);
    if (!['intern', 'senior', 'admin'].includes(req.currentUser.role)) {
      const err = new Error('This role cannot trigger AI generation'); err.status = 403; throw err;
    }
    if (isSummaryPageType(draft.page_type)) {
      const err = new Error('Blog and category summaries are written from their document - use Regenerate on the field.'); err.status = 400; throw err;
    }
    assertCanActAsOwner(req.currentUser, draft);
    if (draft.status !== 'intern_editing') {
      const err = new Error('This draft is not with the intern right now'); err.status = 409; throw err;
    }
    await claimFromBucket(req.currentUser, draft);
    // The "Generate All AI Fields" button is only enabled client-side once every non-AI required
    // field is filled — enforced here too so a direct API call can't trigger generation grounded
    // in incomplete facts.
    const schema = (await getEffectiveSchemas())[draft.page_type];
    const skipField = fieldsOutOfInternReach({ role: req.currentUser.role, draftStatus: draft.status });
    const factsCheck = validateFactsOnly(draft.form_data, draft.page_type, { schema, skipField });
    if (!factsCheck.isValid) throw incompleteError(draft, factsCheck, 'Required facts fields are not all filled in yet');

    const { fields: requested, facts, onlyEmpty } = req.body || {};
    if (!Array.isArray(requested) || !requested.length) {
      const err = new Error('fields must be a non-empty array'); err.status = 400; throw err;
    }
    // Only fields the Admin's settings make AI-generated, with their label and instructions from
    // those settings - whatever else the request says.
    const requestedKeys = new Set(requested.map(f => f?.fieldKey));
    const fields = aiFieldsOf(schema).filter(f => requestedKeys.has(f.fieldKey));
    if (!fields.length) {
      const err = new Error('None of these fields is set to be AI-generated'); err.status = 400; throw err;
    }

    const { values, failures } = await generateAllAiFields({
      draftId: draft.id, pageType: draft.page_type, fields, facts: facts || {},
      currentValues: draft.form_data, onlyEmpty: !!onlyEmpty
    });

    const mergedFormData = { ...draft.form_data, ...values };
    let updated = await updateDraftFormData(draft.id, mergedFormData, req.currentUser.id);

    // Only hand the draft off to the Senior once every field actually generated — if some
    // failed, the successful ones are still saved (and won't be re-billed) but the draft stays
    // with the Intern so "Generate Empty Fields" can retry just the ones that failed.
    if (!failures.length) {
      updated = await updateDraftStatus(draft.id, 'senior_review');
    }

    res.json({ draft: updated, failures });
  })
);

// Review chain is now Intern -> Senior -> Admin -> Approved. Admin has every Senior permission
// (see permissions.js) plus this final stage: approving (and, separately, publishing to
// WordPress — see the publish-to-wordpress route below) and the power to bounce a draft back to
// EITHER the Senior or the Intern directly, not just one step back — an Admin reading a draft
// might spot a facts problem that's really the Intern's to fix, not the Senior's.
//
// `allowed` lists every (role, current-status) pair permitted to fire this action — plural
// because revert-to-intern is reachable from two different places (a Senior bouncing it during
// senior_review, or an Admin bouncing it during admin_review) and both should behave identically
// from the Intern's point of view.
//
// `priority`: 'set' marks a draft an Admin bounced backwards so it floats to the top of the
// recipient's list (see draftsRepo.js's listDrafts); 'clear' is the recipient "fixing" it and
// moving on, dropping it back into normal chronological order. Forward actions (send-to-senior,
// send-to-admin) always clear; only an Admin's backward reverts set it. `approve`/`reopen` touch
// neither — that's the same Admin acting on their own decision, not bouncing to someone else.
//
// `notify`: neither role has any way to know another has acted other than through this app, so
// every hand-off (forward or backward) raises a notification (see notificationsRepo.js) except
// `approve`/`reopen`, which nobody asked to be told about.
const STATUS_ACTIONS = {
  // A Senior or Admin who originates their own draft (no Intern involved) needs this same
  // forward step to reach senior_review too — otherwise a self-created draft would have no
  // Intern to advance it and would simply get stuck at intern_editing forever.
  'send-to-senior': {
    allowed: [
      { role: 'intern', from: 'intern_editing' },
      { role: 'senior', from: 'intern_editing' },
      { role: 'admin', from: 'intern_editing' }
    ],
    newStatus: 'senior_review',
    requiresComplete: true,
    priority: 'clear',
    notify: () => ({ type: 'sent_to_senior', recipientRole: 'senior' })
  },
  'send-to-admin': {
    allowed: [{ role: 'senior', from: 'senior_review' }],
    newStatus: 'admin_review',
    requiresComplete: true,
    priority: 'clear',
    notify: () => ({ type: 'sent_to_admin', recipientRole: 'admin' })
  },
  'revert-to-intern': {
    allowed: [{ role: 'senior', from: 'senior_review' }, { role: 'admin', from: 'admin_review' }],
    newStatus: 'intern_editing',
    priority: 'set',
    notify: (draft) => ({ type: 'reverted_to_intern', ...internRecipientOf(draft) })
  },
  'revert-to-senior': {
    allowed: [{ role: 'admin', from: 'admin_review' }],
    newStatus: 'senior_review',
    priority: 'set',
    notify: () => ({ type: 'reverted_to_senior', recipientRole: 'senior' })
  },
  'approve': {
    allowed: [{ role: 'admin', from: 'admin_review' }],
    newStatus: 'approved',
    requiresComplete: true
  },
  'reopen': {
    allowed: [{ role: 'admin', from: 'approved' }],
    newStatus: 'admin_review'
  }
};

// Admin override: jump a draft directly to any of the 4 statuses regardless of where it
// currently is, bypassing the normal Intern -> Senior -> Admin chain - the Admin is the final
// authority and may need to fix a misrouted draft without forcing it back through every
// intermediate stage. The one check that's never skipped: moving TO 'approved' still requires
// every required field to be complete, the same guarantee the named 'approve' action provides,
// so this can't be used to accidentally mark an incomplete draft as done. Shared by the
// single-draft route and the bulk action; `notify: false` skips the notification (the bulk action
// does when the same move also handed the draft to a new intern, who was told already).
async function adminSetStatus(draft, targetStatus, currentUser, { message = null, notify = true } = {}) {
  if (!DRAFT_STATUSES.includes(targetStatus)) {
    const err = new Error(`targetStatus must be one of: ${DRAFT_STATUSES.join(', ')}`); err.status = 400; throw err;
  }
  if (targetStatus === draft.status) {
    const err = new Error('This draft is already in that status'); err.status = 409; throw err;
  }
  if (targetStatus === 'approved') {
    const check = validateState(draft.form_data, draft.page_type, { schema: (await getEffectiveSchemas())[draft.page_type] });
    if (!check.isValid) throw incompleteError(draft, check);
  }

  await updateDraftStatus(draft.id, targetStatus);
  // Landing back on Intern or Senior is a "bounce back" needing attention out of order, same as
  // the named revert-to-* actions; landing on Admin Review or Approved is the Admin's own
  // forward decision, so it drops back into normal chronological order like the named
  // send-to-* actions do.
  const updated = await setDraftPriority(draft.id, ['intern_editing', 'senior_review'].includes(targetStatus));

  await upsertDirectoryIfApproved(draft, updated);
  if (targetStatus === 'approved') await recordDraftEvent({ draftId: draft.id, type: 'approved', userId: currentUser.id });

  const notifyFn = notify && ADMIN_OVERRIDE_NOTIFY[targetStatus];
  if (notifyFn) {
    const { type, recipientRole, recipientUserId } = notifyFn(updated);
    await createNotification({
      draftId: draft.id,
      type,
      message: message ? String(message).slice(0, 2000) : null,
      createdByUserId: currentUser.id,
      recipientRole,
      recipientUserId
    });
  }
  return updated;
}

draftsRouter.patch('/:id/status', asyncRoute(async (req, res) => {
  const draft = await loadDraftOr404(req.params.id);
  const { action, message } = req.body || {};

  // Admin override: jump a draft directly to any of the 4 statuses regardless of where it
  // currently is, bypassing the normal Intern -> Senior -> Admin chain — the Admin is the final
  // authority and may need to fix a misrouted draft without forcing it back through every
  // intermediate stage. The one check that's never skipped: moving TO 'approved' still requires
  // every required field to be complete, the same guarantee the named 'approve' action provides,
  // so this can't be used to accidentally mark an incomplete draft as done.
  if (action === 'admin-set-status') {
    if (req.currentUser.role !== 'admin') {
      const err = new Error('Only an admin can directly set a draft\'s status'); err.status = 403; throw err;
    }
    const { targetStatus } = req.body || {};
    res.json({ draft: await adminSetStatus(draft, targetStatus, req.currentUser, { message }) });
    return;
  }

  res.json({ draft: await applyStatusAction(draft, action, req.currentUser, { message }) });
}));

// The checks for one of the named STATUS_ACTIONS, by this user on this draft - the same errors
// whether it comes from the single-draft route or the bulk action, which checks before changing
// anything (so a refused move never leaves a half-done draft). Returns the action's spec.
async function checkStatusAction(draft, action, currentUser) {
  const spec = STATUS_ACTIONS[action];
  if (!spec) {
    const err = new Error(`action must be one of: ${Object.keys(STATUS_ACTIONS).join(', ')}, admin-set-status`); err.status = 400; throw err;
  }
  const permitted = spec.allowed.some(a => a.role === currentUser.role && a.from === draft.status);
  if (!permitted) {
    const err = new Error(`A ${currentUser.role} may not perform "${action}" while this draft is "${draft.status}"`); err.status = 403; throw err;
  }
  // An Intern can only hand off a draft that is theirs - without this, any Intern could push
  // another Intern's half-finished specialization to the Senior.
  assertCanActAsOwner(currentUser, draft);
  // An Intern sending on isn't held up by fields only a Senior/Admin may fill; approval still is.
  if (spec.requiresComplete) {
    const check = validateState(draft.form_data, draft.page_type, {
      schema: (await getEffectiveSchemas())[draft.page_type],
      skipField: fieldsOutOfInternReach({ role: currentUser.role, draftStatus: draft.status })
    });
    if (!check.isValid) throw incompleteError(draft, check);
  }
  return spec;
}

// Performs a named status action (after checkStatusAction). `notify: false` skips the notification
// (the bulk action does when the same move also handed the draft to a new intern, who was told already).
async function applyStatusAction(draft, action, currentUser, { message = null, notify = true } = {}) {
  const spec = await checkStatusAction(draft, action, currentUser);
  // An intern sending on a page straight from the interns' bucket takes it first - it's their work.
  draft = await claimFromBucket(currentUser, draft);

  let updated = await updateDraftStatus(draft.id, spec.newStatus);
  if (action === 'send-to-senior') updated = await setDraftSubmittedBy(draft.id, currentUser.id);

  if (spec.priority === 'set') updated = await setDraftPriority(draft.id, true);
  else if (spec.priority === 'clear') updated = await setDraftPriority(draft.id, false);

  await upsertDirectoryIfApproved(draft, updated);
  if (spec.newStatus === 'approved') await recordDraftEvent({ draftId: draft.id, type: 'approved', userId: currentUser.id });

  if (spec.notify && notify) {
    const { type, recipientRole, recipientUserId } = spec.notify(updated);
    await createNotification({
      draftId: draft.id,
      type,
      message: message ? String(message).slice(0, 2000) : null,
      createdByUserId: currentUser.id,
      recipientRole,
      recipientUserId
    });
  }
  return updated;
}

// PLACEHOLDER export format — the plan's Phase 7 explicitly defers the exact "Download Complete
// Data" file shape to a later product decision. Until that's confirmed, this ships a fuller JSON
// dump (draft + every generation/evaluation/field-record row) rather than inventing a real format.
draftsRouter.get('/:id/full-export', asyncRoute(async (req, res) => {
  const draft = await loadDraftOr404(req.params.id);
  res.json({
    draft,
    generationLogs: await getGenerationLogsByDraft(draft.id),
    evaluationLogs: await getEvaluationLogsByDraft(draft.id),
    fieldRecords: await getFieldRecordsByDraft(draft.id)
  });
}));

// The Word document a parser-imported draft came from (see routes/parserImport.js), for the senior
// to fill the page from. Downloaded on request only; never part of the draft JSON or any poll.
draftsRouter.get('/:id/source-document', asyncRoute(async (req, res) => {
  const draft = await loadDraftOr404(req.params.id);
  const db = await getDb();
  const { rows } = await db.query('SELECT filename, content FROM draft_source_documents WHERE draft_id = $1', [draft.id]);
  if (!rows[0]) throw notFound();
  const name = String(rows[0].filename || 'document.docx').replace(/["\\\r\n]/g, '_');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(Buffer.from(rows[0].content));
}));

// The page's remarks history (see listDraftRemarks). Fetched when a draft is opened, never polled.
draftsRouter.get('/:id/remarks', asyncRoute(async (req, res) => {
  const draft = await loadDraftOr404(req.params.id);
  res.json({ remarks: await listDraftRemarks(draft.id) });
}));

// Real running total, computed on-demand from this draft's actual generation/evaluation rows —
// cheap (at most ~20 rows per draft), so no need to cache/denormalize onto the drafts row.
draftsRouter.get('/:id/cost-summary', asyncRoute(async (req, res) => {
  // Only needs to know the draft exists - not its whole form data, which grows with every field.
  if (!DRAFT_ID_RE.test(req.params.id)) throw notFound();
  const draft = await getDraftStatusInfo(req.params.id);
  if (!draft) throw notFound();
  // Summed per model in the database - this used to SELECT * every generation log for the draft
  // (including each full prompt and output text) just to add up token counts.
  const generation = await getGenerationUsageForDraft(draft.id);
  const evaluation = await getEvaluationUsageForDraft(draft.id);

  const totalUsd = computeCostUsdForUsage([...generation, ...evaluation]);

  res.json({
    totalUsd,
    totalInr: usdToInr(totalUsd),
    generateCalls: generation.reduce((n, r) => n + r.calls, 0),
    evaluateCalls: evaluation.reduce((n, r) => n + r.calls, 0)
  });
}));

// Admin-only, and only once a draft is fully approved — publishing is the deliberate final act of
// the review chain, not something that happens as a side effect of approving. Re-publishing an
// already-live draft (e.g. Reopen -> fix -> re-approve) updates the same WordPress post via
// wordpress_post_id rather than creating a duplicate.
draftsRouter.post('/:id/publish-to-wordpress', asyncRoute(async (req, res) => {
  const draft = await loadDraftOr404(req.params.id);

  if (req.currentUser.role !== 'admin') {
    const err = new Error('Only an admin can publish to WordPress'); err.status = 403; throw err;
  }
  if (draft.status !== 'approved') {
    const err = new Error('Only an approved draft can be published to WordPress'); err.status = 409; throw err;
  }

  // "Lovely Professional University Online BA", not just "Online BA" (see pageTitle).
  const title = pageTitle(draft.page_type, draft.form_data);
  // Built-in fields plus the ones an Admin added (an added field only when it has something in it).
  const acfFields = transformToACF(draft.form_data, draft.page_type, (await getPublishSchemas())[draft.page_type]);

  // Generated marketing images (the image service) aren't sent: asking that service here made the
  // whole publish fail, or wait a minute, whenever it was asleep. The Hero / Certificate images
  // writers upload are (their media items reused from earlier publishes to this same site).
  const site = config.wordpress.siteUrl;
  const rememberedAttachments = site ? await getRememberedAttachments(draft.id, site) : {};
  const rememberNewAttachments = async (results = []) => {
    for (const r of results) {
      if (r.status === 'uploaded') await rememberAttachment({ draftId: draft.id, url: r.url, fieldKey: r.field, site, attachmentId: r.attachmentId });
    }
  };

  let published;
  try {
    published = await publishDraftToWordPress({
      pageType: draft.page_type,
      title,
      acfFields,
      existingPostId: draft.wordpress_post_id || undefined,
      rememberedAttachments
    });
  } catch (e) {
    // A new page was created in WordPress but couldn't be filled in: remember it (no URL - it isn't
    // live) so the next attempt updates that page instead of creating a second one.
    if (e.wordpressPostId) await setWordpressPublishInfo(draft.id, { postId: e.wordpressPostId, url: null });
    // Images already in the media library are reused next time rather than uploaded again.
    await rememberNewAttachments(e.imageResults);
    throw e;
  }
  await rememberNewAttachments(published.images);

  const updated = await setWordpressPublishInfo(draft.id, { postId: published.id, url: published.link });
  await recordDraftEvent({ draftId: draft.id, type: 'published', userId: req.currentUser.id, url: published.link });
  // The page goes to the chatbot's catalog in the background (queued here, never awaited over the
  // network); `chatbot` says whether it was queued, skipped (and why), or the sync is off.
  const chatbot = await queueChatbotSync({ draftId: draft.id, pageType: draft.page_type, published });
  // And into the knowledge base, so that blogs can link to it.
  readPublishedPage(draft.id);
  // `skipped`: fields that had no place on the WordPress site, shown to the Admin after publishing.
  // `recreated`: the page published last time had been deleted or trashed in WordPress, so this one is new.
  // `images`: each image field's outcome (uploaded / reused / failed / skipped); `imageWarnings` the failures.
  res.json({ draft: updated, skipped: published.skipped, recreated: published.recreated, chatbot, images: published.images, imageWarnings: published.imageWarnings });
}));

// --- Image pipeline (image_pipeline/, a separate Python service — see
// server/integrations/imagePipelineClient.js) ------------------------------------------------
// Senior or Admin only (never Intern) — matches this app's existing "Senior always has full
// access, Admin always has full access" permission model elsewhere. Available once the draft
// has left Senior's hands for Admin review (admin_review) and for as long as it stays approved,
// not during intern_editing/senior_review — generating marketing images is a late-stage
// production step, not something to redo every time facts change mid-review.
// Every route below is a thin pass-through — the pipeline service owns all real logic; Node's
// only job is attaching the shared-secret key server-side and translating draft.id <-> external_ref.
const IMAGE_PIPELINE_ELIGIBLE_STATUSES = new Set(['admin_review', 'approved']);

function requireSeniorOrAdminForImagePipeline(req) {
  if (req.currentUser.role !== 'senior' && req.currentUser.role !== 'admin') {
    const err = new Error('Only a Senior Content Writer or Admin can manage page images'); err.status = 403; throw err;
  }
}

draftsRouter.post('/:id/generate-images', imageGenerationLimiter, asyncRoute(async (req, res) => {
  const draft = await loadDraftOr404(req.params.id);
  requireSeniorOrAdminForImagePipeline(req);
  // University pages don't generate images at all — the pipeline's own PageType schema would
  // reject this too, but checking here gives a clear, specific error instead of a raw 422.
  if (draft.page_type === 'university') {
    const err = new Error('University pages do not generate images'); err.status = 400; throw err;
  }
  if (!IMAGE_PIPELINE_ELIGIBLE_STATUSES.has(draft.status)) {
    const err = new Error('Images can only be generated once this draft has been sent to Admin review'); err.status = 409; throw err;
  }

  // The page's facts, without its uploaded Hero / Certificate image addresses (not facts to draw from).
  const pageJson = Object.fromEntries(Object.entries(transformToACF(draft.form_data, draft.page_type))
    .filter(([key]) => key !== 'hero_image' && key !== 'certificate_image'));
  const result = await generateImages({ pageJson, pageType: draft.page_type, externalRef: draft.id });
  res.status(202).json(result);
}));

draftsRouter.get('/:id/generation-status', asyncRoute(async (req, res) => {
  await loadDraftOr404(req.params.id);
  requireSeniorOrAdminForImagePipeline(req);
  res.json(await getGenerationStatus(req.params.id));
}));

draftsRouter.get('/:id/image-history', asyncRoute(async (req, res) => {
  await loadDraftOr404(req.params.id);
  requireSeniorOrAdminForImagePipeline(req);
  res.json(await getImageHistory(req.params.id));
}));

draftsRouter.post('/:id/regenerate-image', imageGenerationLimiter, asyncRoute(async (req, res) => {
  await loadDraftOr404(req.params.id);
  requireSeniorOrAdminForImagePipeline(req);
  const { imageId, promptOverride } = req.body;
  res.json(await regenerateImage({ imageId, promptOverride, createdBy: req.currentUser.name }));
}));

draftsRouter.get('/:id/image-prompt/:imageId', asyncRoute(async (req, res) => {
  await loadDraftOr404(req.params.id);
  requireSeniorOrAdminForImagePipeline(req);
  res.json(await getCurrentPrompt(req.params.imageId));
}));

draftsRouter.patch('/:id/prompt', asyncRoute(async (req, res) => {
  await loadDraftOr404(req.params.id);
  requireSeniorOrAdminForImagePipeline(req);
  const { imageId, structuredPrompt } = req.body;
  res.json(await patchPrompt({ imageId, structuredPrompt }));
}));

draftsRouter.delete('/:id/image/:imageId', asyncRoute(async (req, res) => {
  await loadDraftOr404(req.params.id);
  requireSeniorOrAdminForImagePipeline(req);
  res.json(await deleteImage(req.params.imageId));
}));
