// An approved blog becomes a draft in WordPress (server/blogWordpress), made by the job at Google. A blog never gets a second
// one, nothing goes there that someone changed in the Google Doc after the approval, and what people do in WordPress is
// never written over. Once the draft has its images, a category and tags, the Admin publishes it. WordPress is a stand-in on
// this machine, with a login that has the role Author.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { startTestApp } from './helpers/testApp.js';
import { startGemini } from './helpers/geminiStub.js';
import { startGoogleDocs } from './helpers/googleDocsStub.js';
import { config } from '../server/config.js';
import { blocksOf, isSamePost, postOf } from '../server/blogWordpress/post.js';
import { sendBlogsToWordPress } from '../server/blogWordpress/send.js';
import { syncBlogPages } from '../server/kb/blogPages.js';
import { indexDuePages } from '../server/kb/indexer.js';
import { closestLivePages, searchKnowledgeBase, sectionsToCompare } from '../server/kb/search.js';
import { factsAreDue } from '../server/repositories/kbFactsRepo.js';
import { syncBlogDocs } from '../server/blogDocs/sync.js';
import { imagesLine, namesLine, paceLine, stageLabel, waitsForUser, withWhom, wordpressLine } from '../src/blogs/boardRules.js';
import { afterApproval } from '../src/blogs/reviewChecks.js';
import { blogsLine, draftCard, draftParts, nextBlog, sortDrafts } from '../src/phone/phoneLogic.js';
import { isoAfter } from '../server/utils/time.js';

const PASSWORD = 'abcd efgh ijkl';

async function startWordPress() {
  // `failures`: [{ on: /^POST/, status, body, afterwards }]: the next request like that fails, before or after it's done.
  // `address`: where readers find it, when that's another website than this stand-in.
  // `seoPlugin`: whether it has Rank Math, and whether our login may use it ('refuses').
  const wordpress = { posts: new Map(), pages: [], calls: [], failures: [], dropsFields: false, seoPlugin: true };
  let last = 500;
  const live = (post) => post.status !== 'trash';
  const add = ({ slug, ...post }) => {
    let free = slug;
    for (let n = 2; [...wordpress.posts.values()].some(p => live(p) && p.slug === free); n++) free = `${slug}-${n}`;
    const made = { id: ++last, acf: {}, author: 'us', content: '', featured: 0, categories: ['Uncategorized'], tags: [], date: '2026-01-01T06:30:00', ...post, slug: free };
    wordpress.posts.set(made.id, made);
    return made;
  };
  const refuse = (res, status, code, message) => res.status(status).json({ code, message });

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const call = `${req.method} ${req.path.replace('/wp-json/wp/v2/', '')}`;
    wordpress.calls.push(call);
    if (req.headers.authorization !== `Basic ${Buffer.from(`blogs:${PASSWORD}`).toString('base64')}`) return refuse(res, 401, 'incorrect_password', 'The provided password is an invalid application password.');
    const failure = wordpress.failures[0]?.on.test(call) ? wordpress.failures.shift() : null;
    if (!failure) return next();
    if (!failure.afterwards) return res.status(failure.status).json(failure.body);
    res.json = () => { res.json = Object.getPrototypeOf(res).json.bind(res); return res.status(failure.status).json(failure.body); };
    return next();
  });
  const featuredImage = (id) => ({ id, source_url: `${wordpress.siteUrl}/${id}.png`, media_details: { sizes: { medium: { source_url: `${wordpress.siteUrl}/${id}-300x169.png` } } } });
  // Only what was asked for, as WordPress answers it.
  const answer = (req, post) => {
    const text = (value) => (req.query.context === 'edit' ? { raw: value, rendered: value } : { rendered: value });
    const terms = (taxonomy, names) => names.map(name => ({ taxonomy, name, slug: name.toLowerCase() }));
    const all = {
      id: post.id, status: post.status, slug: post.slug, title: text(post.title), content: text(post.content), acf: post.acf, featured_media: post.featured, date_gmt: post.date, modified_gmt: post.modified || post.date,
      link: post.status === 'publish' ? `${wordpress.address}/blog/${post.slug}/` : `${wordpress.siteUrl}/?p=${post.id}`,
      ...(req.query.context === 'edit' ? { permalink_template: `${wordpress.siteUrl}/blog/%postname%/` } : {}),
      ...(req.query._embed ? { _embedded: { 'wp:term': [terms('category', post.categories), terms('post_tag', post.tags)], ...(req.query._embed.includes('wp:featuredmedia') && post.featured ? { 'wp:featuredmedia': [featuredImage(post.featured)] } : {}) } } : {})
    };
    const wanted = req.query._fields?.split(',').map(key => key.split('.')[0]) || Object.keys(all);
    return Object.fromEntries(wanted.filter(key => key in all).map(key => [key, all[key]]));
  };
  // An Author may edit their own posts, and of the others' only see the live ones.
  const maySee = (req, post) => post.author === 'us' || (req.query.context !== 'edit' && post.status === 'publish');
  app.get('/wp-json/wp/v2/posts', (req, res) => {
    const { include, slug, status = 'publish' } = req.query;
    const ids = include?.split(',').map(Number);
    res.json([...wordpress.posts.values()].filter(post => status.split(',').includes(post.status) && (!ids || ids.includes(post.id)) && (!slug || slug.split(',').includes(post.slug)) && maySee(req, post)).map(post => answer(req, post)));
  });
  app.get('/wp-json/wp/v2/posts/:id', (req, res) => {
    const post = wordpress.posts.get(Number(req.params.id));
    if (!post) return refuse(res, 404, 'rest_post_invalid_id', 'Invalid post ID.');
    if (!maySee(req, post)) return refuse(res, 403, req.query.context === 'edit' ? 'rest_forbidden_context' : 'rest_forbidden', 'Sorry, you are not allowed to do that.');
    return res.json(answer(req, post));
  });
  app.post('/wp-json/wp/v2/posts', (req, res) => {
    const { title, slug, content, status } = req.body; // fields sent along are dropped without a word
    res.status(201).json(answer(req, add({ title, slug, content, status })));
  });
  app.put('/wp-json/wp/v2/posts/:id', (req, res) => {
    const post = wordpress.posts.get(Number(req.params.id));
    if (post.author !== 'us') return refuse(res, 403, 'rest_cannot_edit', 'Sorry, you are not allowed to edit this post.');
    const { acf, ...rest } = req.body;
    if (rest.status === 'publish' && post.date > new Date().toISOString()) rest.status = 'future';
    Object.assign(post, rest, { acf: { ...post.acf, ...(wordpress.dropsFields ? {} : acf) } });
    res.json(answer(req, post));
  });
  app.post('/wp-json/rankmath/v1/updateMeta', (req, res) => {
    if (!wordpress.seoPlugin) return refuse(res, 404, 'rest_no_route', 'No route was found matching the URL and request method.');
    if (wordpress.seoPlugin === 'refuses') return refuse(res, 403, 'rest_forbidden', 'Sorry, you are not allowed to edit SEO meta.');
    const { objectID, objectType, meta } = req.body;
    assert.equal(objectType, 'post');
    wordpress.posts.get(objectID).google = meta;
    return res.json({ slug: true, schemas: [] });
  });
  app.get('/wp-json/wp/v2/:type', (req, res) => {
    if (req.params.type !== 'pages') return refuse(res, 404, 'rest_no_route', 'No route was found matching the URL and request method.');
    return res.json(wordpress.pages.filter(page => page.link.endsWith(`/${req.query.slug}/`)).map(({ id, link, title }) => ({ id, link, title: { rendered: title } })));
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });

  wordpress.add = add;
  wordpress.siteUrl = `http://127.0.0.1:${server.address().port}`;
  wordpress.drafts = () => [...wordpress.posts.values()].filter(post => post.author === 'us' && post.status === 'draft');
  wordpress.writes = () => wordpress.calls.filter(call => !call.startsWith('GET'));
  wordpress.reset = () => {
    Object.assign(wordpress, { address: wordpress.siteUrl, pages: [], calls: [], failures: [], dropsFields: false, seoPlugin: true });
    wordpress.posts.clear();
    Object.assign(config.blogs.wordpress, { siteUrl: wordpress.siteUrl, appUser: 'blogs', appPassword: PASSWORD });
  };
  wordpress.close = () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); };
  return wordpress;
}

let t, google, gemini, wordpress, senior, admin;
before(async () => {
  t = await startTestApp();
  google = await startGoogleDocs();
  gemini = await startGemini();
  config.gemini.apiKey = 'test-gemini-key';
  wordpress = await startWordPress();
  senior = await t.createUser('Senior Post', 'senior');
  admin = await t.createUser('Admin Post', 'admin');
});
after(async () => { for (const standIn of [wordpress, gemini, google, t]) await standIn.close(); });
beforeEach(async () => {
  await t.query('DELETE FROM blogs'); // and with them, their pages in the knowledge base
  google.reset();
  wordpress.reset();
  config.blogs.folderId = ''; // without Google Docs, except in the tests about them
});

const read = async (id) => (await t.api(admin, 'GET', `/api/blogs/${id}`)).body.blog;
const save = async (id, changes, user = senior) => {
  const r = await t.api(user, 'PUT', `/api/blogs/${id}`, { version: (await read(id)).version, changes });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};
const act = async (id, action, user = admin, extra = {}) => t.api(user, 'POST', `/api/blogs/${id}/actions`, { action, version: (await read(id)).version, ...extra });
const onBoard = async (id) => (await t.api(admin, 'GET', '/api/blogs')).body.blogs.find(b => b.id === id);
const look = async (user = admin) => (await t.api(user, 'POST', '/api/blogs/wordpress/look', {})).body;
const lineOf = async (id) => {
  const blog = await read(id);
  return wordpressLine({ ...blog, doc_changed: !!blog.doc?.changed });
};

const FIELDS = {
  title: 'Is an Online MBA Valid & Worth It?', body: '<h2>What it costs</h2><p>It is <span data-locked="fact">₹1,10,000</span>.</p>',
  seo_title: 'Online MBA validity', meta_description: 'What the rules say.', summary: 'Yes, it is.', faq: [{ question: 'Is it valid?', answer: 'Yes.' }]
};
// Another address for each, without a number: WordPress puts one behind an address that's taken.
let no = 0;
const nextLetters = () => String.fromCharCode(97 + Math.floor(no / 26), 97 + no++ % 26);
async function approvedBlog(fields = {}) {
  const { id } = (await t.api(senior, 'POST', '/api/blogs', { topic: 'Is an online MBA valid?', keyword: 'online mba' })).body.blog;
  await save(id, { angle: 'Rules first' });
  await act(id, 'approve_topic', senior);
  await act(id, 'start_writing', senior);
  await save(id, { ...FIELDS, slug: `online-mba-valid-${nextLetters()}`, ...fields });
  await act(id, 'send_to_admin', senior);
  assert.equal((await act(id, 'approve')).body.blog.stage, 'wp_draft');
  return id;
}

// ---------------------------------------------------------------- a blog as a post
const para = (html) => `<!-- wp:paragraph -->\n<p>${html}</p>\n<!-- /wp:paragraph -->`;
const item = (html) => `<!-- wp:list-item -->\n<li>${html}</li>\n<!-- /wp:list-item -->`;

test('the text becomes the blocks of WordPress\'s own editor', () => {
  assert.equal(blocksOf('<h2>Fees</h2><p>It is <span data-locked="fact">₹500</span>, <strong>all in</strong>.<br />See <a href="https://x.test/?a=1&amp;b=2">this</a>.</p><p></p><p>&nbsp;</p><h3>More</h3>'), [
    '<!-- wp:heading -->\n<h2 class="wp-block-heading">Fees</h2>\n<!-- /wp:heading -->',
    para('It is ₹500, <strong>all in</strong>.<br>See <a href="https://x.test/?a=1&amp;b=2">this</a>.'),
    '<!-- wp:heading {"level":3} -->\n<h3 class="wp-block-heading">More</h3>\n<!-- /wp:heading -->'
  ].join('\n\n'), 'without empty lines, and nothing is protected there');
  assert.equal(blocksOf('Loose <em>text</em><p>And more</p>'), `${para('Loose <em>text</em>')}\n\n${para('And more')}`);
  assert.equal(blocksOf(''), '');
});

test('lists, one inside another and with numbers that go on', () => {
  const inner = `<!-- wp:list -->\n<ul class="wp-block-list">${item('Per year')}</ul>\n<!-- /wp:list -->`;
  assert.equal(blocksOf('<ul><li><p>Fees</p><ul><li><p>Per year</p></li></ul></li><li><p>Exams</p><p>Twice</p></li></ul>'),
    `<!-- wp:list -->\n<ul class="wp-block-list">${item(`Fees${inner}`)}\n\n${item('Exams<br>Twice')}</ul>\n<!-- /wp:list -->`);
  assert.equal(blocksOf('<ol start="3"><li><p>Pay</p></li></ol>'), `<!-- wp:list {"ordered":true,"start":3} -->\n<ol start="3" class="wp-block-list">${item('Pay')}</ol>\n<!-- /wp:list -->`);
  assert.match(blocksOf('<ol><li><p>Pay</p></li></ol>'), /^<!-- wp:list \{"ordered":true\} -->\n<ol class="wp-block-list">/);
});

test('tables, with their first row as the heading when it has only names', () => {
  const block = (html) => `<!-- wp:table {"hasFixedLayout":false} -->\n<figure class="wp-block-table"><table>${html}</table></figure>\n<!-- /wp:table -->`;
  assert.equal(blocksOf('<table><tbody><tr><th><p>University</p></th><th><p>Fee</p></th></tr><tr><td><p>NMIMS</p></td><td colspan="2"><p>₹500</p><p>a year</p></td></tr></tbody></table>'),
    block('<thead><tr><th>University</th><th>Fee</th></tr></thead><tbody><tr><td>NMIMS</td><td colspan="2">₹500<br>a year</td></tr></tbody>'));
  assert.equal(blocksOf('<table><tbody><tr><th><p>Fee</p></th><td><p>₹500</p></td></tr></tbody></table>'), block('<tbody><tr><th>Fee</th><td>₹500</td></tr></tbody>'));
});

test('what WordPress\'s lists and tables can\'t hold stays as it is', () => {
  for (const html of ['<table><tbody><tr><td><ul><li><p>One</p></li></ul></td></tr></tbody></table>', '<ul><li><p>A</p><ul><li><p>B</p></li></ul><p>After</p></li></ul>']) {
    assert.equal(blocksOf(html), `<!-- wp:html -->\n${html}\n<!-- /wp:html -->`);
  }
});

test('the questions are a FAQ block, and nothing in them can end it', () => {
  const { content } = postOf({ ...FIELDS, id: 7, slug: 's', faq: [{ question: 'A "B" --> <C> & \\?', answer: 'Yes.\n\nReally.' }] });
  const [, json, html] = /<!-- wp:rank-math\/faq-block (.*?) -->\n([\s\S]*)\n<!-- \/wp:rank-math\/faq-block -->$/.exec(content);
  assert.deepEqual(JSON.parse(json), { questions: [{ id: 'faq-question-7-1', title: 'A "B" --&gt; &lt;C&gt; &amp; \\?', content: 'Yes.<br><br>Really.', visible: true }] });
  assert.doesNotMatch(json, /--|[<>&]/);
  assert.equal(html, '<div class="wp-block-rank-math-faq-block"><div class="rank-math-faq-item"><h3 class="rank-math-question">A "B" --&gt; &lt;C&gt; &amp; \\?</h3><div class="rank-math-answer">Yes.<br><br>Really.</div></div></div>');
  assert.match(content, /<h2 class="wp-block-heading">Frequently asked questions<\/h2>/);
  assert.doesNotMatch(postOf({ ...FIELDS, id: 7, faq: [] }).content, /asked questions|faq/);
});

test('the website\'s own fields: the summary, what search engines show and the reading time', () => {
  const fieldsOf = (changes) => postOf({ ...FIELDS, id: 7, ...changes }).fields;
  assert.deepEqual(fieldsOf({}), { complete_page_summary: '<p>Yes, it is.</p>', seo_title: 'Online MBA validity', meta_description: 'What the rules say.', reading_time: '1 min read' });
  assert.equal(fieldsOf({ summary: '- One & two\n- Three' }).complete_page_summary, '<ul><li>One &amp; two</li><li>Three</li></ul>');
  assert.equal(fieldsOf({ summary: '' }).complete_page_summary, '');
  assert.equal(fieldsOf({ body: `<p>${'word '.repeat(1000)}</p>` }).reading_time, '5 min read');
});

test('a post is known again by its words, however WordPress wrote them down', () => {
  const post = postOf({ ...FIELDS, id: 7, slug: 's' });
  assert.ok(isSamePost({ title: 'Is an Online MBA Valid &amp; Worth It?', content: post.content.replace(/\n/g, '\r\n') }, post));
  assert.ok(isSamePost({ title: 'Is an Online MBA Valid & Worth It?', content: post.content }, post));
  assert.equal(postOf({ ...FIELDS, id: 7, title: 'Fees < ₹1 lakh' }).title, 'Fees &lt; ₹1 lakh');
  assert.ok(!isSamePost({ title: post.title, content: post.content.replace('1,10,000', '1,20,000') }, post));
  assert.ok(!isSamePost({ title: 'Another', content: post.content }, post));
});

// ---------------------------------------------------------------- sending it
test('an approved blog becomes one draft, and later runs change nothing', async () => {
  const id = await approvedBlog();
  assert.match((await lineOf(id)).text, /^It goes to WordPress within 15 minutes/);
  assert.equal(await sendBlogsToWordPress(), 'Blogs made a draft in WordPress: 1.');
  const [draft, ...more] = wordpress.drafts();
  assert.equal(more.length, 0);
  const blog = await read(id);
  assert.deepEqual([draft.title, draft.slug, draft.acf.seo_title, draft.acf.reading_time], ['Is an Online MBA Valid &amp; Worth It?', blog.slug, 'Online MBA validity', '1 min read']);
  assert.match(draft.content, /<p>It is ₹1,10,000\.<\/p>/);

  assert.deepEqual([blog.stage, blog.post.there, blog.post.complete, blog.post.problem], ['wp_draft', true, true, null]);
  assert.equal(blog.post.url, `${wordpress.siteUrl}/wp-admin/post.php?post=${draft.id}&action=edit`);
  const row = await onBoard(id);
  assert.deepEqual([stageLabel(row), wordpressLine(row).short, waitsForUser(row, admin), withWhom(row, admin)], ['WordPress draft', 'Waiting for images', false, 'Writer']);
  assert.deepEqual((await t.api(admin, 'GET', `/api/blogs/${id}/doc`)).body.post, blog.post);

  draft.content = 'The writer added an image';
  wordpress.calls = [];
  for (let run = 0; run < 2; run++) assert.equal(await sendBlogsToWordPress(), '');
  assert.deepEqual([wordpress.writes(), wordpress.posts.size, draft.content], [[], 1, 'The writer added an image']);
});

test('nothing happens until blogs have a website of their own', async () => {
  const id = await approvedBlog();
  config.blogs.wordpress.appPassword = '';
  assert.equal(await sendBlogsToWordPress(), '');
  const blog = await read(id);
  assert.deepEqual([wordpress.calls, blog.post, (await lineOf(id)).short], [[], null, 'Waits for WordPress']);
  assert.match(afterApproval(blog)[0][1], /isn't connected/);
  config.blogs.wordpress.appPassword = PASSWORD;
  assert.match(afterApproval(await read(id))[0][1], /within 15 minutes/);
});

test('only approved blogs go', async () => {
  const id = await approvedBlog();
  assert.equal((await act(id, 'take_back')).body.blog.stage, 'admin_review');
  assert.equal(await sendBlogsToWordPress(), '');
  assert.deepEqual(wordpress.calls, []);
});

test('WordPress made the draft but its answer got lost: the next run finds it and uses it', async () => {
  const id = await approvedBlog();
  wordpress.failures = [{ on: /^POST/, status: 500, body: { code: 'internal_server_error', message: 'Down' }, afterwards: true }];
  assert.equal(await sendBlogsToWordPress(), 'Blogs not sent to WordPress, with a problem: 1.');
  assert.deepEqual([wordpress.posts.size, (await read(id)).post.there, (await lineOf(id)).text], [1, false, 'It isn\'t in WordPress yet. Down. It\'s tried again by itself.']);
  assert.equal(await sendBlogsToWordPress(), 'Blogs made a draft in WordPress: 1.');
  assert.deepEqual([wordpress.posts.size, (await read(id)).post.complete, wordpress.drafts()[0].acf.seo_title], [1, true, 'Online MBA validity']);
});

test('the same when WordPress had put a number behind its address', async () => {
  const id = await approvedBlog();
  wordpress.add({ title: 'Someone\'s draft', slug: (await read(id)).slug, status: 'draft', author: 'them' });
  wordpress.failures = [{ on: /^POST/, status: 500, body: { code: 'internal_server_error', message: 'Down' }, afterwards: true }];
  for (let run = 0; run < 2; run++) await sendBlogsToWordPress();
  assert.deepEqual([wordpress.drafts().length, (await lineOf(id)).short], [1, 'Look at it in WordPress']);
});

test('the draft is there but its fields aren\'t: only those are sent again', async () => {
  const id = await approvedBlog();
  wordpress.dropsFields = true;
  assert.equal(await sendBlogsToWordPress(), 'Blogs not sent to WordPress, with a problem: 1.');
  let line = await lineOf(id);
  assert.deepEqual([line.short, line.look], ['Not complete in WordPress', true]);
  assert.match(line.text, /didn't keep the summary, the SEO title, the meta description and the reading time\./);
  assert.ok(waitsForUser(await onBoard(id), admin));

  wordpress.dropsFields = false;
  const [draft] = wordpress.drafts();
  draft.content = 'Someone already works on it';
  assert.equal(await sendBlogsToWordPress(), 'Blogs made a draft in WordPress: 1.');
  line = await lineOf(id);
  assert.deepEqual([line.short, wordpress.posts.size, draft.content], ['Waiting for images', 1, 'Someone already works on it']);
});

test('Google gets the title and description from the post\'s own fields', async () => {
  await approvedBlog();
  await sendBlogsToWordPress();
  assert.deepEqual(wordpress.drafts()[0].google, { rank_math_title: '%customfield(seo_title)%', rank_math_description: '%customfield(meta_description)%' });
});

test('a website without the SEO plugin gets its draft all the same', async () => {
  wordpress.seoPlugin = false;
  const id = await approvedBlog();
  assert.equal(await sendBlogsToWordPress(), 'Blogs made a draft in WordPress: 1.');
  assert.equal((await read(id)).post.complete, true);
});

test('our login may not set what Google shows: the Admin hears which right it needs, and the next run goes on', async () => {
  wordpress.seoPlugin = 'refuses';
  const id = await approvedBlog();
  assert.equal(await sendBlogsToWordPress(), 'Blogs not sent to WordPress, with a problem: 1.');
  const line = await lineOf(id);
  assert.deepEqual([line.short, line.look], ['Not complete in WordPress', true]);
  assert.match(line.text, /needs the right “On-Page General Settings”/);
  wordpress.seoPlugin = true;
  assert.equal(await sendBlogsToWordPress(), 'Blogs made a draft in WordPress: 1.');
  assert.deepEqual([wordpress.posts.size, (await lineOf(id)).short], [1, 'Waiting for images']);
});

test('an address that\'s taken: the Admin hears by what, and nothing is made', async () => {
  const id = await approvedBlog();
  const { slug } = await read(id);
  const other = wordpress.add({ title: 'An older post &#8211; 2025', slug, status: 'publish', author: 'them' });
  assert.equal(await sendBlogsToWordPress(), 'Blogs not sent to WordPress, with a problem: 1.');
  assert.deepEqual([wordpress.writes(), wordpress.posts.size], [[], 1]);
  const { text, look } = await lineOf(id);
  assert.ok(look);
  assert.match(text, new RegExp(`already has “An older post – 2025” at the address “${slug}”\\. Change`));
  other.slug = 'something-else';
  assert.equal(await sendBlogsToWordPress(), 'Blogs made a draft in WordPress: 1.');
  assert.equal(wordpress.drafts()[0].slug, slug);
});

test('an address taken by a draft that our login can\'t see: a number behind it is pointed out until it\'s changed', async () => {
  const id = await approvedBlog();
  const { slug } = await read(id);
  wordpress.add({ title: 'Someone\'s draft', slug, status: 'draft', author: 'them' });
  assert.equal(await sendBlogsToWordPress(), 'Blogs made a draft in WordPress: 1.');
  assert.match((await lineOf(id)).text, new RegExp(`so WordPress made it “${slug}-2”`));
  await sendBlogsToWordPress();
  assert.equal((await lineOf(id)).look, true);
  wordpress.drafts()[0].slug = 'a-better-one';
  await sendBlogsToWordPress();
  assert.deepEqual([(await lineOf(id)).short, wordpress.posts.size], ['Waiting for images', 2]);
});

test('WordPress refuses the login or can\'t be reached: it says so, and the blog goes at a later run', async () => {
  const id = await approvedBlog();
  config.blogs.wordpress.appPassword = 'wrong';
  await sendBlogsToWordPress();
  const { text } = await lineOf(id);
  assert.match(text, /Check BLOG_WORDPRESS_APP_USER and BLOG_WORDPRESS_APP_PASSWORD on the server/);
  assert.doesNotMatch(text, /Nothing was published/);
  assert.ok(waitsForUser(await onBoard(id), admin));

  Object.assign(config.blogs.wordpress, { siteUrl: 'http://127.0.0.1:9', appPassword: PASSWORD });
  await sendBlogsToWordPress();
  assert.equal((await lineOf(id)).text, 'It isn\'t in WordPress yet. WordPress can\'t be reached. It\'s tried again by itself.');
  config.blogs.wordpress.siteUrl = wordpress.siteUrl;
  await sendBlogsToWordPress();
  assert.equal((await lineOf(id)).short, 'Waiting for images');

  // Once there is one, the first thing a run asks is how that stands. The others hear about it, too, when that fails.
  const next = await approvedBlog();
  wordpress.failures = [{ on: /^GET posts$/, status: 500, body: { code: 'internal_server_error', message: 'Down' } }];
  assert.equal(await sendBlogsToWordPress(), 'Blogs not sent to WordPress: Down.');
  assert.deepEqual([(await lineOf(id)).look, (await lineOf(next)).text], [false, 'It isn\'t in WordPress yet. Down. It\'s tried again by itself.']);
});

// ---------------------------------------------------------------- the Google Doc
test('nothing is sent when someone changed the Google Doc after the approval', async () => {
  config.blogs.folderId = 'blogs-drive';
  const id = await approvedBlog();
  assert.equal(await sendBlogsToWordPress(), '', 'its Doc isn\'t in step with it yet');
  await t.query("INSERT INTO blog_docs (blog_id, problem) VALUES ($1, 'It is in the trash.')", [id]);
  assert.match(wordpressLine(await onBoard(id)).text, /once its Google Doc is saved\. It is in the trash\./);
  await syncBlogDocs();
  google.edit(google.docs()[0], '₹1,10,000', '₹1,20,000');
  assert.equal(await sendBlogsToWordPress(), '', 'changed since this run looked at it');
  assert.deepEqual(wordpress.writes(), []);

  await syncBlogDocs();
  assert.equal(await sendBlogsToWordPress(), '');
  assert.deepEqual(wordpress.writes(), []);
  assert.deepEqual([(await lineOf(id)).short, waitsForUser(await onBoard(id), admin), withWhom(await onBoard(id), senior)], ['Not sent to WordPress', true, 'Admin']);

  // The way out: take it back, pull that version in and approve again.
  await act(id, 'take_back');
  const { version, doc } = await read(id);
  assert.equal((await t.api(admin, 'POST', `/api/blogs/${id}/pull`, { version, key: doc.changed.key })).status, 200);
  await act(id, 'approve');
  await syncBlogDocs();
  assert.equal(await sendBlogsToWordPress(), 'Blogs made a draft in WordPress: 1.');
  assert.match(wordpress.drafts()[0].content, /₹1,20,000/);
});

test('a Doc that only got another time from Google doesn\'t hold the blog back', async () => {
  config.blogs.folderId = 'blogs-drive';
  await approvedBlog();
  await syncBlogDocs();
  google.touch(google.docs()[0]); // after the job looked at it
  assert.equal(await sendBlogsToWordPress(), 'Blogs made a draft in WordPress: 1.');
  assert.equal(wordpress.drafts().length, 1);
});

// ---------------------------------------------------------------- taking the approval back
test('while WordPress has the draft, the approval stands; once it\'s deleted there, the blog can be done again', async () => {
  const id = await approvedBlog();
  await sendBlogsToWordPress();
  const [first] = wordpress.drafts();
  const refused = await act(id, 'take_back');
  assert.deepEqual([refused.status, refused.body.code, (await read(id)).stage], [409, 'in_wordpress', 'wp_draft']);

  first.status = 'trash';
  assert.equal(await sendBlogsToWordPress(), '', 'no new one by itself: somebody wanted it gone');
  assert.deepEqual([(await lineOf(id)).short, waitsForUser(await onBoard(id), admin)], ['Deleted in WordPress', true]);
  first.status = 'draft'; // and back out of the trash
  await sendBlogsToWordPress();
  assert.equal((await lineOf(id)).short, 'Waiting for images');
  wordpress.posts.delete(first.id);
  await sendBlogsToWordPress();
  assert.equal((await read(id)).post.status, 'gone');

  assert.equal((await act(id, 'take_back')).body.blog.stage, 'admin_review');
  assert.equal((await read(id)).post, null);
  await save(id, { title: 'A better title' }, admin);
  await act(id, 'approve');
  assert.equal(await sendBlogsToWordPress(), 'Blogs made a draft in WordPress: 1.');
  assert.deepEqual(wordpress.drafts().map(post => post.title), ['A better title']);
});

test('a draft that got another author: the login can\'t see it, which isn\'t taken for deleted and doesn\'t stop the others', async () => {
  const id = await approvedBlog();
  await sendBlogsToWordPress();
  const [draft] = wordpress.drafts();
  draft.author = 'them';
  const next = await approvedBlog();
  assert.equal(await sendBlogsToWordPress(), 'Blogs made a draft in WordPress: 1.');
  assert.deepEqual([(await lineOf(id)).short, waitsForUser(await onBoard(id), admin), (await lineOf(next)).short], ['Has another author now', true, 'Waiting for images']);
  assert.equal((await onBoard(id)).post.details, null, 'nobody says what it has, because nobody can see that');
  assert.equal((await act(id, 'take_back')).status, 409);
  assert.match((await act(id, 'publish')).body.error, /^Somebody else is the author/);

  draft.status = 'publish'; // by them
  await look();
  const { stage, post } = await read(id);
  assert.deepEqual([stage, post.address], ['published', `${wordpress.siteUrl}/blog/${draft.slug}/`]);
});

test('it can\'t be taken back at the very moment it goes to WordPress', async () => {
  const id = await approvedBlog();
  await t.query('INSERT INTO blog_wordpress (blog_id, busy_until) VALUES ($1, $2)', [id, isoAfter(60000)]);
  const { status, body } = await act(id, 'take_back');
  assert.deepEqual([status, body.error], [409, 'This blog is going to WordPress at this moment. Try again in a few minutes.']);
  assert.equal(await sendBlogsToWordPress(), '', 'another run has it');
  await t.query('UPDATE blog_wordpress SET busy_until = $2 WHERE blog_id = $1', [id, isoAfter(-60000)]);
  assert.equal(await sendBlogsToWordPress(), 'Blogs made a draft in WordPress: 1.', 'a run that stopped halfway doesn\'t keep it');
});

test('a blog whose website is no longer the blogs\' own', async () => {
  const id = await approvedBlog();
  await sendBlogsToWordPress();
  assert.equal((await act(id, 'take_back')).status, 409);
  config.blogs.wordpress.siteUrl = 'http://127.0.0.1:9';
  assert.equal(await sendBlogsToWordPress(), '');
  assert.deepEqual([(await lineOf(id)).short, (await act(id, 'take_back')).body.blog.stage], ['On another website', 'admin_review']);
});

test('a question without its answer has to be finished before the blog goes on', async () => {
  const id = await approvedBlog();
  await act(id, 'take_back');
  await save(id, { faq: [{ question: 'Is it valid?', answer: '' }] }, admin);
  const { status, body } = await act(id, 'approve');
  assert.equal(status, 409);
  assert.match(body.error, /a question or an answer in the FAQ/);
});

// ---------------------------------------------------------------- what the draft still needs
// What the writer and the Admin do in WordPress.
const READY = { featured: 71, categories: ['Uncategorized', 'Online &amp; Distance'], tags: ['mba', 'ugc'] };
async function draftOf(changes = {}) {
  const id = await approvedBlog();
  const before = new Set(wordpress.posts.keys());
  await sendBlogsToWordPress();
  const draft = [...wordpress.posts.values()].find(post => !before.has(post.id));
  Object.assign(draft, changes);
  await look();
  wordpress.calls = [];
  return { id, draft };
}
const publish = (id) => act(id, 'publish');
const publishedEvents = async (id) => (await t.query("SELECT user_id, url FROM draft_events WHERE blog_id = $1 AND type = 'published'", [id])).rows;

test('a draft waits for its images, then for a category and tags, and is ready once it has them all', async () => {
  const { id, draft } = await draftOf();
  const stands = async (changes) => {
    Object.assign(draft, changes);
    assert.deepEqual(await look(), { changed: 1 });
    const row = await onBoard(id);
    const { short, ready } = wordpressLine(row);
    return [short, ready, withWhom(row, admin), withWhom(row, senior)];
  };
  assert.deepEqual(await stands({ content: '<!-- wp:image --><figure><img src="a.jpg" class="wp-image-70"/></figure><!-- /wp:image -->' }), ['Waiting for images', false, 'Writer', 'Writer']);
  assert.match((await lineOf(id)).text, /still needs a featured image, a category and tags\. It has images in its text, but none is set as the featured image\.$/);
  assert.deepEqual(await stands({ featured: 71 }), ['Waiting for a category and tags', false, 'You', 'Admin']);
  assert.deepEqual(await stands({ categories: READY.categories }), ['Waiting for tags', false, 'You', 'Admin']);
  assert.deepEqual(await stands({ tags: READY.tags }), ['Ready to publish', true, 'You', 'Admin']);

  const { post } = await onBoard(id);
  assert.deepEqual(post.details, { title: 'Is an Online MBA Valid & Worth It?', mainImage: true, images: 2, categories: ['Online & Distance'], tags: ['mba', 'ugc'] });
  assert.deepEqual([post.address, post.previewUrl], [`${wordpress.siteUrl}/blog/${draft.slug}/`, `${wordpress.siteUrl}/?p=${draft.id}&preview=true`]);
  assert.equal(imagesLine({ ...post.details, mainImage: false }), '2, none is featured');
  assert.deepEqual([namesLine([]), namesLine(['fees', 'online mba'])], ['None yet', 'fees, online mba']);
  await stands({ featured: 70 });
  assert.equal((await onBoard(id)).post.details.images, 1, 'the featured one is also in the text');
  assert.deepEqual(await look(), { changed: 0 });
  assert.deepEqual(wordpress.writes(), []);
});

test('only the Admin looks, and hears it when WordPress can\'t be asked', async () => {
  const { id } = await draftOf();
  assert.equal((await t.api(senior, 'POST', '/api/blogs/wordpress/look', {})).status, 403);
  assert.equal((await t.api(senior, 'GET', `/api/blogs/${id}/wordpress`)).status, 403);
  config.blogs.wordpress.siteUrl = 'http://127.0.0.1:9';
  await t.query('UPDATE blog_wordpress SET site = $1', [config.blogs.wordpress.siteUrl]);
  const { status, body } = await t.api(admin, 'POST', '/api/blogs/wordpress/look', {});
  assert.deepEqual([status, body.error], [502, 'WordPress can\'t be reached at the moment. Nothing was changed.']);
  config.blogs.wordpress.appPassword = '';
  assert.deepEqual(await look(), { changed: 0 });
});

// ---------------------------------------------------------------- on the Admin's phone
const onPhone = async (id) => (await t.api(admin, 'GET', '/api/review/blogs')).body.items.find(b => b.id === id);

test('the phone\'s list of drafts: what each has, what it needs, and where a tap goes', async () => {
  const { id, draft } = await draftOf();
  const card = async (changes) => {
    Object.assign(draft, changes);
    await look();
    const { to, badge, lines, text } = draftCard(await onPhone(id));
    assert.equal(to, `/blogs/${id}/publish`);
    return [`${badge.tone} ${badge.text}`, ...lines.map(line => `${line.done ? 'has' : 'needs'}: ${line.text}`), ...(text ? [text] : [])];
  };
  assert.deepEqual(await card({}), ['a Waiting for images', 'needs: No images yet', 'needs: Category and tags not set']);
  assert.deepEqual(await card({ content: '<img src="a.jpg" class="wp-image-70"/>', tags: ['mba'] }), ['a Waiting for images', 'needs: 1 image, none is featured', 'needs: 1 tag set, no category yet']);
  assert.deepEqual(await card({ featured: 71, categories: READY.categories, tags: [] }), ['a Waiting for tags', 'has: 2 images added', 'needs: Category set, no tags yet']);
  assert.deepEqual(await card(READY), ['g Ready to publish', 'has: 2 images added', 'has: Category and 2 tags set']);
  assert.deepEqual(await card({ categories: ['Fees', 'Online'] }), ['g Ready to publish', 'has: 2 images added', 'has: 2 categories and 2 tags set']);
  assert.match((await card({ status: 'private' })).join(' | '), /^r Private in WordPress \| It was made private on /);
  assert.match((await card({ status: 'future' })).join(' | '), /^n Scheduled in WordPress \| WordPress puts it live on /);

  // Before WordPress has it, and once its draft is deleted there, a tap opens the blog: that's where the approval is taken back.
  Object.assign(draft, { status: 'trash' });
  await look();
  const gone = draftCard(await onPhone(id));
  assert.deepEqual([gone.to, gone.badge, gone.lines], [`/blogs/${id}`, { text: 'Deleted in WordPress', tone: 'r' }, []]);
  const waiting = draftCard(await onPhone(await approvedBlog()));
  assert.deepEqual([waiting.badge, waiting.lines], [{ text: 'Goes to WordPress soon', tone: 'n' }, []]);
  assert.match(waiting.text, /^It goes to WordPress within 15 minutes/);
});

test('before publishing, the phone says what the draft has, one thing at a time', () => {
  const none = { mainImage: false, images: 0, categories: [], tags: [] };
  const says = (changes) => draftParts({ ...none, ...changes }).map(({ done, title, detail }) => `${done ? 'has' : 'needs'}: ${title}. ${detail}`);
  assert.deepEqual(says(), ['needs: No images yet. The writer adds them in WordPress', 'needs: No category yet. You set it in WordPress', 'needs: No tags yet. You set them in WordPress']);
  assert.match(says({ images: 2 })[0], /^needs: 2 images, none is featured\. One of them still has to be set/);
  assert.deepEqual(says({ mainImage: true, images: 1, categories: ['Online MBA'], tags: ['ugc', 'mba'] }), ['has: 1 image added. With a featured image', 'has: Category set. Online MBA', 'has: 2 tags set. ugc, mba']);
});

test('the phone shows the first pictures of a draft, the featured one once', async () => {
  const image = (no) => `<img alt="" src="${wordpress.siteUrl}/${no}.png?a=1&amp;b=2" class="wp-image-${no}"/>`;
  const { id, draft } = await draftOf({ ...READY, content: [70, 71, 72, 73].map(image).join('') });
  const asked = async () => (await t.api(admin, 'GET', `/api/blogs/${id}/wordpress`)).body;
  const { name, approvedAt, pictures } = await asked();
  assert.deepEqual([name, approvedAt], [FIELDS.title, (await read(id)).updated_at]);
  assert.deepEqual(pictures, ['71-300x169.png', '70.png?a=1&b=2', '72.png?a=1&b=2'].map(file => `${wordpress.siteUrl}/${file}`));
  Object.assign(draft, { featured: 0, content: 'Only text' });
  assert.deepEqual((await asked()).pictures, []);
  assert.ok(!('pictures' in (await onBoard(id)).post), 'the lists don\'t carry them');
  Object.assign(draft, READY);
  await publish(id);
  const { stage, approvedAt: before, pictures: after } = await asked();
  assert.deepEqual([stage, before, after], ['published', null, []]);
});

test('the phone puts what can be published first, counts it, and knows what comes next', () => {
  const post = (changes) => ({ there: true, complete: true, status: 'draft', site: 'example.test', details: { mainImage: true, images: 1, categories: ['A'], tags: ['b'], ...changes } });
  const blog = (id, changes) => ({ id, name: `Blog ${id}`, stage: 'wp_draft', wordpressReady: true, ...changes });
  const blogs = [blog(1, { post: post({ tags: [] }) }), blog(2), blog(3, { post: { ...post(), status: 'private' } }), blog(4, { post: post() }), blog(5, { post: post() })];
  assert.deepEqual(sortDrafts(blogs).map(b => b.id), [4, 5, 3, 1, 2]);
  assert.equal(blogsLine(blogs, 'wp_draft'), '5 WordPress drafts · 2 ready to publish');
  assert.equal(blogsLine(blogs.slice(0, 1), 'wp_draft'), '1 WordPress draft');
  assert.deepEqual([blogsLine(blogs, 'admin_review'), blogsLine([{ stage: 'admin_review' }], 'admin_review')], ['Nothing waiting on you', '1 to review']);

  assert.equal(nextBlog(blogs, 4).to, '/blogs/5/publish');
  assert.equal(nextBlog([...blogs, { id: 6, stage: 'admin_review' }], 4).to, '/blogs/6');
  assert.equal(nextBlog(blogs.slice(0, 4), 4), null);
});

// ---------------------------------------------------------------- publishing
test('the Admin publishes a draft that\'s ready: it goes live as it is in WordPress, once', async () => {
  const { id, draft } = await draftOf({ ...READY, content: 'What people made of it' });
  const asked = (await t.api(admin, 'GET', `/api/blogs/${id}/wordpress`)).body;
  assert.deepEqual([asked.stage, asked.version, asked.docChanged, asked.site], ['wp_draft', (await read(id)).version, false, { host: wordpress.siteUrl.slice(7), staging: true }]);
  assert.equal((await act(id, 'publish', senior)).status, 403);

  const { status, body } = await publish(id);
  assert.equal(status, 200, JSON.stringify(body));
  const address = `${wordpress.siteUrl}/blog/${draft.slug}/`;
  assert.deepEqual([body.blog.stage, body.blog.post.address, body.blog.post.publishedAt, body.blog.post.status], ['published', address, `${draft.date}Z`, 'publish']);
  assert.deepEqual([draft.status, draft.content, wordpress.writes()], ['publish', 'What people made of it', [`PUT posts/${draft.id}`]]);
  assert.deepEqual(await publishedEvents(id), [{ user_id: admin.id, url: address }]);
  const row = await onBoard(id);
  assert.deepEqual([stageLabel(row), wordpressLine(row), row.post.address, waitsForUser(row, admin)], ['Published', null, address, false]);

  assert.deepEqual([(await publish(id)).status, (await act(id, 'take_back')).status], [403, 403]);
  assert.equal(await sendBlogsToWordPress(), '');
  assert.equal(wordpress.writes().length, 1);
});

test('it\'s looked at again right before: what\'s missing by now, or gone, stops it', async () => {
  const { id, draft } = await draftOf(READY);
  const refusal = async (changes) => {
    Object.assign(draft, changes);
    const { status, body } = await publish(id);
    assert.deepEqual([status, wordpress.writes()], [409, []]);
    return body.error;
  };
  assert.equal(await refusal({ featured: 0, tags: [] }), 'The draft in WordPress still needs a featured image and tags.');
  assert.equal((await lineOf(id)).short, 'Waiting for images', 'and the board knows it, too');
  assert.match(await refusal({ ...READY, slug: `${draft.slug}-2` }), /was taken, so WordPress made it/);
  assert.equal(await refusal({ status: 'private' }), 'It\'s private in WordPress. Make it a draft again there first.');
  assert.equal(await refusal({ status: 'trash' }), 'Its draft was deleted in WordPress.');
  config.blogs.wordpress.appPassword = '';
  assert.match(await refusal({ status: 'draft' }), /isn't connected to WordPress/);
  assert.deepEqual(await publishedEvents(id), []);
});

test('not while a page is live at the same address', async () => {
  const { id, draft } = await draftOf(READY);
  wordpress.pages = [{ id: 9, title: 'Fees &amp; more', link: `${wordpress.siteUrl}/blog/${draft.slug}/` }];
  const { status, body } = await publish(id);
  assert.deepEqual([status, draft.status], [409, 'draft']);
  assert.match(body.error, /^“Fees & more” is already live at /);
  wordpress.pages[0].link = `${wordpress.siteUrl}/other/${draft.slug}/`;
  assert.equal((await publish(id)).status, 200);
});

test('a date in the future: WordPress schedules it, and it\'s published here once it\'s live there', async () => {
  const { id, draft } = await draftOf({ ...READY, date: '2099-01-01T06:30:00' });
  const { status, body } = await publish(id);
  assert.equal(status, 409);
  assert.match(body.error, /has a date in the future\. It's scheduled/);
  assert.deepEqual([(await read(id)).stage, (await lineOf(id)).short, withWhom(await onBoard(id), admin)], ['wp_draft', 'Scheduled in WordPress', '–']);

  draft.status = 'publish';
  assert.deepEqual(await look(), { changed: 1 });
  const { stage, updated_by_name: by, post } = await read(id);
  assert.deepEqual([stage, by, post.publishedAt, await publishedEvents(id)], ['published', 'Content Studio', '2099-01-01T06:30:00Z', []]);
  assert.deepEqual(await look(), { changed: 0 });
});

test('the job notices, too, that somebody put a blog live in WordPress', async () => {
  const { id, draft } = await draftOf();
  draft.status = 'publish';
  assert.equal(await sendBlogsToWordPress(), '');
  assert.deepEqual([(await read(id)).stage, (await onBoard(id)).post.address], ['published', `${wordpress.siteUrl}/blog/${draft.slug}/`]);
});

test('WordPress\'s answer gets lost: the blog is published if it went live, and can be tried again if it didn\'t', async () => {
  const down = { on: /^PUT/, status: 500, body: { code: 'internal_server_error', message: 'Down' } };
  const first = await draftOf(READY);
  wordpress.failures = [down];
  const { status, body } = await publish(first.id);
  assert.ok(status >= 500 && /^Down/.test(body.error), JSON.stringify(body));
  assert.deepEqual([(await read(first.id)).stage, first.draft.status], ['wp_draft', 'draft']);
  wordpress.failures = [{ ...down, afterwards: true }];
  assert.equal((await publish(first.id)).body.blog.stage, 'published');
  assert.equal((await publishedEvents(first.id)).length, 1);

  // Nobody can say how it stands then. The next look can.
  const second = await draftOf(READY);
  wordpress.failures = [{ ...down, afterwards: true }, { ...down, on: /^GET/ }];
  const unclear = await publish(second.id);
  assert.deepEqual([unclear.status, (await read(second.id)).stage, second.draft.status], [504, 'wp_draft', 'publish']);
  assert.match(unclear.body.error, /isn't clear yet whether the blog is live/);
  await look();
  assert.equal((await read(second.id)).stage, 'published');
});

test('two taps at the same time publish it once, and nothing else gets in between', async () => {
  const { id, draft } = await draftOf(READY);
  const answers = await Promise.all([publish(id), publish(id)]);
  assert.deepEqual(answers.map(r => r.status === 200).sort(), [false, true]);
  assert.deepEqual([(await publishedEvents(id)).length, draft.status], [1, 'publish']);

  const next = await draftOf(READY);
  await t.query('UPDATE blog_wordpress SET busy_until = $2 WHERE blog_id = $1', [next.id, isoAfter(60000)]);
  assert.match((await publish(next.id)).body.error, /is busy with this blog/);
  next.draft.status = 'publish';
  assert.deepEqual(await look(), { changed: 0 }, 'whoever is publishing it says so');
  await t.query('UPDATE blog_wordpress SET busy_until = NULL WHERE blog_id = $1', [next.id]);
  assert.deepEqual(await look(), { changed: 1 });
});

// ---------------------------------------------------------------- after publishing
const LIVE_SITE = 'https://degreebaba.com';
const readBlogs = async (options) => { await syncBlogPages(options); return indexDuePages(); };
const pageOf = async (id) => (await t.query('SELECT * FROM kb_pages WHERE blog_id = $1', [id])).rows[0];
const sectionsOf = async (id) => (await t.query('SELECT s.heading, s.text FROM kb_sections s JOIN kb_pages p ON p.id = s.page_id WHERE p.blog_id = $1 ORDER BY s.position', [id])).rows;
// The addresses that a blog about this is offered as links.
const linksFor = async (question) => (await closestLivePages({ questions: [question], text: question, without: [], limit: 5 })).map(page => page.url);

test('new blogs can link to a published one, as it reads in WordPress', async () => {
  wordpress.address = LIVE_SITE;
  const { id, draft } = await draftOf(READY);
  await t.query('UPDATE blogs SET keywords = $2 WHERE id = $1', [id, JSON.stringify([{ keyword: 'Online MBA', role: 'primary' }, { keyword: 'mba validity', role: 'secondary' }, { keyword: 'is it valid', role: 'question' }])]);
  assert.deepEqual([await readBlogs(), await pageOf(id)], [{ indexed: 0, unchanged: 0, failed: 0, stopped: null }, undefined], 'not before it\'s live');

  draft.title = 'Is an Online MBA Valid &amp; Useful?';
  draft.content = draft.content.replace('It is ₹1,10,000.', 'The writer corrected it to ₹1,20,000.');
  assert.equal((await publish(id)).status, 200);
  assert.equal((await readBlogs({ onlyNew: true })).indexed, 1);
  const page = await pageOf(id);
  const address = `${LIVE_SITE}/blog/${draft.slug}/`;
  assert.deepEqual([page.title, page.page_type, page.status, page.wp_status, page.wp_url, page.summary, page.primary_keyword], ['Is an Online MBA Valid & Useful?', 'blog', 'indexed', 'live', address, 'Yes, it is.', 'online mba']);
  assert.deepEqual((await t.query('SELECT keyword, role FROM kb_keywords WHERE page_id = $1 ORDER BY id', [page.id])).rows, [{ keyword: 'online mba', role: 'primary' }, { keyword: 'mba validity', role: 'secondary' }]);
  const text = (await sectionsOf(id)).map(s => `${s.heading}: ${s.text}`).join('\n');
  assert.match(text, /^What it costs[^]*: The writer corrected it to ₹1,20,000\.\n+## Is it valid\?\nYes\.$/);
  assert.doesNotMatch(text, /<|wp:|1,10,000/);
  assert.deepEqual(await linksFor('Is an online MBA valid?'), [address]);

  // Once it's there, a run asks for nothing.
  [wordpress.calls, gemini.requests] = [[], []];
  await readBlogs({ onlyNew: true });
  assert.deepEqual([wordpress.calls, gemini.requests], [[], []]);
});

test('a blog on a test site never gets links, but is one of our pages', async () => {
  for (const address of [wordpress.siteUrl, 'https://staging.degreebaba.com', 'https://example.test']) {
    wordpress.address = address;
    const { id } = await draftOf(READY);
    await publish(id);
    await readBlogs({ onlyNew: true });
    const { status, wp_status: live, wp_url: url } = await pageOf(id);
    assert.deepEqual([status, live, url, await linksFor('Is an online MBA valid?')], ['indexed', 'not_live', null, []], address);
  }
  const compared = await sectionsToCompare({ texts: ['What it costs'], phrases: [] });
  assert.equal(compared.length > 0 && compared.every(s => s.type === 'blog'), true, 'a new blog is compared with it');
});

test('a published blog gives no facts and no material: it can\'t confirm what it says itself', async () => {
  wordpress.address = LIVE_SITE;
  const { id } = await draftOf(READY);
  await publish(id);
  await readBlogs();
  assert.equal((await pageOf(id)).status, 'indexed');
  assert.equal(await factsAreDue('v1'), false, 'Claude isn\'t asked to read it');
  assert.deepEqual((await searchKnowledgeBase('Is an online MBA valid?')).sections, []);
});

test('once a day: edited in WordPress it\'s read again, taken offline there it gets no links, and back again it does', async () => {
  wordpress.address = LIVE_SITE;
  const { id, draft } = await draftOf(READY);
  const other = await draftOf(READY);
  await publish(id);
  await publish(other.id);
  await readBlogs();
  assert.equal((await linksFor('Is an online MBA valid?')).length, 2);

  gemini.requests = [];
  Object.assign(draft, { content: '<p>Rewritten in WordPress.</p>', modified: '2026-02-01T06:30:00' });
  assert.deepEqual(await readBlogs({ onlyNew: true }), { indexed: 0, unchanged: 0, failed: 0, stopped: null }, 'the runs in between only look for new ones');
  assert.deepEqual(await readBlogs(), { indexed: 1, unchanged: 0, failed: 0, stopped: null });
  assert.deepEqual([(await sectionsOf(id)).map(s => s.text), gemini.requests.length], [['Rewritten in WordPress.'], 1]);

  draft.status = 'draft';
  await readBlogs();
  assert.deepEqual([(await pageOf(id)).status, await linksFor('Is an online MBA valid?')], ['removed', [`${LIVE_SITE}/blog/${other.draft.slug}/`]]);
  draft.status = 'publish';
  assert.deepEqual(await readBlogs(), { indexed: 0, unchanged: 1, failed: 0, stopped: null }, 'and costs nothing, as it reads the same');
  assert.equal((await linksFor('Is an online MBA valid?')).length, 2);
});

test('a published blog whose author is someone else now, or that can\'t be read for a moment', async () => {
  wordpress.address = LIVE_SITE;
  const { id, draft } = await draftOf(READY);
  await publish(id);
  draft.author = 'them';
  wordpress.failures = [{ on: /^GET posts\/\d+$/, status: 500, body: { code: 'internal_server_error', message: 'Down' } }];
  assert.equal((await readBlogs()).failed, 1);
  assert.deepEqual([(await pageOf(id)).status, (await pageOf(id)).error], ['failed', 'Down.']);
  await t.query('UPDATE kb_pages SET next_attempt_at = iso_now()');
  assert.equal((await indexDuePages()).indexed, 1);
  assert.match((await sectionsOf(id)).map(s => s.text).join(' '), /₹1,10,000/);

  wordpress.failures = [{ on: /^GET/, status: 503, body: { code: 'maintenance', message: 'Back soon' } }];
  await assert.rejects(syncBlogPages(), /WordPress didn't say which blogs are live\. Back soon\. It's asked again at the next sync\./);
  assert.equal((await pageOf(id)).status, 'indexed', 'and that\'s no proof that it\'s gone');
});

test('the board counts what went live this month, and says where the month ends up', async () => {
  const count = async () => (await t.api(admin, 'GET', '/api/blogs')).body.publishedThisMonth;
  const thisMonth = await draftOf({ ...READY, date: new Date().toISOString().slice(0, 19) });
  const earlier = await draftOf({ ...READY, date: '2026-01-01T06:30:00' });
  assert.equal(await count(), 0);
  await publish(earlier.id);
  assert.equal(await count(), 0);
  await publish(thisMonth.id);
  assert.equal(await count(), 1);

  assert.equal(paceLine(0), 'none yet this month');
  assert.equal(paceLine(38, Date.parse('2026-12-10T06:00:00Z')), 'on pace for 118 by month end');
  assert.equal(paceLine(2, Date.parse('2027-01-31T17:00:00Z')), 'on pace for 2 by month end');
  assert.equal(paceLine(1, Date.parse('2027-01-31T19:00:00Z')), 'on pace for 28 by month end', 'in India it\'s February by then');
});
