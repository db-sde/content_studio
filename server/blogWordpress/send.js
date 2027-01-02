// Makes a draft in WordPress of every blog that the Admin approved. Runs as a part of the job at Google (server/kb/job.js),
// right after the blogs' Google Docs were looked at: Drive is the master copy, so what someone changed there since the
// approval has to be pulled in first.
//
// A blog never gets a second draft: the post's number is stored as soon as WordPress gives it, and one that was made without
// its number getting here is found by its address. From then on people work on it in WordPress, so nothing here writes over
// its text, and Content Studio's own is locked (BLOG_ACTIONS.take_back in src/config/blogs.js).
import { config } from '../config.js';
import { readText } from '../blogDocs/sync.js';
import { findFile } from '../integrations/googleDocs.js';
import { blogSiteReady, fillFields, findByAddress, makeDraft, readPost, showFieldsToGoogle } from '../integrations/wordpressPosts.js';
import { claimBlogPost, listApprovedBlogs, saveBlogPost, savePostProblem } from '../repositories/blogWordpressRepo.js';
import { isInWordPress, listOf } from '../../src/config/blogs.js';
import { decodeText } from '../../src/config/textEntities.js';
import { isoAfter } from '../utils/time.js';
import { lookAtApproved, lookAtPosts, numbered } from './look.js';
import { isSamePost, postOf } from './post.js';
import { problem, whyNot } from './problems.js';

// A run that was stopped halfway has a blog for no longer than this.
const CLAIM_MS = 10 * 60 * 1000;
const FIELD_NAMES = { complete_page_summary: 'the summary', seo_title: 'the SEO title', meta_description: 'the meta description', reading_time: 'the reading time' };

// The last look before a blog leaves for WordPress: whether its Doc still says what we know. Another time alone means
// nothing: Google changes that by itself, too.
async function isDocTheSame(doc) {
  if (!config.blogs.folderId) return true;
  const file = await findFile(doc.doc_id);
  if (!file || file.trashed) return false;
  return file.modifiedTime === doc.doc_modified_at || (await readText(doc.doc_id)).hash === doc.doc_hash;
}

// The blog's draft: the one an earlier run made, also when WordPress put a number behind its address, or a new one.
async function findOrMake(post) {
  const there = await findByAddress([post.slug, `${post.slug}-2`, `${post.slug}-3`]);
  for (const { id, status } of there.filter(p => p.status === 'draft')) {
    if (isSamePost(await readPost(id), post)) return { id, status };
  }
  const taken = there.find(p => p.slug === post.slug);
  if (taken) {
    throw problem(`WordPress already has “${decodeText(taken.title)}” at the address “${post.slug}”${taken.status === 'publish' ? '' : ', which isn\'t live'}. Change the address there, or take the approval back and change it here.`);
  }
  return makeDraft(post);
}

async function sendBlog(id) {
  const row = await claimBlogPost(id, isoAfter(CLAIM_MS));
  if (!row) return null; // another run is busy with it, or the approval was taken back
  try {
    // The next run looks at the Doc first, and then knows what changed.
    if (!row.post_id && !await isDocTheSame(row.doc)) {
      await saveBlogPost(id, { busy_until: null });
      return null;
    }
    const post = postOf(row.blog);
    let postId = row.post_id;
    if (!postId) {
      const made = await findOrMake(post);
      postId = made.id;
      await saveBlogPost(id, { site: config.blogs.wordpress.siteUrl, post_id: postId, post_status: made.status });
    }
    const { slug, lost } = await fillFields(postId, post.fields);
    if (lost.length) throw problem(`WordPress didn't keep ${listOf(lost.map(key => FIELD_NAMES[key]))}.`);
    if (!await showFieldsToGoogle(postId)) throw problem('WordPress doesn\'t let Content Studio set the title and description for Google. Its user there needs the right “On-Page General Settings” (Rank Math, Role Manager).');
    await saveBlogPost(id, { sent_version: row.blog.version, sent_at: isoAfter(0), problem: numbered(slug, post.slug), busy_until: null });
    return 'made';
  } catch (e) {
    await saveBlogPost(id, { problem: whyNot(e, `blog ${id}'s draft in WordPress`), busy_until: null });
    return 'failed';
  }
}

// Whether a blog can go now. `synced_version`: its Google Doc was brought in step with it since the approval.
const isDue = (blog) => !blog.sent_version
  && (blog.post_id ? isInWordPress(blog) : !blog.doc_changed && (!config.blogs.folderId || blog.synced_version === blog.version));

// Returns what to write in the job's log, or '' when there was nothing to do.
export async function sendBlogsToWordPress() {
  if (!blogSiteReady()) return '';
  const blogs = await listApprovedBlogs();
  if (!blogs.length) return '';
  try {
    await lookAtPosts(blogs);
  } catch (e) {
    const why = whyNot(e, 'looking at the blogs in WordPress');
    await savePostProblem(blogs.filter(isDue).map(blog => blog.id), why);
    return `Blogs not sent to WordPress: ${why}`;
  }
  const did = [];
  for (const blog of blogs.filter(isDue)) did.push(await sendBlog(blog.id));
  const count = (what) => did.filter(d => d === what).length;
  // What the new ones have, which is what they still need. The next run looks again anyway.
  if (count('made')) await lookAtApproved().catch(e => whyNot(e, 'looking at the new drafts in WordPress'));
  return [[count('made'), 'made a draft in WordPress'], [count('failed'), 'not sent to WordPress, with a problem']]
    .filter(([n]) => n).map(([n, what]) => `Blogs ${what}: ${n}.`).join(' ');
}
