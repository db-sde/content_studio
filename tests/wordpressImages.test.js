// Publishing Hero / Certificate images to WordPress, as the micro app did: each image is fetched back
// from Cloudinary and uploaded to the media library (POST wp/v2/media, raw body), then the hero image
// becomes the post's Featured Image and a certificate image its ACF Image field's attachment ID.
// Against a stand-in WordPress (the site's real ACF field definitions, a media library) and a
// stand-in Cloudinary on this machine - nothing leaves it.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import { config } from '../server/config.js';
import { publishDraftToWordPress, __clearWordPressCachesForTests, __setChallengeRetryDelayForTests } from '../server/integrations/wordpressClient.js';
import { wordpressTargetOf } from '../server/integrations/wordpressAcf.js';
import { wordpressTagOf } from '../src/utils/wordpressTag.js';
import { startTestApp } from './helpers/testApp.js';

const SCHEMAS = Object.fromEntries(['specialization', 'course', 'university'].map(t => [t, JSON.parse(fs.readFileSync(new URL(`./fixtures/wp-${t}-acf-schema.json`, import.meta.url)))]));
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 9)]);

let wpServer, cdnServer, cdn, t, admin;
let wp;
const requests = [];

function resetWordPress() {
  wp = { posts: new Map(), media: new Map(), nextId: 900, nextMediaId: 5000, failMedia: null };
}

before(async () => {
  resetWordPress();
  __setChallengeRetryDelayForTests(10);

  // Stand-in Cloudinary delivery: /demo/<name> serves an image (or 404).
  const cdnApp = express();
  const files = { 'hero.png': ['image/png', PNG], 'certificate.jpg': ['image/jpeg', JPEG], 'hero-v2.png': ['image/png', PNG] };
  cdn = { hits: [] };
  cdnApp.get('/demo/:name', (req, res) => {
    cdn.hits.push(req.params.name);
    const f = files[req.params.name];
    return f ? res.type(f[0]).send(f[1]) : res.status(404).send('Not found');
  });
  cdnServer = await new Promise(resolve => { const s = cdnApp.listen(0, '127.0.0.1', () => resolve(s)); });
  cdn.origin = `http://127.0.0.1:${cdnServer.address().port}`;
  config.cloudinary.imageOrigins = ['https://res.cloudinary.com', cdn.origin];

  const app = express();
  app.use('/wp-json/wp/v2/media', express.raw({ type: () => true, limit: '20mb' }));
  app.use(express.json());
  app.use((req, res) => {
    requests.push({ method: req.method, path: req.path, headers: req.headers, body: req.body });
    const media = /^\/wp-json\/wp\/v2\/media(?:\/(\d+))?$/.exec(req.path);
    if (media) {
      const [, id] = media;
      if (req.method === 'POST' && !id) {
        if (wp.failMedia) return res.status(wp.failMedia[0]).json(wp.failMedia[1]);
        const filename = /filename="([^"]+)"/.exec(req.headers['content-disposition'] || '')?.[1];
        const item = { id: wp.nextMediaId++, filename, type: req.headers['content-type'], bytes: req.body.length, alt_text: '' };
        wp.media.set(item.id, item);
        return res.status(201).json({ id: item.id, source_url: `https://site.test/uploads/${filename}` });
      }
      const item = wp.media.get(Number(id));
      if (!item) return res.status(404).json({ code: 'rest_post_invalid_id', message: 'Invalid post ID.' });
      if (req.method === 'GET') return res.json({ id: item.id });
      if (req.method === 'POST') { Object.assign(item, { alt_text: JSON.parse(req.body.toString()).alt_text }); return res.json({ id: item.id }); }
    }
    const m = /^\/wp-json\/wp\/v2\/([a-z-]+)(?:\/(\d+))?$/.exec(req.path);
    const schema = m && SCHEMAS[m[1]];
    if (!schema) return res.status(404).json({ code: 'rest_no_route', message: 'No route' });
    const [, type, id] = m;
    // All three post types support the Featured Image ("thumbnail"), as on the real site.
    if (req.method === 'OPTIONS') return res.json({ schema: { properties: { acf: schema, featured_media: { type: 'integer' } } } });
    if (req.method === 'GET' && id) {
      const post = wp.posts.get(Number(id));
      return post ? res.json({ id: post.id, status: post.status }) : res.status(404).json({ code: 'rest_post_invalid_id', message: 'Invalid post ID.' });
    }
    if (req.method === 'GET') return res.json([]);
    if (req.method === 'POST' && !id) {
      const post = { id: wp.nextId++, status: req.body.status, acf: {}, featured_media: req.body.featured_media ?? 0, type };
      wp.posts.set(post.id, post);
      return res.status(201).json({ id: post.id, status: post.status, link: `https://site.test/?p=${post.id}` });
    }
    if (req.method === 'PUT' && id) {
      const post = wp.posts.get(Number(id));
      for (const [k, v] of Object.entries(req.body.acf || {})) {
        const prop = schema.properties[k];
        if (!prop) return res.status(400).json({ code: 'rest_invalid_param', message: 'Invalid parameter(s): acf', data: { params: { acf: `acf[${k}] is not a valid property of Object.` } } });
        // An ACF Image field takes an attachment ID only - a URL is refused, and with it the whole acf object.
        if ([].concat(prop.type).includes('integer') && !Number.isInteger(v) && v !== null) {
          return res.status(400).json({ code: 'rest_invalid_param', message: 'Invalid parameter(s): acf', data: { params: { acf: `acf[${k}] requires a valid attachment ID.` } } });
        }
      }
      if ('featured_media' in req.body && !wp.media.has(req.body.featured_media)) return res.status(400).json({ code: 'rest_invalid_featured_media', message: 'Invalid featured media ID.' });
      Object.assign(post, { status: req.body.status, acf: req.body.acf, ...('featured_media' in req.body ? { featured_media: req.body.featured_media } : {}) });
      return res.json({ id: post.id, status: post.status, link: `https://site.test/${type}/${post.id}` });
    }
    res.status(405).json({ code: 'rest_no_route', message: 'Method not allowed.' });
  });
  wpServer = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t = await startTestApp();
  admin = await t.createUser('Pub Admin', 'admin');
  Object.assign(config.wordpress, { siteUrl: `http://127.0.0.1:${wpServer.address().port}`, appUser: 'editor', appPassword: 'abcd efgh ijkl mnop qrst uvwx' });
});

beforeEach(() => {
  resetWordPress();
  requests.length = 0;
  cdn.hits.length = 0;
  __clearWordPressCachesForTests();
});

after(async () => {
  for (const s of [wpServer, cdnServer]) { s.closeAllConnections(); await new Promise(resolve => s.close(resolve)); }
  await t.close();
  assert.deepEqual(globalThis.__blockedRequests, [], 'a test tried to reach an outside service');
});

const NAMES = {
  university: { university_name: 'Amity University Online' },
  course: { program_name: 'Online MBA', university_name: 'Amity University Online' },
  specialization: { spec_name: 'Online MBA in Human Resource Management', university_name: 'Amity University Online' }
};
const mediaUploads = () => requests.filter(r => r.method === 'POST' && r.path === '/wp-json/wp/v2/media');

test('the hero image becomes the Featured Image on all three page types: uploaded raw, named after the page, alt text set', async () => {
  for (const pageType of ['university', 'course', 'specialization']) {
    resetWordPress();
    requests.length = 0;
    const title = { university: 'Amity University Online', course: 'Amity University Online MBA', specialization: 'Online MBA in Human Resource Management' }[pageType];
    const result = await publishDraftToWordPress({ pageType, title, acfFields: { ...NAMES[pageType], hero_image: `${cdn.origin}/demo/hero.png` } });

    assert.equal(result.status, 'publish', pageType);
    const [upload] = mediaUploads();
    assert.equal(upload.headers['content-type'], 'image/png');
    assert.equal(upload.headers['content-disposition'], `attachment; filename="${title.toLowerCase().replace(/ /g, '-')}-hero.png"`);
    assert.match(upload.headers.authorization, /^Basic /);
    assert.match(upload.headers['user-agent'], /DegreeBaba-Content-Studio/);
    assert.equal(upload.body.length, PNG.length, 'the bytes as they are, not a form');
    const mediaId = [...wp.media.keys()][0];
    assert.equal(wp.media.get(mediaId).alt_text, title);

    const create = requests.find(r => r.method === 'POST' && r.path === `/wp-json/wp/v2/${pageType}`);
    const fill = requests.find(r => r.method === 'PUT');
    assert.equal(create.body.featured_media, mediaId, 'on create');
    assert.equal(fill.body.featured_media, mediaId, 'and on the update that makes it live');
    assert.equal(wp.posts.get(result.id).featured_media, mediaId);
    assert.ok(!('hero_image' in fill.body.acf), 'never inside acf - no page type has such a field');
    assert.deepEqual(result.images, [{ field: 'hero_image', url: `${cdn.origin}/demo/hero.png`, status: 'uploaded', attachmentId: mediaId, target: 'featured_media' }]);
    assert.deepEqual(result.imageWarnings, []);
  }
});

test('the certificate image goes to its ACF Image field as an attachment ID - certificate_image (course), certificate_image_specialization (specialization), never on a university', async () => {
  const certificate = `${cdn.origin}/demo/certificate.jpg`;
  const course = await publishDraftToWordPress({ pageType: 'course', title: 'Amity University Online MBA', acfFields: { ...NAMES.course, certificate_image: certificate } });
  const courseId = [...wp.media.keys()][0];
  assert.equal(wp.posts.get(course.id).acf.certificate_image, courseId);
  assert.equal(wp.media.get(courseId).filename, 'amity-university-online-mba-certificate.jpg');
  assert.equal(wp.media.get(courseId).type, 'image/jpeg');
  assert.equal(requests.find(r => r.method === 'PUT').body.featured_media, undefined, 'no hero image: Featured Image left alone');

  resetWordPress();
  const spec = await publishDraftToWordPress({ pageType: 'specialization', title: 'Online MBA in HR', acfFields: { ...NAMES.specialization, certificate_image: certificate } });
  const specId = [...wp.media.keys()][0];
  assert.equal(wp.posts.get(spec.id).acf.certificate_image_specialization, specId);
  assert.ok(!('certificate_image' in wp.posts.get(spec.id).acf));

  resetWordPress();
  requests.length = 0;
  const university = await publishDraftToWordPress({ pageType: 'university', title: 'Amity University Online', acfFields: { ...NAMES.university, certificate_image: certificate } });
  assert.equal(university.status, 'publish');
  assert.equal(mediaUploads().length, 0, 'nothing uploaded for it');
  assert.deepEqual(university.images, []);
  assert.ok(!Object.keys(wp.posts.get(university.id).acf).some(k => /certificate_image/.test(k)));

  // Where each one lands, for the editor's tags.
  assert.deepEqual(wordpressTagOf(wordpressTargetOf('course', { key: 'hero_image', type: 'IMAGE' })).text, '→ WordPress: Featured image');
  assert.deepEqual(wordpressTagOf(wordpressTargetOf('course', { key: 'certificate_image', type: 'IMAGE' })).text, '→ WordPress: certificate_image (image)');
  assert.deepEqual(wordpressTagOf(wordpressTargetOf('specialization', { key: 'certificate_image', type: 'IMAGE' })).text, '→ WordPress: certificate_image_specialization (image)');
});

test('an image that can\'t be attached doesn\'t stop the publish: the page goes live without it, nothing blank is sent, and it\'s reported', async () => {
  wp.failMedia = [500, { code: 'rest_upload_unknown_error', message: 'Sorry, you are not allowed to upload this file type.' }];
  const result = await publishDraftToWordPress({
    pageType: 'course',
    title: 'Amity University Online MBA',
    acfFields: { ...NAMES.course, hero_image: `${cdn.origin}/demo/hero.png`, certificate_image: `${cdn.origin}/demo/missing.jpg` }
  });
  assert.equal(result.status, 'publish');
  const fill = requests.find(r => r.method === 'PUT');
  assert.ok(!('featured_media' in fill.body), 'no Featured Image sent - not even null');
  assert.ok(!('certificate_image' in fill.body.acf), 'the field is left out, so WordPress keeps what it had');
  assert.deepEqual(result.imageWarnings, [
    'Couldn\'t attach the hero image: Sorry, you are not allowed to upload this file type.',
    'Couldn\'t attach the certificate image: couldn\'t download it from Cloudinary (HTTP 404)'
  ]);
  assert.deepEqual(result.images.map(i => [i.field, i.status]), [['hero_image', 'failed'], ['certificate_image', 'failed']]);
});

test('only Cloudinary images are fetched - an address typed into the field isn\'t', async () => {
  const result = await publishDraftToWordPress({ pageType: 'course', title: 'T', acfFields: { ...NAMES.course, hero_image: 'http://169.254.169.254/latest/meta-data' } });
  assert.equal(result.status, 'publish');
  assert.match(result.imageWarnings[0], /^Couldn't attach the hero image: it isn't a Cloudinary image \(http:\/\/169\.254\.169\.254\)/);
  assert.deepEqual(globalThis.__blockedRequests, [], 'never requested');
});

test('re-publishing: an unchanged image reuses its media item; a changed one, or one deleted from the media library, is uploaded again', async () => {
  const hero = `${cdn.origin}/demo/hero.png`;
  const id = 'draft_700001';
  await t.query("INSERT INTO drafts (id, page_type, form_data_json, status, created_by_user_id) VALUES ($1, 'course', $2, 'approved', $3)",
    [id, JSON.stringify({ ...NAMES.course, hero_image: hero, certificate_image: `${cdn.origin}/demo/certificate.jpg` }), admin.id]);
  const publish = () => t.api(admin, 'POST', `/api/drafts/${id}/publish-to-wordpress`);

  const first = await publish();
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.images.map(i => [i.field, i.status]), [['hero_image', 'uploaded'], ['certificate_image', 'uploaded']]);
  assert.deepEqual(first.body.imageWarnings, []);
  assert.equal(mediaUploads().length, 2);
  const [heroId, certId] = first.body.images.map(i => i.attachmentId);

  // Same images: no download, no upload - the same media items, still set on the page.
  requests.length = 0;
  cdn.hits.length = 0;
  const second = await publish();
  assert.deepEqual(second.body.images.map(i => [i.status, i.attachmentId]), [['reused', heroId], ['reused', certId]]);
  assert.equal(mediaUploads().length, 0);
  assert.deepEqual(cdn.hits, []);
  const post = wp.posts.get(first.body.draft.wordpress_post_id);
  assert.equal(post.featured_media, heroId);
  assert.equal(post.acf.certificate_image, certId);

  // A new hero image (reopened, replaced, approved again): that one is uploaded; the certificate still reused.
  await t.query('UPDATE drafts SET form_data_json = $2 WHERE id = $1', [id, JSON.stringify({ ...NAMES.course, hero_image: `${cdn.origin}/demo/hero-v2.png`, certificate_image: `${cdn.origin}/demo/certificate.jpg` })]);
  requests.length = 0;
  const third = await publish();
  assert.deepEqual(third.body.images.map(i => i.status), ['uploaded', 'reused']);
  assert.notEqual(third.body.images[0].attachmentId, heroId);
  assert.equal(mediaUploads().length, 1);

  // The certificate's media item deleted in WordPress: uploaded again, and that new one remembered.
  wp.media.delete(certId);
  requests.length = 0;
  const fourth = await publish();
  assert.deepEqual(fourth.body.images.map(i => i.status), ['reused', 'uploaded']);
  const newCertId = fourth.body.images[1].attachmentId;
  assert.equal(wp.posts.get(first.body.draft.wordpress_post_id).acf.certificate_image, newCertId);
  requests.length = 0;
  assert.deepEqual((await publish()).body.images.map(i => i.status), ['reused', 'reused']);
  assert.equal(mediaUploads().length, 0);

  // Another WordPress site (staging -> live): its own media items, uploaded there.
  const remembered = (await t.query('SELECT wp_site FROM draft_images WHERE draft_id = $1', [id])).rows.map(r => r.wp_site);
  assert.ok(remembered.every(s => s === config.wordpress.siteUrl));
});

test('a draft with no images publishes exactly as before: nothing uploaded, no Featured Image sent', async () => {
  const result = await publishDraftToWordPress({ pageType: 'specialization', title: 'T', acfFields: { ...NAMES.specialization, hero_image: '', certificate_image: '' } });
  assert.equal(result.status, 'publish');
  assert.equal(mediaUploads().length, 0);
  assert.ok(!('featured_media' in requests.find(r => r.method === 'PUT').body));
  assert.deepEqual(result.images, []);
});
