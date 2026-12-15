// Hero / Certificate image uploads on drafts (server/routes/draftImages.js): the file goes to
// Cloudinary (a stand-in here - nothing leaves this machine) and the field stores its address. Only
// real images of the allowed types, up to the size limit, and only by someone who may change that
// field right now.
import './helpers/env.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './helpers/testApp.js';
import { __setCloudinaryUploaderForTests } from '../server/integrations/cloudinaryClient.js';
import { sniffImage, checkImageUpload } from '../server/utils/imageFiles.js';
import { canEditField, getLockReason } from '../src/utils/permissions.js';

// The first bytes of each kind of image are all the checks look at.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(16, 3)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(16, 4)]);
const SVG = Buffer.from('<?xml version="1.0"?>\n<!-- logo -->\n<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1"></svg>');

let t, admin, senior, harshita, mistu;
const cloudinaryCalls = [];
let cloudinaryFails = false;

function standInCloudinary() {
  __setCloudinaryUploaderForTests(async (buffer, options) => {
    cloudinaryCalls.push({ bytes: buffer.length, options });
    if (cloudinaryFails) throw new Error('Upload preset not found');
    return { secure_url: `https://res.cloudinary.com/demo/image/upload/v1/${options.folder}/${options.public_id}.png`, public_id: `${options.folder}/${options.public_id}`, width: 1600, height: 900, bytes: buffer.length, format: 'png' };
  });
}

before(async () => {
  t = await startTestApp();
  admin = await t.createUser('Img Admin', 'admin');
  senior = await t.createUser('Img Senior', 'senior');
  harshita = await t.createUser('Img Harshita', 'intern');
  mistu = await t.createUser('Img Mistu', 'intern');
});
beforeEach(async () => {
  cloudinaryCalls.length = 0;
  cloudinaryFails = false;
  standInCloudinary();
  t.config.limits.imageUploadMaxBytes = 10 * 1024 * 1024;
  await t.query('DELETE FROM drafts');
});
after(async () => {
  __setCloudinaryUploaderForTests(null);
  assert.deepEqual(globalThis.__blockedRequests, [], 'a test tried to reach an outside service');
  await t.close();
});

let seq = 0;
async function draft(pageType = 'course', { status = 'senior_review', owner = harshita, formData = {} } = {}) {
  const id = `draft_${800000 + ++seq}`;
  await t.query('INSERT INTO drafts (id, page_type, form_data_json, status, created_by_user_id, assigned_to_user_id) VALUES ($1, $2, $3, $4, $5, $5)',
    [id, pageType, JSON.stringify({ program_name: 'Online MBA', spec_name: 'Online MBA in HR', university_name: 'Amity University Online', ...formData }), status, owner.id]);
  return id;
}
const formDataOf = async (id) => JSON.parse((await t.query('SELECT form_data_json FROM drafts WHERE id = $1', [id])).rows[0].form_data_json);

async function upload(user, id, fieldKey, filename, bytes) {
  const form = new FormData();
  form.append('file', new Blob([bytes]), filename);
  const res = await fetch(`${t.baseUrl}/api/drafts/${id}/images/${fieldKey}`, { method: 'POST', headers: { cookie: user.cookie }, body: form });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test('an upload goes to Cloudinary, and the field stores its address; the editor gets the file\'s details', async () => {
  const id = await draft('course');
  const r = await upload(senior, id, 'hero_image', 'campus photo.png', PNG);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.url, /^https:\/\/res\.cloudinary\.com\/demo\/image\/upload\/v1\/degreebaba\/draft_\d+-hero-image-[0-9a-f]{8}\.png$/);
  assert.equal(cloudinaryCalls.length, 1);
  assert.equal(cloudinaryCalls[0].options.overwrite, false, 'two files with the same name never replace each other');
  assert.equal((await formDataOf(id)).hero_image, r.body.url);
  assert.equal(r.body.draft.form_data.hero_image, r.body.url);

  const info = (await t.api(senior, 'GET', `/api/drafts/${id}/images`)).body;
  assert.equal(info.configured, true);
  assert.equal(info.maxBytes, 10 * 1024 * 1024);
  assert.deepEqual(info.images, [{ url: r.body.url, fieldKey: 'hero_image', filename: 'campus photo.png', bytes: PNG.length, width: 1600, height: 900, mime: 'image/png' }]);

  // Every allowed type is taken; the certificate image too.
  for (const [name, bytes] of [['c.jpg', JPEG], ['c.jpeg', JPEG], ['c.gif', GIF], ['c.webp', WEBP], ['c.svg', SVG]]) {
    assert.equal((await upload(senior, id, 'certificate_image', name, bytes)).status, 201, name);
  }
});

test('wrong types, files that only pretend to be images, empty and oversized files are refused - nothing reaches Cloudinary', async () => {
  const id = await draft('specialization');
  const cases = [
    ['brochure.pdf', Buffer.from('%PDF-1.7 ...'), 415, /isn't an allowed image/],
    ['notes.txt', Buffer.from('hello'), 415, /isn't an allowed image/],
    ['photo.jpg', Buffer.from('this is plain text'), 415, /isn't an image file/],
    ['photo.png', JPEG, 415, /really a JPEG file. Rename it to \.jpg/],
    ['empty.png', Buffer.alloc(0), 400, /is empty/]
  ];
  for (const [name, bytes, status, message] of cases) {
    const r = await upload(senior, id, 'hero_image', name, bytes);
    assert.equal(r.status, status, name);
    assert.match(r.body.error, message, name);
  }
  t.config.limits.imageUploadMaxBytes = 1000;
  const big = await upload(senior, id, 'hero_image', 'big.png', Buffer.concat([PNG, Buffer.alloc(2000)]));
  assert.equal(big.status, 413);
  assert.match(big.body.error, /larger than 1000 bytes/);
  assert.equal(cloudinaryCalls.length, 0);
  assert.equal((await formDataOf(id)).hero_image, undefined);
});

test('who may upload is the field\'s own rule: the draft\'s intern while it\'s with them, Seniors and Admins - never on an approved draft', async () => {
  const withIntern = await draft('course', { status: 'intern_editing', owner: harshita });
  assert.equal((await upload(harshita, withIntern, 'hero_image', 'a.png', PNG)).status, 201);
  const other = await upload(mistu, withIntern, 'hero_image', 'a.png', PNG);
  assert.equal(other.status, 403);

  const withSenior = await draft('course', { status: 'senior_review', owner: harshita });
  assert.equal((await upload(harshita, withSenior, 'hero_image', 'a.png', PNG)).status, 403);
  assert.equal((await upload(senior, withSenior, 'hero_image', 'a.png', PNG)).status, 201);

  const approved = await draft('course', { status: 'approved', formData: { hero_image: 'https://res.cloudinary.com/demo/old.png' } });
  const locked = await upload(admin, approved, 'hero_image', 'a.png', PNG);
  assert.equal(locked.status, 403);
  assert.match(locked.body.error, /approved.*Reopen it first/);
  // Nor through a save: the image is what gets published.
  const put = await t.api(admin, 'PUT', `/api/drafts/${approved}`, { formData: { hero_image: '' } });
  assert.deepEqual(put.body.skippedKeys, ['hero_image']);
  assert.equal((await formDataOf(approved)).hero_image, 'https://res.cloudinary.com/demo/old.png');

  // Only real image fields of that page type.
  assert.equal((await upload(senior, withSenior, 'program_name', 'a.png', PNG)).status, 400);
  const university = await draft('university');
  const noCertificate = await upload(senior, university, 'certificate_image', 'a.png', PNG);
  assert.equal(noCertificate.status, 400);
  assert.match(noCertificate.body.error, /university pages have no image field "certificate_image"/);
  assert.equal((await upload(senior, university, 'hero_image', 'a.png', PNG)).status, 201);
  // Not signed in: nothing.
  const res = await fetch(`${t.baseUrl}/api/drafts/${university}/images/hero_image`, { method: 'POST' });
  assert.equal(res.status, 401);
});

test('Cloudinary not set up: uploads are refused with what to set, and the editor is told; Cloudinary failing is an error, never a local address', async () => {
  const id = await draft('course');
  __setCloudinaryUploaderForTests(null);
  const off = await upload(senior, id, 'hero_image', 'a.png', PNG);
  assert.equal(off.status, 503);
  assert.match(off.body.error, /CLOUDINARY_URL/);
  const info = (await t.api(senior, 'GET', `/api/drafts/${id}/images`)).body;
  assert.equal(info.configured, false);
  assert.match(info.notConfiguredMessage, /Cloudinary isn't set up/);

  standInCloudinary();
  cloudinaryFails = true;
  const failed = await upload(senior, id, 'hero_image', 'a.png', PNG);
  assert.equal(failed.status, 502);
  assert.match(failed.body.error, /Cloudinary didn't take the image \(Upload preset not found\)/);
  assert.equal((await formDataOf(id)).hero_image, undefined, 'the field keeps what it had');
});

test('the bytes decide what a file is', () => {
  assert.deepEqual([PNG, JPEG, GIF, WEBP, SVG].map(b => sniffImage(b)?.type), ['png', 'jpeg', 'gif', 'webp', 'svg']);
  assert.equal(sniffImage(Buffer.from('<html><svg></svg></html>')), null);
  assert.equal(checkImageUpload({ filename: 'A.JPEG', buffer: JPEG, maxBytes: 1e6 }).ok, true, 'extensions in capitals are fine');
});

test('image fields: read-only on an approved draft for everyone, otherwise the usual rules', () => {
  const image = { key: 'hero_image', type: 'IMAGE' };
  assert.equal(canEditField(image, { role: 'admin', draftStatus: 'approved' }), false);
  assert.equal(getLockReason(image, { role: 'admin', draftStatus: 'approved' }), 'Approved - reopen to change');
  assert.equal(canEditField(image, { role: 'admin', draftStatus: 'admin_review' }), true);
  assert.equal(canEditField(image, { role: 'intern', draftStatus: 'intern_editing', isDraftOwner: true }), true);
  assert.equal(canEditField(image, { role: 'intern', draftStatus: 'senior_review', isDraftOwner: true }), false);
  // Other fields on an approved draft are unchanged.
  assert.equal(canEditField({ key: 'program_name', type: 'TEXT_INPUT' }, { role: 'admin', draftStatus: 'approved' }), true);
});
