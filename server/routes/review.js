// The Admin's phone screens (src/phone): pages and blogs waiting for them, one page to read, what publishing it
// would do, and the team's activity. Reading only - approving, sending back and publishing go through
// the same routes as on the desktop (routes/drafts.js, routes/blogs.js), so the same rules hold. One blog is read
// there, too.
import { Router } from 'express';
import { asyncRoute } from '../middleware/errorHandler.js';
import { requireRole } from '../middleware/auth.js';
import { assertWordpressConfigured } from '../config.js';
import { getDraftById } from '../repositories/draftsRepo.js';
import { getEffectiveSchemas, getPublishSchemas } from '../repositories/fieldSettingsRepo.js';
import { listBlogsToReview } from '../repositories/blogsRepo.js';
import { listReviewQueue, getReviewContext, listTeamActivity } from '../repositories/reviewRepo.js';
import { queueItem, buildReviewPage, changeLabels, activityItem } from '../utils/reviewPage.js';
import { checkBeforePublish, wordpressSite } from '../integrations/wordpressClient.js';
import { blogSiteReady } from '../integrations/wordpressPosts.js';
import { pageTitle } from '../integrations/wordpressAcf.js';
import { transformToACF } from '../../src/config/schemas.js';

export const reviewRouter = Router();
reviewRouter.use(requireRole('admin'));

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function loadPage(id) {
  const draft = /^draft_\d+$/.test(id) ? await getDraftById(id) : null;
  if (!draft) throw fail(404, 'This page isn\'t here any more - it may have been deleted.');
  return draft;
}

reviewRouter.get('/queue', asyncRoute(async (req, res) => {
  const items = await listReviewQueue(async (rows) => {
    const schemas = await getEffectiveSchemas();
    return rows.map(row => queueItem(row, schemas[row.page_type]));
  });
  res.json({ items });
}));

reviewRouter.get('/blogs', asyncRoute(async (req, res) => {
  res.json({ items: (await listBlogsToReview()).map(blog => ({ ...blog, wordpressReady: blogSiteReady() })) });
}));

reviewRouter.get('/activity', asyncRoute(async (req, res) => {
  const rows = await listTeamActivity();
  res.json({ activity: rows.map(row => activityItem(row, req.currentUser)) });
}));

reviewRouter.get('/pages/:id', asyncRoute(async (req, res) => {
  const draft = await loadPage(req.params.id);
  const [context, effective, publish] = await Promise.all([getReviewContext(draft.id), getEffectiveSchemas(), getPublishSchemas()]);
  if (!context || !publish[draft.page_type]) throw fail(404, 'This page can\'t be shown here.');
  const note = String(context.sent_note || '').trim();
  // A Micro App page no intern has taken goes back to all of them (internRecipientOf in drafts.js).
  const inBucket = context.source === 'parser' && !context.assigned_to_user_id;
  res.json({
    page: buildReviewPage(draft, {
      publishSchema: publish[draft.page_type],
      effectiveSchema: effective[draft.page_type],
      handedOverJson: context.handed_over_json
    }),
    writer: inBucket ? null : context.owner_name,
    reviewer: context.sent_by || null,
    sentAt: context.sent_at || null,
    note: note ? { by: context.sent_by, role: context.sent_by_role, at: context.sent_at, message: note } : null,
    approval: context.approved_at ? { by: context.approved_by, byMe: context.approved_by_id === req.currentUser.id, at: context.approved_at } : null,
    published: draft.wordpress_url ? { url: draft.wordpress_url, at: context.published_at || null } : null
  });
}));

// Asked when the publish screen opens: which site, which address, and whether this makes a page,
// updates one, or would land next to somebody else's. Changes nothing on WordPress.
reviewRouter.get('/pages/:id/publish-check', asyncRoute(async (req, res) => {
  const draft = await loadPage(req.params.id);
  if (draft.status !== 'approved') throw fail(409, 'Only an approved page can be published. It may have been reopened or sent back since.');
  try { assertWordpressConfigured(); } catch { throw fail(503, 'WordPress isn\'t set up on this server, so nothing can be published from here yet.'); }
  const schema = (await getPublishSchemas())[draft.page_type];
  const title = pageTitle(draft.page_type, draft.form_data);
  const check = await checkBeforePublish({
    pageType: draft.page_type,
    title,
    acfFields: transformToACF(draft.form_data, draft.page_type, schema),
    existingPostId: draft.wordpress_post_id || undefined
  });
  res.json({ ...check, changes: check.changes ? changeLabels(check.changes, draft.page_type, schema) : undefined, title, site: wordpressSite() });
}));
