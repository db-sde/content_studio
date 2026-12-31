// Automated blogs (server/routes/blogs.js, src/config/blogs.js): who may do what with a blog at which stage, two
// people working on the same one, what gets stored, and that pages and their notifications carry on as before.
import './helpers/env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers/testApp.js';
import { BLOG_ACTIONS, BLOG_STAGES, BLOG_STEPS, mayDo, mayEditBlog, slugOf } from '../src/config/blogs.js';

let t, intern, senior, admin;
before(async () => {
  t = await startTestApp();
  intern = await t.createUser('Intern Blog', 'intern');
  senior = await t.createUser('Senior Blog', 'senior');
  admin = await t.createUser('Admin Blog', 'admin');
});
after(async () => { await t.close(); });

const add = async (user = senior, body = {}) => (await t.api(user, 'POST', '/api/blogs', { topic: 'Is an online MBA valid for government jobs?', ...body })).body.blog;
const read = async (id, user = admin) => (await t.api(user, 'GET', `/api/blogs/${id}`)).body.blog;
const save = async (id, changes, user = senior, version) => t.api(user, 'PUT', `/api/blogs/${id}`, { version: version ?? (await read(id)).version, changes });
const act = async (id, action, user = senior, extra = {}) => t.api(user, 'POST', `/api/blogs/${id}/actions`, { action, version: (await read(id)).version, ...extra });

let slugNo = 0;
const written = () => ({
  title: 'Is an Online MBA Valid for Government Jobs?', body: '<h2>Yes</h2><p>It is.</p>', seo_title: 'Online MBA for Government Jobs', meta_description: 'What the rules say.', slug: `online-mba-${++slugNo}`
});
// A blog put at `stage` by the same steps a person takes.
async function blogAt(stage) {
  const { id } = await add();
  if (stage === 'topic_suggested') return id;
  if (stage === 'rejected') { await act(id, 'reject_topic', senior, { message: 'We have this one' }); return id; }
  await save(id, { angle: 'Rules first, then examples', keywords: [{ keyword: 'online mba', role: 'primary' }] });
  await act(id, 'approve_topic');
  if (stage === 'topic_approved') return id;
  await act(id, 'start_writing');
  await save(id, written());
  if (['admin_review', 'wp_draft'].includes(stage)) await act(id, 'send_to_admin', senior, { message: 'Ready' });
  if (stage === 'wp_draft') await act(id, 'approve', admin);
  assert.equal((await read(id)).stage, stage);
  return id;
}

test('a blog goes from topic to Admin review and back', async () => {
  const blog = await add(senior, { keyword: ' online  mba ', reason: 'Counsellors keep getting asked' });
  assert.equal(blog.stage, 'topic_suggested');
  assert.deepEqual(blog.keywords, [{ role: 'primary', keyword: 'online mba' }]);
  assert.equal(blog.created_by_name, 'Senior Blog');

  let r = await act(blog.id, 'approve_topic');
  assert.equal(r.status, 409, 'not without the angle');
  assert.match(r.body.error, /the angle/);
  await save(blog.id, { angle: 'Rules first' });
  r = await act(blog.id, 'approve_topic');
  assert.equal(r.body.blog.stage, 'topic_approved');
  assert.equal(r.body.blog.senior_name, 'Senior Blog');

  await act(blog.id, 'start_writing');
  r = await act(blog.id, 'send_to_admin');
  assert.equal(r.status, 409, 'not while parts are missing');
  assert.match(r.body.error, /the title, the text, the SEO title, the meta description and the web address/);
  await save(blog.id, written());
  r = await act(blog.id, 'send_to_admin', senior, { message: 'Please check the fees' });
  assert.equal(r.body.blog.stage, 'admin_review');

  assert.equal((await act(blog.id, 'send_back', admin)).status, 400, 'the Admin has to say why');
  r = await act(blog.id, 'send_back', admin, { message: 'Add the UGC rule' });
  assert.equal(r.body.blog.stage, 'senior_review');
  assert.deepEqual(r.body.blog.notes.map(n => [n.by_name, n.message]), [['Admin Blog', 'Add the UGC rule'], ['Senior Blog', 'Please check the fees']]);
  assert.equal(r.body.blog.senior_name, 'Senior Blog', 'it still belongs to the Senior who approved the topic');
});

test('a topic the Admin approved is for any Senior until someone writes it', async () => {
  const id = await blogAt('topic_suggested');
  await save(id, { angle: 'Rules first', keywords: [{ keyword: 'online mba', role: 'primary' }] });
  assert.equal((await act(id, 'approve_topic', admin)).body.blog.senior_name, null);
  assert.equal((await act(id, 'start_writing', senior)).body.blog.senior_name, 'Senior Blog');
});

test('only the right person can move a blog, and only from the right stage', async () => {
  const people = { intern, senior, admin };
  for (const stage of ['topic_suggested', 'topic_approved', 'senior_review', 'admin_review', 'wp_draft', 'rejected']) {
    const id = await blogAt(stage);
    for (const [action, spec] of Object.entries(BLOG_ACTIONS)) {
      for (const [role, user] of Object.entries(people)) {
        if (mayDo(action, role, stage)) continue;
        const r = await act(id, action, user, { message: 'x' });
        assert.equal(r.status, 403, `${role} ${action} at ${stage}`);
        assert.equal((await read(id)).stage, stage);
      }
      assert.ok([spec.from, spec.to].flat().every(s => BLOG_STAGES[s]), action);
    }
  }
  assert.equal((await act(await blogAt('topic_suggested'), 'unpublish', admin)).status, 400);
  assert.equal((await act(await blogAt('topic_suggested'), 'constructor', admin)).status, 400);
});

test('an Intern sees the board, but can\'t open, add or change a blog', async () => {
  const id = await blogAt('senior_review');
  const board = await t.api(intern, 'GET', '/api/blogs');
  assert.equal(board.status, 200);
  assert.ok(board.body.blogs.some(b => b.id === id));
  assert.ok(!('body' in board.body.blogs[0]), 'the board never carries the text');
  assert.equal((await t.api(intern, 'GET', `/api/blogs/${id}`)).status, 403);
  assert.equal((await t.api(intern, 'POST', '/api/blogs', { topic: 'x' })).status, 403);
  assert.equal((await save(id, { title: 'x' }, intern)).status, 403);
  assert.equal((await t.api(null, 'GET', '/api/blogs')).status, 401);
});

test('who may change a blog follows its stage', async () => {
  const people = { senior, admin };
  for (const stage of ['topic_suggested', 'topic_approved', 'senior_review', 'admin_review', 'wp_draft', 'rejected']) {
    const id = await blogAt(stage);
    for (const [role, user] of Object.entries(people)) {
      const r = await save(id, { summary: `By ${role} at ${stage}` }, user);
      assert.equal(r.status, mayEditBlog(role, stage) ? 200 : 403, `${role} at ${stage}`);
    }
  }
  assert.ok(!mayEditBlog('senior', 'admin_review'), 'the Senior only reads a blog the Admin has');
});

test('the second person to save the same blog is told, and nothing is lost', async () => {
  const id = await blogAt('senior_review');
  const { version } = await read(id);
  const first = await save(id, { title: 'The Admin was first' }, admin, version);
  assert.equal(first.status, 200);
  assert.equal(first.body.version, version + 1);

  const second = await save(id, { title: 'The Senior was second' }, senior, version);
  assert.equal(second.status, 409);
  assert.equal(second.body.code, 'changed_elsewhere');
  assert.match(second.body.error, /Admin Blog changed this blog/);
  assert.equal((await read(id)).title, 'The Admin was first');

  const move = await t.api(senior, 'POST', `/api/blogs/${id}/actions`, { action: 'send_to_admin', version });
  assert.equal(move.status, 409, 'a move is based on what the person saw, too');
  assert.equal((await save(id, { title: 'x' }, senior, 'nonsense')).status, 409);
});

test('two saves at the same moment: one wins, the other is told', async () => {
  const id = await blogAt('senior_review');
  const { version } = await read(id);
  const results = await Promise.all([save(id, { title: 'A' }, admin, version), save(id, { title: 'B' }, senior, version)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
});

test('a save that is sent again, because its answer got lost, counts as saved', async () => {
  const id = await blogAt('senior_review');
  const { version } = await read(id);
  await save(id, { title: 'Once' }, senior, version);
  const again = await save(id, { title: 'Once' }, senior, version);
  assert.equal(again.status, 200);
  assert.equal(again.body.version, version + 1);
  assert.equal((await save(id, { title: 'Something else' }, senior, version)).status, 409, 'the same person in two tabs');
});

test('saving a blog that didn\'t change writes nothing', async () => {
  const id = await blogAt('senior_review');
  await save(id, { faq: [{ question: 'Is it valid?', answer: 'Yes.' }] });
  const blog = await read(id);
  t.resetStats();
  const r = await save(id, { title: blog.title, body: blog.body, faq: blog.faq, keywords: blog.keywords, slug: blog.slug });
  assert.equal(r.body.version, blog.version);
  assert.ok(!t.stats.log.some(q => /UPDATE blogs/.test(q)));
});

test('the text is cleaned: only what the editor can make is kept, protected parts included', async () => {
  const id = await blogAt('senior_review');
  await save(id, {
    body: '<h1>Big</h1><h2 style="color:red" onclick="x()">Fees</h2><script>alert(1)</script><p>It costs <span data-locked="fact" class="x">INR 1,53,000</span> and <span data-locked="other">this</span>, see <a href="javascript:alert(1)" target="_blank">a</a> <a href="https://degreebaba.com/" onmouseover="x()">b</a>.</p><table><tbody><tr><th colspan="2">Year</th></tr></tbody></table><img src=x onerror=alert(1)>'
  });
  const { body } = await read(id);
  assert.match(body, /<h2>Fees<\/h2>/);
  assert.match(body, /<span data-locked="fact">INR 1,53,000<\/span>/);
  assert.match(body, /<a href="https:\/\/degreebaba\.com\/">b<\/a>/);
  assert.match(body, /<th colspan="2">Year<\/th>/);
  assert.doesNotMatch(body, /script|alert|onclick|onmouseover|style=|<img|<h1|javascript|other|class=/);
});

test('what people type is tidied and checked', async () => {
  const id = await blogAt('senior_review');
  await save(id, {
    keywords: [{ keyword: 'mba fees', role: 'tertiary' }, { keyword: 'Online MBA', role: 'primary' }, { keyword: 'online mba', role: 'secondary' }, { keyword: ' ', role: 'secondary' }],
    faq: [{ question: ' Is it\nvalid? ', answer: ' Yes. ' }, { question: '', answer: '' }],
    slug: 'Is an Online MBA Valid? (2026)'
  });
  const blog = await read(id);
  assert.deepEqual(blog.keywords.map(k => [k.keyword, k.role]), [['Online MBA', 'primary'], ['mba fees', 'tertiary']], 'the primary first, none twice');
  assert.deepEqual(blog.faq.map(q => [q.question, q.answer]), [['Is it valid?', 'Yes.']]);
  assert.equal(blog.slug, 'is-an-online-mba-valid-2026');

  for (const changes of [{ topic: ' ' }, { title: 5 }, { keywords: 'mba' }, { keywords: [{ keyword: 'a', role: 'main' }] }, { faq: {} }, { title: 'x'.repeat(201) },
    { keywords: [{ keyword: 'a', role: 'primary' }, { keyword: 'b', role: 'primary' }] }]) {
    assert.equal((await save(id, changes)).status, 400, JSON.stringify(changes).slice(0, 60));
  }
  assert.equal((await save(id, { stage: 'published', version: 1, id: 1 })).body.version, blog.version, 'nothing but the blog\'s own fields can be set');
  assert.equal((await t.api(senior, 'POST', '/api/blogs', { topic: '  ' })).status, 400);
  assert.equal((await t.api(senior, 'GET', '/api/blogs/99999')).status, 404);
  assert.equal((await t.api(senior, 'GET', '/api/blogs/1%20or%201')).status, 404);
});

test('two blogs can\'t have the same web address', async () => {
  const [a, b] = [await blogAt('senior_review'), await blogAt('senior_review')];
  await save(a, { slug: 'online-mba-fees' });
  const r = await save(b, { slug: 'online-mba-fees' });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'slug_taken');
});

test('a rejected topic is kept with its reason', async () => {
  const id = await blogAt('topic_suggested');
  assert.equal((await act(id, 'reject_topic')).status, 400, 'not without a reason');
  const r = await act(id, 'reject_topic', senior, { message: 'We already have a page on this' });
  assert.equal(r.body.blog.stage, 'rejected');
  assert.equal(r.body.blog.rejection_reason, 'We already have a page on this');
  assert.ok((await t.api(senior, 'GET', '/api/blogs')).body.blogs.some(b => b.id === id));
});

test('hand-offs reach the bell and Activity, next to the pages\' own', async () => {
  const id = await blogAt('admin_review');
  const pageId = (await t.api(senior, 'POST', '/api/drafts', { pageType: 'course' })).body.draft.id;
  await t.query("INSERT INTO notifications (draft_id, type, created_by_user_id, recipient_role) VALUES ($1, 'sent_to_admin', $2, 'admin')", [pageId, senior.id]);

  const bell = (await t.api(admin, 'GET', '/api/notifications')).body.notifications;
  const row = bell.find(n => n.blog_id === id);
  assert.equal(row.draft_label, 'Is an Online MBA Valid for Government Jobs?');
  assert.equal(row.type, 'sent_to_admin');
  assert.equal(row.draft_id, null);
  assert.equal(bell.find(n => n.draft_id === pageId).draft_page_type, 'course', 'pages are still there');

  const mine = async () => (await t.api(senior, 'GET', '/api/notifications/activity')).body.activity.find(n => n.blog_id === id && n.type === 'sent_to_admin');
  assert.equal((await mine()).resolved, false);
  await act(id, 'send_back', admin, { message: 'Add a table' });
  assert.equal((await mine()).resolved, true);
  assert.ok((await t.api(senior, 'GET', '/api/notifications')).body.notifications.some(n => n.blog_id === id && n.type === 'reverted_to_senior' && n.message === 'Add a table'));

  const team = await t.api(admin, 'GET', '/api/review/activity');
  assert.equal(team.status, 200, 'the phone\'s Activity screen still works');
  await assert.rejects(t.query("INSERT INTO notifications (type, created_by_user_id, recipient_role) VALUES ('sent_to_admin', $1, 'admin')", [senior.id]), 'a notification is about something');
});

test('the board shows what each blog cost, and this month\'s total', async () => {
  const before = (await t.api(senior, 'GET', '/api/blogs')).body;
  const id = await blogAt('senior_review');
  const log = (createdAt) => t.query(`INSERT INTO generation_logs (draft_id, page_type, field_key, attempt_number, model, prompt, facts_json, style_version, output, input_tokens, output_tokens, created_at)
    VALUES ($1, 'automated_blog', 'section', 1, 'claude-sonnet-5', '', '{}', 'v1', '', 1000000, 0, ${createdAt})`, [`blog_${id}`]);
  await log('iso_now()');
  await log("'2025-01-05T00:00:00Z'");
  const after = (await t.api(senior, 'GET', '/api/blogs')).body;
  const cost = after.blogs.find(b => b.id === id).costInr;
  assert.ok(cost > 0);
  assert.ok(Math.abs(after.costThisMonthInr - before.costThisMonthInr - cost / 2) < 0.01, 'last year\'s half is not this month\'s');
  assert.equal((await read(id)).costInr, cost);
});

test('an open board costs the database almost nothing while nothing changes', async () => {
  await t.api(senior, 'GET', '/api/blogs');
  t.resetStats();
  await t.api(senior, 'GET', '/api/blogs');
  assert.ok(t.stats.bytes < 1024, `${t.stats.bytes} bytes`);
  assert.ok(!t.stats.log.some(q => /FROM blogs b/.test(q)), 'the list itself is not read again');
  const id = await blogAt('topic_suggested');
  assert.ok((await t.api(senior, 'GET', '/api/blogs')).body.blogs.some(b => b.id === id), 'a new blog shows at once');
});

test('stages and web addresses', () => {
  for (const { step } of Object.values(BLOG_STAGES)) assert.ok(BLOG_STEPS[step]);
  assert.equal(slugOf('Online MBA vs. Distance MBA?'), 'online-mba-vs-distance-mba');
  assert.equal(slugOf('BA & MA: what’s new'), 'ba-and-ma-whats-new');
  assert.equal(slugOf('---'), '');
  assert.ok(!slugOf('a'.repeat(99) + ' b').endsWith('-'));
});
