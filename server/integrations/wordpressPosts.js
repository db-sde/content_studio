// The automated blogs' posts in WordPress (server/blogWordpress/send.js), on the website that's set for blogs
// (config.blogs.wordpress). Only publishPost makes one live.
import { addressKey } from '../../src/config/blogs.js';
import { decodeText } from '../../src/config/textEntities.js';
import { config } from '../config.js';
import { wpRequest } from './wordpressClient.js';

const POSTS = config.wordpress.postTypeSlugs.blog;
const ANY_STATUS = 'publish,future,draft,pending,private';
const PER_PAGE = 100;

const ask = (method, path, json) => wpRequest(method, path, { json, site: config.blogs.wordpress });
const query = (params) => new URLSearchParams(params).toString();
const textOf = (field) => field?.raw ?? field?.rendered ?? '';

export const blogSiteReady = () => ['siteUrl', 'appUser', 'appPassword'].every(key => config.blogs.wordpress[key]);

const IN_FULL = { context: 'edit', _embed: 'wp:term', _fields: 'id,status,slug,link,permalink_template,date_gmt,title.raw,content.raw,featured_media,_links,_embedded' };

// What a post has of what the writer and the Admin add in WordPress. `images`: how many, with the featured one (`mainImage`),
// which may also be in the text. "Uncategorized" is where WordPress puts every new post, so that's no category.
function detailsOf({ title, content, featured_media: main, _embedded: embedded }) {
  const inText = content.raw.match(/<img\s/gi)?.length || 0;
  const mainInText = new RegExp(`\\bwp-image-${main}\\b`).test(content.raw);
  const terms = (embedded?.['wp:term'] || []).flat().filter(term => term.slug !== 'uncategorized');
  const names = (taxonomy) => terms.filter(term => term.taxonomy === taxonomy).map(term => decodeText(term.name));
  return { title: decodeText(title.raw), mainImage: !!main, images: inText + (main && !mainInText ? 1 : 0), categories: names('category'), tags: names('post_tag') };
}

const MAX_PICTURES = 3;
// The addresses of its first pictures, the featured one first, in a small size when it has one.
function picturesOf({ content, featured_media: main, _embedded: embedded }) {
  const featured = embedded?.['wp:featuredmedia']?.[0];
  const inText = (content.raw.match(/<img\s[^>]*>/gi) || []).filter(tag => !(featured?.source_url && new RegExp(`\\bwp-image-${main}\\b`).test(tag)));
  return [featured?.media_details?.sizes?.medium?.source_url || featured?.source_url, ...inText.map(tag => decodeText(/\ssrc="([^"]+)"/i.exec(tag)?.[1] || ''))].filter(Boolean).slice(0, MAX_PICTURES);
}

// { id, status, slug, address, publishedAt, details, pictures }. The address is the one it will have as long as it isn't live.
function seenAs(post) {
  const { id, status, slug, link, permalink_template: template, date_gmt: date, content } = post;
  const isLive = status === 'publish';
  return {
    id, status, slug,
    address: isLive ? link : template?.replace(/%(?:postname|pagename)%/, slug) || null,
    publishedAt: isLive ? `${date}Z` : null,
    details: content ? detailsOf(post) : null,
    pictures: content ? picturesOf(post) : []
  };
}

// One post. Null when it was deleted for good.
async function findPost(id) {
  const one = (params) => ask('GET', `${POSTS}/${id}?${query(params)}`);
  try {
    return seenAs(await one(IN_FULL));
  } catch (e) {
    if (e.code === 'rest_post_invalid_id') return null;
    if (e.code !== 'rest_forbidden_context') throw e;
  }
  // Someone else is its author now. Then this login only sees it like any reader does, once it's live.
  try {
    return seenAs(await one({ _fields: 'id,status,slug,link,date_gmt' }));
  } catch (e) {
    if (e.code !== 'rest_forbidden') throw e;
    return { id, status: 'no_access' };
  }
}

// How these posts stand now: a Map of id -> what seenAs says, or null for one that was deleted for good. `withFeatured`: with
// the featured image among the pictures, which WordPress has to look up for each.
export async function findPosts(ids, { withFeatured = false } = {}) {
  const found = new Map();
  for (let i = 0; i < ids.length; i += PER_PAGE) {
    const some = ids.slice(i, i + PER_PAGE);
    const posts = await ask('GET', `${POSTS}?${query({ include: some.join(','), status: `${ANY_STATUS},trash`, per_page: PER_PAGE, ...IN_FULL, ...(withFeatured ? { _embed: 'wp:term,wp:featuredmedia' } : {}) })}`);
    for (const post of posts) found.set(post.id, seenAs(post));
  }
  // WordPress leaves out what's gone, but also what this login may not see. Only the first is told apart by asking.
  for (const id of ids) if (!found.has(id)) found.set(id, await findPost(id));
  return found;
}

// Which of these posts readers can see now, whoever their author is: a Map of id -> { title, address, changedAt }.
export async function findLivePosts(ids) {
  const found = new Map();
  for (let i = 0; i < ids.length; i += PER_PAGE) {
    const posts = await ask('GET', `${POSTS}?${query({ include: ids.slice(i, i + PER_PAGE).join(','), status: 'publish', per_page: PER_PAGE, _fields: 'id,link,title,modified_gmt' })}`);
    for (const { id, link, title, modified_gmt: changed } of posts) found.set(id, { title: decodeText(textOf(title)), address: link, changedAt: `${changed}Z` });
  }
  return found;
}

// The posts at these addresses, as far as the login may see them: [{ id, status, slug, title }].
export async function findByAddress(slugs) {
  const posts = await ask('GET', `${POSTS}?${query({ slug: slugs.join(','), status: ANY_STATUS, _fields: 'id,status,slug,title' })}`);
  return posts.map(({ id, status, slug, title }) => ({ id, status, slug, title: textOf(title) }));
}

// What a post says, as it's stored: { title, content }.
export async function readPost(id) {
  const { title, content } = await ask('GET', `${POSTS}/${id}?${query({ context: 'edit', _fields: 'title,content' })}`);
  return { title: textOf(title), content: textOf(content) };
}

// The text of a post that's live. When someone else is its author now, it's the one readers get.
export async function readContent(id) {
  const one = async (params) => textOf((await ask('GET', `${POSTS}/${id}?${query({ _fields: 'content', ...params })}`)).content);
  try {
    return await one({ context: 'edit' });
  } catch (e) {
    if (e.code !== 'rest_forbidden_context') throw e;
    return one({});
  }
}

// Makes a draft. Returns { id, status, slug }: the slug is another one than asked for when that was taken.
export const makeDraft = ({ title, slug, content }) => ask('POST', POSTS, { title, slug, content, status: 'draft' });

// Fills in the website's own fields of a post, and leaves the rest as it is. They need a request of their own: sent along
// when the post is made, this website drops them without a word. Returns { slug, lost }, `lost` being the ones it didn't keep.
export async function fillFields(id, fields) {
  const { slug, acf } = await ask('PUT', `${POSTS}/${id}`, { acf: fields });
  return { slug, lost: Object.keys(fields).filter(key => fields[key] && !acf?.[key]) };
}

// Has the website's SEO plugin (Rank Math) tell Google the title and the description in the post's own fields, whatever the
// plugin is set to do for blogs. It looks them up each time, so a correction in WordPress counts, too. Returns false when this
// login may not do that.
export async function showFieldsToGoogle(id) {
  const meta = { rank_math_title: '%customfield(seo_title)%', rank_math_description: '%customfield(meta_description)%' };
  try {
    await wpRequest('POST', 'updateMeta', { api: 'rankmath/v1', json: { objectID: id, objectType: 'post', meta }, site: config.blogs.wordpress });
  } catch (e) {
    if (e.code === 'rest_forbidden') return false;
    if (e.code !== 'rest_no_route') throw e; // that is a website without the plugin
  }
  return true;
}

// What else is live at this address, of any kind: { title }, or null. `ownId`: our post's. WordPress only makes sure that no two
// posts have the same address, not a post and a page.
export async function findLiveAt(address, ownId) {
  const slug = decodeURIComponent(new URL(address).pathname.split('/').findLast(Boolean) || '');
  const types = [...new Set([...Object.values(config.wordpress.postTypeSlugs), 'pages'])];
  const found = await Promise.all(types.map(type => ask('GET', `${type}?${query({ slug, _fields: 'id,link,title' })}`).catch(e => {
    if (e.code === 'rest_no_route') return []; // this website doesn't have that kind of page
    throw e;
  })));
  const other = found.flat().find(page => page.id !== ownId && addressKey(page.link) === addressKey(address));
  return other ? { title: textOf(other.title) } : null;
}

// Makes a post live. Answers with how it stands then: WordPress schedules one with a date in the future instead.
export const publishPost = async (id) => seenAs(await ask('PUT', `${POSTS}/${id}?${query({ _fields: 'id,status,slug,link,date_gmt' })}`, { status: 'publish' }));
