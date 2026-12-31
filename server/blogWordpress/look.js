// How the approved blogs' drafts in WordPress stand now. People add images, a category and tags there, delete a draft, or put
// it live. The job at Google looks at each run (send.js), an open board of the Admin's every minute, and "Publish" right
// before it does anything (publish.js).
import { config } from '../config.js';
import { blogSiteReady, findPosts } from '../integrations/wordpressPosts.js';
import { listApprovedBlogs, noteBlogPost, setPublished } from '../repositories/blogWordpressRepo.js';

// WordPress puts a number after an address that's taken. Nobody wants that one on the website.
export function numbered(given, wanted) {
  if (!given?.startsWith(`${wanted}-`) || !/^\d+$/.test(given.slice(wanted.length + 1))) return null;
  return `The address “${wanted}” was taken, so WordPress made it “${given}”. Change it there before the blog is published.`;
}

// Looks at the posts of these blogs (as listApprovedBlogs gives them), and stores and adds to each blog how its post stands.
// One that somebody put live in WordPress is published now. Returns how many had something new. `options`: see findPosts.
export async function lookAtPosts(blogs, options) {
  const { siteUrl } = config.blogs.wordpress;
  const sent = blogs.filter(blog => blog.post_id);
  const posts = await findPosts(sent.filter(blog => blog.site === siteUrl).map(blog => blog.post_id), options);
  let changed = 0;
  for (const blog of sent) {
    const post = blog.site === siteUrl ? posts.get(blog.post_id) : { status: 'other_site' };
    const now = { post_status: post?.status || 'gone' };
    if (post?.address) now.address = post.address;
    if (post?.details) now.details = post.details;
    if (post?.slug && blog.sent_version) now.problem = numbered(post.slug, blog.slug);
    Object.assign(blog, now, { published_at: post?.publishedAt || null, pictures: post?.pictures || [] });
    // Without its SEO details it isn't finished: the job fills those in first.
    const isNew = now.post_status === 'publish' && blog.sent_version ? await setPublished(blog.id, blog) : await noteBlogPost(blog.id, blog.post_id, now);
    if (isNew) changed += 1;
  }
  return changed;
}

let looking = null;
// The same for all approved blogs. Boards that ask at the same time share one look.
export async function lookAtApproved() {
  if (!blogSiteReady()) return 0;
  looking ||= listApprovedBlogs().then(blogs => lookAtPosts(blogs)).finally(() => { looking = null; });
  return looking;
}

// The same for one blog, before it's published. Returns the addresses of its first pictures.
export async function lookAtBlog(id) {
  if (!blogSiteReady()) return [];
  const [blog] = await listApprovedBlogs(id);
  if (!blog) return [];
  await lookAtPosts([blog], { withFeatured: true });
  return blog.pictures || [];
}
