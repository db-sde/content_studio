// Pages made in Content Studio that have no document in Drive: the University pages, mostly. Each is read
// from its draft, once an Admin has approved it. Where Drive has a document for the same page, that one
// counts and the draft doesn't, so a page is never in the knowledge base twice. A document that never could be
// read (not shared, or empty) doesn't count.
//
// Blog and category drafts are left out: Content Studio holds only their summary. The pages themselves are
// in Drive.
import { getDraftById } from '../repositories/draftsRepo.js';
import { listFinishedDrafts, listPageLabels, savePages, markPagesRemoved } from '../repositories/kbRepo.js';
import { getPublishSchemas } from '../repositories/fieldSettingsRepo.js';
import { listUniversities, listAllPrograms } from '../repositories/universitiesRepo.js';
import { htmlToText, pageTitle } from '../integrations/wordpressAcf.js';
import { isHeadingFieldKey } from '../../src/config/schemas.js';
import { decodeText, repairEntities } from '../../src/config/textEntities.js';
import { universityIdOf } from '../../src/config/universities.js';
import { KnowledgeBaseError } from './errors.js';
import { labelPage, pageKey } from './tagging.js';

const FULL_PAGES = ['university', 'course', 'specialization'];

// Brings kb_pages in line with the finished drafts, or with just one. Reads no page's text.
export async function syncStudioPages(draftId = null) {
  const [drafts, pages, universities, programs] = await Promise.all([
    listFinishedDrafts(FULL_PAGES, draftId), listPageLabels(), listUniversities(), listAllPrograms()
  ]);
  const taken = new Set(pages.filter(p => p.source === 'drive' && p.readable).map(pageKey).filter(Boolean));
  const kept = [];
  const toSave = [];
  // Live ones come first, then the newest: of two drafts for one page, that's the one that counts.
  for (const draft of drafts) {
    const title = pageTitle(draft.page_type, draft);
    const label = labelPage({ pageType: draft.page_type, title, universityId: universityIdOf(draft) }, { universities, programs });
    const key = pageKey(label);
    if (key && taken.has(key)) continue;
    if (key) taken.add(key);
    kept.push(draft.id);
    // A live page that's being edited again stays as it was read, until it's approved again.
    if (draft.status === 'approved') toSave.push({ id: draft.id, title, ...label, revision: draft.updated_at, status: 'pending', error: null });
  }
  await savePages('studio', toSave);
  if (draftId === null) await markPagesRemoved('studio', kept);
}

// ---------------------------------------------------------------- a draft's text

const plain = (html) => decodeText(htmlToText(html));

// Rich text as Markdown: headings, lists and tables keep their shape. Its headings are all below those of the page's sections,
// unless they keep their own levels.
export function htmlToMarkdown(html, { keepLevels = false } = {}) {
  return String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, table) => {
      const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
        .map(([, row]) => [...row.matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(([, , cell]) => plain(cell.replace(/<\/(?:p|li)>/gi, ' '))))
        .filter(cells => cells.length);
      return `\n\n${asTable(rows)}\n\n`;
    })
    .replace(/<h([1-6])\b[^>]*>/gi, (_, level) => `\n\n${'#'.repeat(keepLevels ? level : 3)} `)
    .replace(/<li\b[^>]*>(?:\s*<p\b[^>]*>)?/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|ul|ol)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .split('\n').map(plain).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
}

const cell = (text) => String(text).replace(/\s+/g, ' ').replace(/\|/g, '/').trim();
function asTable([header, ...rows]) {
  if (!header?.length) return '';
  const line = (cells) => `| ${cells.map(cell).join(' | ')} |`;
  return [line(header), `| ${header.map(() => '---').join(' | ')} |`, ...rows.map(line)].join('\n');
}

function fieldToMarkdown(field, value) {
  if (field.type === 'REPEATER') {
    const rows = (Array.isArray(value) ? value : []).map(row => field.subfields.map(s => plain(row?.[s.key]))).filter(cells => cells.some(Boolean));
    if (!rows.length) return '';
    const used = field.subfields.map((_, i) => rows.some(cells => cells[i]));
    const only = (cells) => cells.filter((_, i) => used[i]);
    return asTable([only(field.subfields.map(s => s.label)), ...rows.map(only)]);
  }
  const text = htmlToMarkdown(value);
  return text && ['TEXT_INPUT', 'UNIVERSITY'].includes(field.type) ? `${field.label}: ${text}` : text;
}

// Not part of the page: notes for the AI, pictures, links to other pages, and what only Google shows.
const isOnPage = (field) => !['IMAGE', 'SEARCHABLE_SELECT'].includes(field.type) && !/_additional_notes$|^seo_title$|^meta_description$/.test(field.key);

export function draftToMarkdown(formData, schema) {
  const form = repairEntities(formData, schema);
  const sections = schema.sections.map(section => {
    const fields = section.fields.filter(isOnPage);
    const heading = fields.filter(f => isHeadingFieldKey(f.key)).map(f => plain(form[f.key])).find(Boolean) || section.title;
    const text = fields.filter(f => !isHeadingFieldKey(f.key)).map(f => fieldToMarkdown(f, form[f.key])).filter(Boolean).join('\n\n');
    return text && `## ${heading}\n\n${text}`;
  });
  return sections.filter(Boolean).join('\n\n');
}

export async function readDraft(draftId) {
  const draft = await getDraftById(draftId);
  if (draft?.status !== 'approved') throw new KnowledgeBaseError('The page is being edited again in Content Studio. It\'s read once it\'s approved.', 'editing');
  const text = draftToMarkdown(draft.form_data, (await getPublishSchemas())[draft.page_type]);
  if (!text) throw new KnowledgeBaseError('The page is empty.', 'empty');
  return text;
}
