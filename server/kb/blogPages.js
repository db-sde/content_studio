// The automated blogs that are live, as pages of the knowledge base: new blogs link to them, and are checked for repeating
// their text. That's read back from WordPress, where people correct a blog before it goes live and after.
//
// New blogs aren't written from them (findSections in kbRepo.js), and they give no facts: what they say came from our other
// pages, so they can't confirm it. Their summary and keywords are known, so Claude doesn't have to read them.
import { config } from '../config.js';
import { wordpressSite } from '../integrations/wordpressClient.js';
import { blogSiteReady, findLivePosts, readContent } from '../integrations/wordpressPosts.js';
import { listPublishedBlogs } from '../repositories/blogWordpressRepo.js';
import { markPagesRemoved, saveBlogDetails, savePages } from '../repositories/kbRepo.js';
import { listUniversities, listAllPrograms } from '../repositories/universitiesRepo.js';
import { isOwnPage } from '../../src/config/blogs.js';
import { whyNot } from '../blogWordpress/problems.js';
import { KnowledgeBaseError } from './errors.js';
import { htmlToMarkdown } from './studioPages.js';
import { readTitle } from './tagging.js';

// Blogs link to our own website only, never to a test site.
const isOnOurSite = (address) => isOwnPage(address) && !wordpressSite(address).staging;

async function livePosts(ids) {
  try {
    return await findLivePosts(ids);
  } catch (e) {
    throw new KnowledgeBaseError(`WordPress didn't say which blogs are live. ${whyNot(e, 'looking at the published blogs')} It's asked again at the next sync.`, 'wordpress');
  }
}

// Brings kb_pages in line with the published blogs. Reads no blog's text. `onlyNew`: looks only at those that aren't in it yet.
// Otherwise it also finds the ones that were edited in WordPress since, or taken offline there.
export async function syncBlogPages({ onlyNew = false } = {}) {
  if (!blogSiteReady()) return;
  const blogs = (await listPublishedBlogs(config.blogs.wordpress.siteUrl)).filter(blog => !onlyNew || !blog.known);
  const posts = blogs.length ? await livePosts(blogs.map(blog => blog.postId)) : new Map();
  const live = blogs.filter(blog => posts.has(blog.postId)).map(({ id, postId }) => ({ id, ...posts.get(postId) }));
  if (live.length) {
    const [universities, programs] = await Promise.all([listUniversities(), listAllPrograms()]);
    await savePages('blog', live.map(({ id, title, changedAt }) => {
      // A blog may be about no university or about several.
      const { university, program } = readTitle(title, { universities, programs });
      return { id, title, pageType: 'blog', universityId: university?.id ?? null, programId: program?.id ?? null, revision: changedAt, status: 'pending' };
    }));
    await saveBlogDetails(live.map(({ id, address }) => ({ id, url: isOnOurSite(address) ? address : null })));
  }
  if (!onlyNew) await markPagesRemoved('blog', live.map(blog => blog.id));
}

export async function readBlogText(postId) {
  let html;
  try {
    html = await readContent(postId);
  } catch (e) {
    throw new KnowledgeBaseError(whyNot(e, `reading post ${postId}`), 'wordpress');
  }
  const text = htmlToMarkdown(html, { keepLevels: true });
  if (!text) throw new KnowledgeBaseError('The blog has no text in WordPress.', 'empty');
  return text;
}
