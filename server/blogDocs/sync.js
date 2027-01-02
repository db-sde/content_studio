// Keeps a Google Doc of every blog that has a text, in a folder of its own in the "Automated blogs" shared drive. Runs
// as a part of the job at Google (server/kb/job.js), every 15 minutes by day.
//
// Drive is the master copy. When someone changes a Doc there, it isn't written over: its text is kept next to the
// blog until a person pulls it into Content Studio (routes/blogs.js), and until then nothing more is written to it.
//
// A blog never gets a second Doc: the ids are stored as soon as they're known, and everything here can stop halfway
// and be done again.
import { config } from '../config.js';
import {
  findFile, findLabelled, findUnread, listDocs, makeDoc, makeFolder, newFileId, openFolder, readDoc, renameFile, replaceDoc
} from '../integrations/googleDocs.js';
import { GoogleError } from '../integrations/googleDrive.js';
import { explainError } from '../kb/errors.js';
import { claimBlogDoc, listBlogDocs, saveBlogDoc, saveDocProblem } from '../repositories/blogDocsRepo.js';
import { runWithConcurrencyLimit } from '../utils/concurrency.js';
import { isoAfter } from '../utils/time.js';
import { contentHashOf, docHtmlOf, docNameOf, readDocContent, sentHashOf } from './content.js';

const AT_ONCE = 3;
// A run that was stopped halfway has a blog for no longer than this.
const CLAIM_MS = 30 * 60 * 1000;
const NOTHING_CHANGED_IN_DRIVE = { drive_copy: null, drive_hash: null, drive_changed_at: null, drive_changed_by: '' };

const labelOf = (blogId) => ({ contentStudioBlog: String(blogId) });

// What a Doc says now, and a hash to know that text by.
export async function readText(docId) {
  const content = readDocContent(await readDoc(docId));
  return { content, hash: contentHashOf(content) };
}

// Every Doc in the shared drive as Google lists it, by id: one question tells which ones changed.
async function openDrive() {
  let folder;
  let docs;
  try {
    folder = await openFolder(config.blogs.folderId);
    docs = await listDocs(folder.driveId);
  } catch (e) {
    if (e.kind !== 'missing') throw e;
    throw new GoogleError('Content Studio can\'t open the "Automated blogs" shared drive. Its Google login has to be a member of it, as Content manager.', 'missing');
  }
  if (!folder.mayWrite) throw new GoogleError('Content Studio may only look at the "Automated blogs" shared drive. Its Google login has to be a Content manager there.', 'refused');
  return new Map(docs.map(file => [file.id, file]));
}

// The folder, and the Doc in case one was made without its id being stored. Returns the row with what's new.
async function prepareFolder(row) {
  const folderId = row.folder_id || await newFileId();
  if (!row.folder_id) await saveBlogDoc(row.blog_id, { folder_id: folderId });
  await makeFolder({ id: folderId, name: docNameOf(row.blog), parent: config.blogs.folderId });
  const made = await findLabelled(folderId, labelOf(row.blog_id));
  if (made) await saveBlogDoc(row.blog_id, { doc_id: made.id });
  return { ...row, folder_id: folderId, doc_id: made?.id || null };
}

// The Doc was deleted for good, so the blog gets a new one. Returns the row without it.
async function forgetDoc(row) {
  const folder = await findFile(row.folder_id);
  if (folder?.trashed) throw new GoogleError('The blog\'s folder is in the trash in Google Drive. Restore it there.', 'missing');
  const forgotten = { doc_id: null, folder_id: folder ? row.folder_id : null, sent_hash: null, doc_hash: null, doc_modified_at: null };
  await saveBlogDoc(row.blog_id, forgotten);
  return { ...row, ...forgotten };
}

// The last look before a Doc gets a new text: whether it's still the one we know (`file`). Fails when the new text would
// take something away that Content Studio can't read.
async function isStillTheSame(file) {
  const { suggestions, moreTabs } = await findUnread(file.id);
  if (suggestions) throw new GoogleError('The Google Doc has suggestions that nobody has accepted or rejected yet. Do that in the Doc first.', 'refused');
  if (moreTabs) throw new GoogleError('The Google Doc has more than one tab, and Content Studio only reads the first. Move everything there and delete the other tabs.', 'refused');
  return (await findFile(file.id))?.modifiedTime === file.modifiedTime;
}

// Brings one blog and its Doc together. Returns what to store ({ patch }), and `did`: 'saved' (the Doc was written)
// or 'changed' (someone changed it there).
async function bringTogether(row, docs) {
  const { blog } = row;
  if (!row.doc_id) row = await prepareFolder(row);

  let file = null;
  let patch = {};
  let mustWrite = false;
  if (row.doc_id) {
    file = docs.get(row.doc_id) || await findFile(row.doc_id);
    if (!file) return row.drive_hash ? { patch } : bringTogether(await forgetDoc(row), docs);
    if (file.trashed) throw new GoogleError('The Google Doc is in the trash in Google Drive. Restore it there.', 'missing');

    if (file.modifiedTime !== row.doc_modified_at) {
      patch = { doc_modified_at: file.modifiedTime };
      const { content, hash } = await readText(row.doc_id);
      if (hash === row.drive_hash) return { patch };
      if (hash === row.doc_hash) Object.assign(patch, NOTHING_CHANGED_IN_DRIVE); // only a comment, say, or it was put back
      else if (file.lastModifyingUser?.me && !row.drive_hash) mustWrite = true; // our own writing, stopped halfway
      else {
        return {
          did: 'changed',
          patch: { ...patch, drive_copy: content, drive_hash: hash, drive_changed_at: file.modifiedTime, drive_changed_by: file.lastModifyingUser?.displayName || '' }
        };
      }
    } else if (row.drive_hash) return { patch };
  }

  const sentHash = sentHashOf(blog);
  const inStep = { synced_version: blog.version, synced_at: isoAfter(0) };
  if (file && !mustWrite && row.sent_hash === sentHash) return { patch: row.synced_version === blog.version ? patch : { ...patch, ...inStep } };

  const name = docNameOf(blog);
  const html = docHtmlOf(blog);
  let written;
  if (file) {
    // Someone is writing in it at this very moment: the next run looks at that first.
    if (!await isStillTheSame(file)) return { patch: {} };
    written = await replaceDoc(row.doc_id, { name, html });
    if (file.name !== name) await renameFile(row.folder_id, name);
  } else {
    written = await makeDoc({ name, html, parent: row.folder_id, label: labelOf(row.blog_id) });
    await saveBlogDoc(row.blog_id, { doc_id: written.id });
  }
  const { hash } = await readText(written.id);
  // Google gives a Doc another time by itself, right after a text went in. So what counts is who changed it last: when that's
  // someone else, what we read back isn't our text, and the next run looks at it.
  const now = await findFile(written.id);
  const isOurs = !!now?.lastModifyingUser?.me;
  return {
    did: 'saved',
    patch: { ...inStep, ...NOTHING_CHANGED_IN_DRIVE, sent_hash: sentHash, doc_hash: isOurs ? hash : null, doc_modified_at: (isOurs ? now : written).modifiedTime }
  };
}

async function syncBlog(id, docs) {
  const row = await claimBlogDoc(id, isoAfter(CLAIM_MS));
  if (!row) return null; // another run is busy with it
  try {
    const { did, patch } = await bringTogether(row, docs);
    await saveBlogDoc(id, { ...patch, problem: null, busy_until: null });
    return did;
  } catch (e) {
    await saveBlogDoc(id, { problem: explainError(e, `blog ${id}'s Google Doc`), busy_until: null });
    return 'failed';
  }
}

// Returns what to write in the job's log, or '' when there was nothing to do.
export async function syncBlogDocs() {
  if (!config.blogs.folderId) return '';
  const blogs = await listBlogDocs();
  if (!blogs.length) return '';
  const isBehind = (blog) => !blog.waiting && blog.synced_version !== blog.version;

  let docs;
  try {
    docs = await openDrive();
  } catch (e) {
    const problem = explainError(e, 'opening the blogs\' shared drive');
    await saveDocProblem(blogs.filter(isBehind).map(blog => blog.id), problem);
    return `Blogs not saved to Google Drive: ${problem}`;
  }

  const due = blogs.filter(blog => blog.problem || isBehind(blog) || docs.get(blog.doc_id)?.modifiedTime !== blog.doc_modified_at);
  const did = await runWithConcurrencyLimit(due, blog => syncBlog(blog.id, docs), AT_ONCE);
  const count = (what) => did.filter(d => d === what).length;
  return [
    [count('saved'), 'saved to Google Drive'], [count('changed'), 'changed there by someone'], [count('failed'), 'not saved, with a problem']
  ].filter(([n]) => n).map(([n, what]) => `Blogs ${what}: ${n}.`).join(' ');
}
