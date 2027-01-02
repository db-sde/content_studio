import { Router } from 'express';
import { asyncRoute } from '../middleware/errorHandler.js';
import { requireRole } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { config } from '../config.js';
import { requireAiBudget } from '../ai/budget.js';
import { copyscapeStatus, startCopyCheck } from '../ai/blogCopies.js';
import { linesOf, startFactCheck } from '../ai/blogFactCheck.js';
import { startLinkSearch } from '../ai/blogLinks.js';
import { startOverlapCheck } from '../ai/blogOverlap.js';
import { rewriteSection, textOf } from '../ai/blogSection.js';
import { expectedCostInr, startFindingRules } from '../ai/blogStyleRules.js';
import { computeCostUsdForUsage, usdToInr } from '../ai/pricing.js';
import { clearStyleCache } from '../ai/styleEngine.js';
import { getGenerationUsageForDraft } from '../repositories/generationLogsRepo.js';
import { getCheck } from '../repositories/blogChecksRepo.js';
import { getBlogSettings, saveBlogSettings } from '../repositories/blogSettingsRepo.js';
import { checkOwnPages, getLinks, setLinkDropped } from '../repositories/blogLinksRepo.js';
import { BLOG_FIELDS, addTopic, blogLogId, getBlog, getHandOver, listBlogNotes, listBlogs, moveBlog, saveBlog } from '../repositories/blogsRepo.js';
import { getBlogDoc, getDriveCopy, pullDriveCopy } from '../repositories/blogDocsRepo.js';
import { startTopic } from '../repositories/blogTopicsRepo.js';
import { getBlogPost } from '../repositories/blogWordpressRepo.js';
import { getDrafting, getFinishedSteps, getTextBefore, sendBackToDrafting, tryDraftingAgain } from '../repositories/blogDraftingRepo.js';
import { countStyleEdits, listStyleExamples, setExampleLeftOut } from '../repositories/blogStyleRepo.js';
import { dropProposal, getLastTurnedOn, getProposal, getStyleInUse, takeBackTurnedOn, turnOnProposal } from '../repositories/blogStyleRulesRepo.js';
import { briefOf } from '../blogDrafting/google.js';
import { draftSoFar } from '../blogDrafting/steps.js';
import { topicPage } from '../blogTopics/page.js';
import { startTopicChecks } from '../blogTopics/research.js';
import { collectStyleEdits } from '../blogStyle/collect.js';
import { copyscapeConfigured } from '../integrations/copyscape.js';
import { blogSiteReady } from '../integrations/wordpressPosts.js';
import { wordpressSite } from '../integrations/wordpressClient.js';
import { lookAtApproved, lookAtBlog } from '../blogWordpress/look.js';
import { answerFor } from '../blogWordpress/problems.js';
import { publishBlog } from '../blogWordpress/publish.js';
import { protectAgain, sentHashOf } from '../blogDocs/content.js';
import { BLOG_ACTIONS, COPYSCAPE_RULES, DRAFT_PRICE_USD, KEYWORD_ROLES, isOwnPage, listOf, mayDo, mayEditBlog, missingIn, slugOf } from '../../src/config/blogs.js';
import { cleanBlogHtml } from '../utils/blogHtml.js';

// Automated blogs (src/blogs): the board, one blog, saving it and moving it along. Everyone may see the board; only
// Seniors and the Admin may open a blog.
export const blogsRouter = Router();
const editorsOnly = requireRole('senior', 'admin');

// What Content Studio does by itself with a blog: writing it, checking its facts and suggesting links (BLOG_DRAFTING).
const switchedOff = () => fail(409, 'Content Studio\'s own drafts and checks are switched off at the moment.');
const whenDraftingIsOn = (req, res, next) => next(config.blogs.drafting ? undefined : switchedOff());

// The stages at which a blog is a topic.
const TOPICS = ['topic_suggested', 'topic_approved', 'rejected'];
// The stages at which people work on a blog's text.
const WRITTEN = ['senior_review', 'admin_review'];

const MAX_KEYWORDS = 30;
const MAX_QUESTIONS = 30;
const MAX_MESSAGE = 2000;
const MAX_SECTION = 40000;
// How long each text may be. Far more than anyone needs; it only stops a wrong paste.
const MAX_LENGTH = { topic: 200, reason: 1000, angle: 1000, title: 200, seo_title: 200, meta_description: 500, summary: 2000, body: 400000 };
const NAMES = { seo_title: 'SEO title', meta_description: 'meta description', body: 'text' };
const MAX_QUESTION = 300;
const MAX_ANSWER = 3000;

function fail(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

const oneLine = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const tooLong = (what, most) => fail(400, `${what} is too long: at most ${most.toLocaleString('en-IN')} characters.`);

function readText(field, value) {
  if (typeof value !== 'string') throw fail(400, `${field} must be text`);
  if (value.length > MAX_LENGTH[field]) throw tooLong(`The ${NAMES[field] || field}`, MAX_LENGTH[field]);
  if (field === 'body') return cleanBlogHtml(value);
  return ['reason', 'angle', 'summary'].includes(field) ? value.trim() : oneLine(value);
}

function readKeywords(value) {
  if (!Array.isArray(value) || value.length > MAX_KEYWORDS) throw fail(400, `keywords must be a list of at most ${MAX_KEYWORDS}`);
  const seen = new Set();
  const keywords = [];
  for (const item of value) {
    const keyword = oneLine(item?.keyword).slice(0, 150);
    if (!KEYWORD_ROLES.includes(item?.role)) throw fail(400, `A keyword is one of: ${KEYWORD_ROLES.join(', ')}`);
    if (!keyword || seen.has(keyword.toLowerCase())) continue;
    seen.add(keyword.toLowerCase());
    keywords.push({ keyword, role: item.role });
  }
  if (keywords.filter(k => k.role === 'primary').length > 1) throw fail(400, 'A blog has one primary keyword.');
  return keywords.sort((a, b) => KEYWORD_ROLES.indexOf(a.role) - KEYWORD_ROLES.indexOf(b.role));
}

function readFaq(value) {
  if (!Array.isArray(value) || value.length > MAX_QUESTIONS) throw fail(400, `A blog has at most ${MAX_QUESTIONS} questions.`);
  const faq = value.map(item => ({ question: oneLine(item?.question), answer: String(item?.answer ?? '').trim() }));
  for (const { question, answer } of faq) {
    const name = `“${question.slice(0, 60)}${question.length > 60 ? '…' : ''}”`;
    if (question.length > MAX_QUESTION) throw tooLong(`The question ${name}`, MAX_QUESTION);
    if (answer.length > MAX_ANSWER) throw tooLong(`The answer to ${name}`, MAX_ANSWER);
  }
  return faq.filter(item => item.question || item.answer);
}

// Only what differs from the stored blog: opening one and saving it again writes nothing.
function readChanges(input, blog) {
  const changes = {};
  for (const field of BLOG_FIELDS) {
    if (!(field in input)) continue;
    let value;
    if (field === 'keywords') value = readKeywords(input.keywords);
    else if (field === 'faq') value = readFaq(input.faq);
    else if (field === 'slug') value = slugOf(input.slug);
    else value = readText(field, input[field]);
    // A list is compared by its content: the database gives an item's keys back in its own order.
    const same = Array.isArray(value)
      ? value.length === blog[field].length && value.every((item, i) => Object.keys(item).every(key => item[key] === blog[field][i][key]))
      : value === blog[field];
    if (!same) changes[field] = value;
  }
  if ('topic' in changes && !changes.topic) throw fail(400, 'A blog needs a topic.');
  return changes;
}

async function loadBlog(id) {
  const blog = /^\d{1,9}$/.test(id) ? await getBlog(Number(id)) : null;
  if (!blog) throw fail(404, 'This blog isn\'t here any more.');
  return blog;
}

// How the blog's Google Doc stands. Null before the job at Google has seen the blog. `changed`: someone changed the text
// there, and it isn't pulled in yet; `key` says which text of the Doc that is.
async function docStatus(id) {
  const doc = await getBlogDoc(id);
  return doc && {
    url: doc.doc_id && `https://docs.google.com/document/d/${doc.doc_id}/edit`,
    syncedVersion: doc.synced_version,
    syncedAt: doc.synced_at,
    problem: doc.problem,
    sheetProblem: doc.sheet_problem,
    changed: doc.drive_hash ? { key: doc.drive_hash, at: doc.drive_changed_at, by: doc.drive_changed_by } : null
  };
}

const loadBrief = async (id) => briefOf(await getFinishedSteps(id, ['google', 'web', 'outline']));
const costOf = async (id) => usdToInr(computeCostUsdForUsage(await getGenerationUsageForDraft(blogLogId(id))));

async function blogWithNotes(id) {
  const [blog, notes, sent, costInr, doc, post, drafting, brief, before, factCheck, links, overlap, copies, copyscape] = await Promise.all([
    loadBlog(String(id)), listBlogNotes(id), getHandOver(id), costOf(id), docStatus(id), getBlogPost(id), getDrafting(id), loadBrief(id), getTextBefore(id), getCheck(id, 'facts'), getLinks(id), getCheck(id, 'overlap'),
    getCheck(id, 'copies'), copyscapeStatus()
  ]);
  const topicChecks = TOPICS.includes(blog.stage) ? await topicPage(id) : null;
  const ownLinks = await checkOwnPages(linesOf({ body: blog.body, faq: [] }).flatMap(line => line.links.map(link => link.href)).filter(isOwnPage));
  return { ...blog, autoDrafts: config.blogs.drafting, draftPriceInr: Math.round(usdToInr(DRAFT_PRICE_USD)), wordpressReady: blogSiteReady(), notes, sent, ownLinks, doc, post, drafting, brief, before, factCheck, links, overlap, copies, copyscape, topicChecks, costInr };
}

const docNotPulledIn = () => fail(409, 'Someone changed the Google Doc. Pull that version in first.', 'doc_changed');
const changedElsewhere = (blog) => fail(409, `${blog.updated_by_name} changed this blog while you had it open.`, 'changed_elsewhere');

blogsRouter.get('/', asyncRoute(async (req, res) => {
  const { blogs, usage, publishedThisMonth, foundTopics } = await listBlogs();
  const costInr = (rows) => usdToInr(computeCostUsdForUsage(rows));
  res.json({
    blogs: blogs.map(blog => ({ ...blog, autoDrafts: config.blogs.drafting, wordpressReady: blogSiteReady(), costInr: costInr(usage.filter(row => row.blog_id === blog.id)) })),
    costThisMonthInr: costInr(usage.filter(row => row.this_month)),
    publishedThisMonth,
    foundTopics,
    autoTopics: config.blogs.topics
  });
}));

// While the search for topics is on, a topic that someone adds goes through the same checks (server/blogTopics/). When today's AI
// limit is reached, it's added all the same, and the checks wait.
const limitChecks = rateLimit({ windowMs: 5 * 60 * 1000, max: 20, keyFn: (req) => req.currentUser.id });
blogsRouter.post('/', editorsOnly, (req, res, next) => (config.blogs.topics ? limitChecks(req, res, next) : next()), asyncRoute(async (req, res) => {
  const topic = readText('topic', req.body?.topic ?? '');
  if (!topic) throw fail(400, 'Write the topic first.');
  const keyword = oneLine(req.body?.keyword);
  const id = await addTopic({
    topic,
    reason: readText('reason', req.body?.reason ?? ''),
    keywords: readKeywords(keyword ? [{ keyword, role: 'primary' }] : []),
    userId: req.currentUser.id
  });
  if (config.blogs.topics) {
    await startTopic(id, keyword);
    await startTopicChecks(id);
  }
  res.status(201).json({ blog: await blogWithNotes(id) });
}));

// The Settings tab, for the Admin: what's set, who set it, and how things stand with Copyscape.
const settingsPage = async () => {
  const [{ updatedAt, updatedBy }, copyscape] = await Promise.all([getBlogSettings(), copyscapeStatus()]);
  return { copyscape, updatedAt, updatedBy };
};
blogsRouter.get('/settings', requireRole('admin'), asyncRoute(async (req, res) => {
  res.json({ settings: await settingsPage() });
}));
blogsRouter.put('/settings', requireRole('admin'), asyncRoute(async (req, res) => {
  const { rule, limit } = req.body?.copyscape || {};
  if (!COPYSCAPE_RULES.includes(rule)) throw fail(400, `The Copyscape rule is one of: ${COPYSCAPE_RULES.join(', ')}`);
  if (!Number.isInteger(limit) || limit < 1 || limit > 99) throw fail(400, 'The limit has to be a whole number from 1 to 99.');
  await saveBlogSettings({ rule, limit, userId: req.currentUser.id });
  res.json({ settings: await settingsPage() });
}));

// The Style learning tab, for the Admin: the examples of how people changed the wording of Content Studio's drafts, the style
// that's in use, the one that's proposed, and what finding the rules would cost.
const stylePage = async () => {
  const [examples, counts, inUse, proposal, lastTurnedOn] = await Promise.all([listStyleExamples(), countStyleEdits(), getStyleInUse(), getProposal(), getLastTurnedOn()]);
  return { examples, counts, inUse, proposal, lastTurnedOn, priceInr: expectedCostInr(examples.filter(e => !e.leftOut)), autoDrafts: config.blogs.drafting };
};
blogsRouter.get('/style', requireRole('admin'), asyncRoute(async (req, res) => {
  res.json({ style: await stylePage() });
}));
// Leaves an example out, or takes that back.
blogsRouter.put('/style/examples/:id', requireRole('admin'), asyncRoute(async (req, res) => {
  const { leftOut } = req.body || {};
  if (typeof leftOut !== 'boolean') throw fail(400, 'leftOut must be true or false');
  const found = /^\d{1,9}$/.test(req.params.id) && await setExampleLeftOut(Number(req.params.id), leftOut);
  if (!found) throw fail(404, 'This example isn\'t here any more: its blog was sent to you again.');
  res.json({ style: await stylePage() });
}));
// "Find the rules": has Claude look for them in the examples. It goes on after this has answered, and the tab asks how it went,
// every few seconds.
blogsRouter.post(
  '/style/rules',
  requireRole('admin'),
  whenDraftingIsOn,
  rateLimit({ windowMs: 5 * 60 * 1000, max: 5, keyFn: (req) => req.currentUser.id }),
  requireAiBudget,
  asyncRoute(async (req, res) => {
    if (!(await countStyleEdits()).examples) throw fail(409, 'There are no examples to learn from.');
    await startFindingRules(req.currentUser.id);
    res.status(202).json({ proposal: await getProposal() });
  })
);
blogsRouter.get('/style/proposal', requireRole('admin'), asyncRoute(async (req, res) => {
  res.json({ proposal: await getProposal() });
}));
// What the Admin decides about a proposal: to turn it on, to keep the version in use, or later to go back to the rules before it.
const STYLE_DECISIONS = { turn_on: turnOnProposal, keep: dropProposal, take_back: takeBackTurnedOn };
blogsRouter.post('/style/proposals/:id', requireRole('admin'), asyncRoute(async (req, res) => {
  const { decision } = req.body || {};
  if (!Object.hasOwn(STYLE_DECISIONS, decision)) throw fail(400, `The decision is one of: ${Object.keys(STYLE_DECISIONS).join(', ')}`);
  const done = /^\d{1,9}$/.test(req.params.id) && await STYLE_DECISIONS[decision](Number(req.params.id));
  if (!done) throw fail(409, 'This changed in the meantime. Open Style learning again to see how it stands.');
  clearStyleCache();
  res.json({ style: await stylePage() });
}));

// Asks WordPress how the approved blogs' drafts stand now. The Admin's open board does that every minute, and when they come
// back from WordPress; the job at Google does it at each run. `changed`: how many had something new.
const asked = (look) => look.catch(e => { throw answerFor(e); });
blogsRouter.post('/wordpress/look', requireRole('admin'), asyncRoute(async (req, res) => {
  res.json({ changed: await asked(lookAtApproved()) });
}));
// The same for one blog, with what the question before publishing it says.
blogsRouter.get('/:id/wordpress', requireRole('admin'), asyncRoute(async (req, res) => {
  const { id } = await loadBlog(req.params.id);
  const pictures = await asked(lookAtBlog(id));
  const [{ version, stage, title, topic, updated_at: changedAt }, post, doc] = await Promise.all([loadBlog(req.params.id), getBlogPost(id), getBlogDoc(id)]);
  // Nothing changes an approved blog here until it's published, so that's when it was approved.
  const approvedAt = stage === 'wp_draft' ? changedAt : null;
  res.json({ name: title || topic, version, stage, approvedAt, post, pictures, docChanged: !!doc?.drive_hash, site: wordpressSite(config.blogs.wordpress.siteUrl) });
}));

blogsRouter.get('/:id', editorsOnly, asyncRoute(async (req, res) => {
  const blog = await loadBlog(req.params.id);
  res.json({ blog: await blogWithNotes(blog.id) });
}));

// `version` is the one the person was working on. Answers with the new one, not with the whole text again.
blogsRouter.put('/:id', editorsOnly, asyncRoute(async (req, res) => {
  const blog = await loadBlog(req.params.id);
  const { version, changes: input } = req.body || {};
  // The browser sends a save again when it got no answer (httpClient.js): the first one may have arrived after all.
  const mayBeSentAgain = version === blog.version - 1 && blog.updated_by_user_id === req.currentUser.id;
  if (version !== blog.version && !mayBeSentAgain) throw changedElsewhere(blog);
  if (!mayEditBlog(req.currentUser.role, blog.stage)) throw fail(403, 'You can only read this blog at the moment.');
  const changes = readChanges(Object(input), blog);
  if (!Object.keys(changes).length) {
    res.json({ version: blog.version, updated_at: blog.updated_at, text_key: blog.text_key, wording_key: blog.wording_key, body_key: blog.body_key });
    return;
  }
  if (mayBeSentAgain) throw changedElsewhere(blog);
  let saved;
  try {
    saved = await saveBlog(blog.id, { version: blog.version, stage: blog.stage, changes, userId: req.currentUser.id });
  } catch (e) {
    if (e.code === '23505') throw fail(409, 'Another blog already has this web address. Change the slug.', 'slug_taken');
    throw e;
  }
  if (!saved) throw changedElsewhere(await loadBlog(req.params.id));
  res.json(saved);
}));

// A new text for one section, for the person to compare with the old one. Nothing is saved.
blogsRouter.post(
  '/:id/sections/rewrite',
  editorsOnly,
  rateLimit({ windowMs: 5 * 60 * 1000, max: 20, keyFn: (req) => req.currentUser.id }),
  requireAiBudget,
  asyncRoute(async (req, res) => {
    const blog = await loadBlog(req.params.id);
    if (!mayEditBlog(req.currentUser.role, blog.stage)) throw fail(403, 'You can only read this blog at the moment.');
    if (!WRITTEN.includes(blog.stage)) throw fail(409, 'This blog isn\'t being written yet.');
    const html = req.body?.html ?? '';
    if (typeof html !== 'string' || html.length > MAX_SECTION) throw fail(400, 'This section is too long to rewrite in one go. Split it with a main heading (H2).');
    res.json(await rewriteSection({ blog, heading: oneLine(req.body?.heading).slice(0, 300), html: cleanBlogHtml(html) }));
  })
);

// The blog, when this person may have the text checked that they see: `version` is that one.
async function blogToCheck(req) {
  const blog = await loadBlog(req.params.id);
  if (req.body?.version !== blog.version) throw changedElsewhere(blog);
  if (!mayEditBlog(req.currentUser.role, blog.stage)) throw fail(403, 'You can only read this blog at the moment.');
  if (!WRITTEN.includes(blog.stage)) throw fail(409, 'This blog isn\'t being written yet.');
  if (!textOf(blog.body)) throw fail(409, 'There\'s no text to check yet.');
  return blog;
}

// "Check again": compares every figure with our facts, once more. It goes on after this has answered: the page then asks
// how it went, every few seconds.
blogsRouter.post(
  '/:id/fact-check',
  editorsOnly,
  whenDraftingIsOn,
  rateLimit({ windowMs: 5 * 60 * 1000, max: 10, keyFn: (req) => req.currentUser.id }),
  requireAiBudget,
  asyncRoute(async (req, res) => {
    const blog = await blogToCheck(req);
    await startFactCheck(blog);
    res.status(202).json({ check: await getCheck(blog.id, 'facts') });
  })
);
blogsRouter.get('/:id/fact-check', editorsOnly, asyncRoute(async (req, res) => {
  const { id } = await loadBlog(req.params.id);
  const [check, costInr] = await Promise.all([getCheck(id, 'facts'), costOf(id)]);
  res.json({ check, costInr });
}));

// "Suggest links": looks for live pages of ours to link to, in the same way.
blogsRouter.post(
  '/:id/links',
  editorsOnly,
  whenDraftingIsOn,
  rateLimit({ windowMs: 5 * 60 * 1000, max: 10, keyFn: (req) => req.currentUser.id }),
  requireAiBudget,
  asyncRoute(async (req, res) => {
    const blog = await blogToCheck(req);
    await startLinkSearch(blog);
    res.status(202).json({ check: await getLinks(blog.id) });
  })
);
blogsRouter.get('/:id/links', editorsOnly, asyncRoute(async (req, res) => {
  const { id } = await loadBlog(req.params.id);
  const [check, costInr] = await Promise.all([getLinks(id), costOf(id)]);
  res.json({ check, costInr });
}));
// Drops a suggested link, or takes that back. An accepted one is saved with the text, like any other link.
blogsRouter.put('/:id/links/dropped', editorsOnly, asyncRoute(async (req, res) => {
  const blog = await loadBlog(req.params.id);
  if (!mayEditBlog(req.currentUser.role, blog.stage)) throw fail(403, 'You can only read this blog at the moment.');
  const { url, dropped } = req.body || {};
  if (typeof dropped !== 'boolean') throw fail(400, 'dropped must be true or false');
  if (!(await getLinks(blog.id))?.result?.links.some(link => link.url === url)) throw fail(404, 'This link isn\'t suggested any more.');
  await setLinkDropped(blog.id, url, dropped);
  res.json({ check: await getLinks(blog.id) });
}));

// "Run checks again": compares the wording with our own pages, in the same way. It costs next to nothing and works on every
// blog, so it's there while the drafts are switched off, too.
blogsRouter.post(
  '/:id/overlap',
  editorsOnly,
  rateLimit({ windowMs: 5 * 60 * 1000, max: 10, keyFn: (req) => req.currentUser.id }),
  requireAiBudget,
  asyncRoute(async (req, res) => {
    const blog = await blogToCheck(req);
    await startOverlapCheck(blog);
    res.status(202).json({ check: await getCheck(blog.id, 'overlap') });
  })
);
blogsRouter.get('/:id/overlap', editorsOnly, asyncRoute(async (req, res) => {
  const { id } = await loadBlog(req.params.id);
  const [check, costInr] = await Promise.all([getCheck(id, 'overlap'), costOf(id)]);
  res.json({ check, costInr });
}));

// "Check with Copyscape": looks for the text on other websites, in the same way. A person saw the price first. It works on
// every blog, too, whatever the rule says about the drafts.
blogsRouter.post(
  '/:id/copies',
  editorsOnly,
  rateLimit({ windowMs: 5 * 60 * 1000, max: 10, keyFn: (req) => req.currentUser.id }),
  requireAiBudget,
  asyncRoute(async (req, res) => {
    if (!copyscapeConfigured()) throw fail(409, 'Copyscape isn\'t connected to Content Studio yet.');
    const blog = await blogToCheck(req);
    await startCopyCheck(blog);
    res.status(202).json({ check: await getCheck(blog.id, 'copies') });
  })
);
blogsRouter.get('/:id/copies', editorsOnly, asyncRoute(async (req, res) => {
  const { id } = await loadBlog(req.params.id);
  const [check, costInr] = await Promise.all([getCheck(id, 'copies'), costOf(id)]);
  res.json({ check, costInr });
}));

// The Google Doc, and the post in WordPress if there is one, for the open blog: asked every minute.
blogsRouter.get('/:id/doc', editorsOnly, asyncRoute(async (req, res) => {
  const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : 0;
  const [doc, post] = await Promise.all([docStatus(id), getBlogPost(id)]);
  res.json({ doc, post });
}));

// How far Content Studio is with the draft, and the draft's brief, for the open blog: asked every minute. `drafting` is null
// when a person has the blog.
blogsRouter.get('/:id/drafting', editorsOnly, asyncRoute(async (req, res) => {
  const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : 0;
  const [drafting, brief] = await Promise.all([getDrafting(id), loadBrief(id)]);
  res.json({ drafting, brief });
}));

// "Try again", after a problem. The job at Google does it at its next run.
blogsRouter.post('/:id/drafting/try-again', editorsOnly, whenDraftingIsOn, asyncRoute(async (req, res) => {
  const blog = await loadBlog(req.params.id);
  // Someone else may have pressed it a moment ago: then it's what they wanted, too.
  await tryDraftingAgain(blog.id);
  res.json({ drafting: await getDrafting(blog.id) });
}));

// What someone wrote in the Google Doc, as changes to the blog: { changes, pictures, key }.
async function readDriveCopy(blog) {
  const row = await getDriveCopy(blog.id);
  if (!row) throw fail(409, 'There\'s nothing to pull: the Google Doc and this blog have the same text.', 'doc_changed');
  const { pictures, body, ...fields } = row.drive_copy;
  try {
    return { changes: readChanges({ ...fields, body: protectAgain(blog.body, body) }, blog), pictures, key: row.drive_hash };
  } catch (e) {
    throw e.status ? fail(409, `The Google Doc can't be pulled in as it is. ${e.message}`) : e;
  }
}

// The Doc's version, to compare with the one here.
blogsRouter.get('/:id/drive-version', editorsOnly, asyncRoute(async (req, res) => {
  const blog = await loadBlog(req.params.id);
  const { changes, pictures, key } = await readDriveCopy(blog);
  const { title, body, faq, slug, seo_title, meta_description, summary } = blog;
  res.json({ version: { title, body, faq, slug, seo_title, meta_description, summary, ...changes }, pictures, key });
}));

// Puts the Doc's version in the blog's place. `version`: the blog the person was working on, `key`: the Doc's text they
// were told about.
blogsRouter.post('/:id/pull', editorsOnly, asyncRoute(async (req, res) => {
  const blog = await loadBlog(req.params.id);
  if (req.body?.version !== blog.version) throw changedElsewhere(blog);
  if (!mayEditBlog(req.currentUser.role, blog.stage)) throw fail(403, 'You can only read this blog at the moment.');
  const { changes, key } = await readDriveCopy(blog);
  const docChanged = () => fail(409, 'The Google Doc has changed again. Look at the newest version first.', 'doc_changed');
  if (req.body.key !== key) throw docChanged();
  let done;
  try {
    done = await pullDriveCopy(blog.id, {
      hash: key, sentHash: sentHashOf({ ...blog, ...changes }), version: blog.version, stage: blog.stage, changes, userId: req.currentUser.id
    });
  } catch (e) {
    if (e.code === '23505') throw fail(409, 'Another blog already has the web address (slug) that\'s in the Google Doc. Change it in the Doc.', 'slug_taken');
    throw e;
  }
  if (done === 'doc') throw docChanged();
  if (done === 'blog') throw changedElsewhere(await loadBlog(req.params.id));
  res.json({ blog: await blogWithNotes(blog.id) });
}));

// Who hears about a hand-off, as for pages (STATUS_ACTIONS in routes/drafts.js). Nobody has to do anything about an approval:
// that only shows in Activity on the Admin's phone.
const TOLD = {
  send_to_admin: { type: 'sent_to_admin', recipientRole: 'admin' },
  send_back: { type: 'reverted_to_senior', recipientRole: 'senior' }
};

blogsRouter.post('/:id/actions', editorsOnly, asyncRoute(async (req, res) => {
  const { action, version } = req.body || {};
  const spec = Object.hasOwn(BLOG_ACTIONS, action) ? BLOG_ACTIONS[action] : null;
  if (!spec) throw fail(400, `action must be one of: ${Object.keys(BLOG_ACTIONS).join(', ')}`);
  const blog = await loadBlog(req.params.id);
  if (version !== blog.version) throw changedElsewhere(blog);
  if (!mayDo(action, req.currentUser.role, blog.stage)) throw fail(403, 'This blog can\'t be moved like that at the moment.');
  if (action === 'redraft' && !config.blogs.drafting) throw switchedOff();
  if (spec.whenStopped) {
    // While the drafts are switched off, nothing goes on by itself: only a run that's still under way keeps the blog.
    const { doing, problem } = await getDrafting(blog.id) || {};
    if (config.blogs.drafting ? !problem : doing) throw fail(409, 'Content Studio is writing this blog at the moment.');
  }
  const message = String(req.body.message ?? '').trim().slice(0, MAX_MESSAGE);
  if (spec.needsMessage && !message) throw fail(400, 'Write why first.');
  const missing = missingIn(blog, action);
  if (missing.length) throw fail(409, `Still missing: ${listOf(missing)}.`);

  if (action === 'publish') {
    await publishBlog(blog.id, req.currentUser.id);
    res.json({ blog: await blogWithNotes(blog.id) });
    return;
  }
  if (action === 'redraft') {
    const sent = await sendBackToDrafting(blog.id, { version: blog.version, note: message, by: req.currentUser.name, userId: req.currentUser.id });
    if (sent === 'doc') throw docNotPulledIn();
    if (sent === 'blog') throw changedElsewhere(await loadBlog(req.params.id));
    res.json({ blog: await blogWithNotes(blog.id) });
    return;
  }

  // A blog belongs to the Senior who approved its topic, then to whoever writes it. One the Admin approved is for
  // any Senior until then.
  const takesIt = ['approve_and_write', 'start_writing', 'take_over'].includes(action) || (action === 'approve_topic' && req.currentUser.role === 'senior');
  const moved = await moveBlog(blog.id, {
    version: blog.version,
    from: blog.stage,
    to: spec.to,
    whenIdle: !!spec.whenStopped,
    docPulledIn: !!spec.docPulledIn,
    notInWordPress: !!spec.notInWordPress,
    changes: action === 'take_over' ? draftSoFar({ blog, done: await getFinishedSteps(blog.id) }) : {},
    userId: req.currentUser.id,
    seniorId: takesIt ? req.currentUser.id : null,
    rejectionReason: action === 'reject_topic' ? message : '',
    notification: TOLD[action] ? { ...TOLD[action], message: message || null } : null,
    event: action === 'approve' ? 'approved' : null
  });
  if (moved === 'doc') throw docNotPulledIn();
  if (moved === 'sending') throw fail(409, 'This blog is going to WordPress at this moment. Try again in a few minutes.');
  if (moved === 'post') throw fail(409, 'WordPress has a draft of this blog. Delete it there first. Content Studio notices that by itself.', 'in_wordpress');
  if (moved === 'blog') throw changedElsewhere(await loadBlog(req.params.id));
  if (action === 'send_to_admin') await collectStyleEdits(blog, req.currentUser.id);
  res.json({ blog: await blogWithNotes(blog.id) });
}));
