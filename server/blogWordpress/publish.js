// "Publish": puts an approved blog's draft in WordPress live. Only the Admin does that, one blog at a time.
import { blogSiteReady, findLiveAt, findPosts, publishPost } from '../integrations/wordpressPosts.js';
import { claimBlogPost, noteBlogPost, saveBlogPost, setPublished } from '../repositories/blogWordpressRepo.js';
import { listOf, missingInDraft } from '../../src/config/blogs.js';
import { decodeText } from '../../src/config/textEntities.js';
import { readPublishedBlog } from '../kb/sync.js';
import { isoAfter } from '../utils/time.js';
import { lookAtPosts } from './look.js';
import { answerFor } from './problems.js';

// A server that stopped halfway keeps the blog for no longer than this.
const CLAIM_MS = 3 * 60 * 1000;

function refused(message, status = 409) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const NOT_A_DRAFT = {
  gone: 'Its draft was deleted in WordPress.',
  trash: 'Its draft was deleted in WordPress.',
  other_site: 'Its draft is on another website than the one blogs go to now.',
  no_access: 'Somebody else is the author of its draft in WordPress now, so Content Studio may not publish it.',
  future: 'It\'s scheduled in WordPress: it goes live there by itself.',
  private: 'It\'s private in WordPress. Make it a draft again there first.'
};

// Why this blog can't go live as it stands, or null.
function whyNotYet({ post_id: postId, post_status: status, sent_version: sentVersion, problem, details }) {
  if (!postId) return 'WordPress has no draft of this blog yet.';
  if (NOT_A_DRAFT[status]) return NOT_A_DRAFT[status];
  if (!sentVersion) return 'Its SEO details aren\'t in WordPress yet. Content Studio adds them by itself.';
  if (status === 'publish') return null;
  if (problem) return problem;
  const missing = missingInDraft(details);
  return missing.length ? `The draft in WordPress still needs ${listOf(missing)}.` : null;
}

// Makes the post live. When WordPress's answer gets lost, it may be live all the same, so that's looked up.
async function putLive(id) {
  try {
    return await publishPost(id);
  } catch (e) {
    let post;
    try {
      post = (await findPosts([id])).get(id);
    } catch {
      throw e.wpStatus && e.wpStatus < 500 ? e : refused('WordPress stopped answering, so it isn\'t clear yet whether the blog is live. Content Studio looks again by itself.', 504);
    }
    if (post?.status === 'publish') return post;
    throw e;
  }
}

async function publish(blog, userId) {
  if (blog.post_id) await lookAtPosts([blog]);
  const why = whyNotYet(blog);
  if (why) throw refused(why);
  if (blog.post_status !== 'publish') {
    const other = await findLiveAt(blog.address, blog.post_id);
    if (other) throw refused(`“${decodeText(other.title)}” is already live at ${blog.address}. Change the address of one of the two in WordPress first.`);
    const post = await putLive(blog.post_id);
    if (post.status !== 'publish') {
      await noteBlogPost(blog.id, blog.post_id, { post_status: post.status });
      throw refused(post.status === 'future' ? 'WordPress didn\'t put it live, because the draft has a date in the future. It\'s scheduled for that date now. To publish it today, change the date in WordPress.' : 'WordPress didn\'t put it live. Open the draft there to see why.');
    }
    Object.assign(blog, { address: post.address, published_at: post.publishedAt });
  }
  await setPublished(blog.id, blog, userId);
  readPublishedBlog();
}

export async function publishBlog(id, userId) {
  if (!blogSiteReady()) throw refused('Content Studio isn\'t connected to WordPress for blogs yet.');
  // Taken on like the job does, so a second tap, or a run of the job, can't get in between.
  const row = await claimBlogPost(id, isoAfter(CLAIM_MS));
  if (!row) throw refused('Content Studio is busy with this blog at this moment. Look again in a few minutes.');
  try {
    await publish({ ...row, id, slug: row.blog.slug }, userId);
  } catch (e) {
    throw answerFor(e);
  } finally {
    await saveBlogPost(id, { busy_until: null });
  }
}
