// A draft as the Admin's phone shows it (routes/review.js): its sections and fields in order, what's
// missing, and what was changed in review. Pure - no database - so every rule is unit-tested
// (tests/reviewOnPhone.test.js).
import { normalizeLoadedFormData, validateState, isHeadingFieldKey, plainTextOf, splitSubjectItems } from '../../src/config/schemas.js';
import { humanizeFieldKey } from '../../src/config/fieldSettings.js';
import { decodeText } from '../../src/config/textEntities.js';
import { pageTitle, wordpressTargetOf } from '../integrations/wordpressAcf.js';

const hasText = (v) => plainTextOf(v) !== '';
const rowsOf = (v) => (Array.isArray(v) ? v.filter(row => row && typeof row === 'object') : []);

// The university goes under the title only where the title doesn't already say it.
function universityLine(pageType, formData, title) {
  if (!['course', 'specialization'].includes(pageType)) return null;
  const name = String(decodeText(formData.university_name) || '').trim();
  const stem = name.replace(/\s+online$/i, '');
  return name && !title.toLowerCase().includes(stem.toLowerCase()) ? name : null;
}

// The words of a value, for telling whether someone changed it: opening a page in the editor rewrites
// its HTML (<li>a</li> -> <li><p>a</p></li>) and adds blank rows without anyone editing. So a change
// of formatting alone isn't counted.
const wordsOf = (value) => (Array.isArray(value)
  ? rowsOf(value).map(row => Object.keys(row).sort().map(k => plainTextOf(row[k])).filter(Boolean).join(' | ')).filter(Boolean).join('\n')
  : plainTextOf(value));

// One line of the queue. `row`: see listReviewQueue.
export function queueItem(row, effectiveSchema) {
  const formData = JSON.parse(row.form_data_json);
  const title = pageTitle(row.page_type, formData);
  return {
    id: row.id,
    pageType: row.page_type,
    status: row.status,
    title,
    university: universityLine(row.page_type, formData, title),
    sentBy: row.sent_by || null,
    sentAt: row.sent_at || row.updated_at,
    hasNote: !!String(row.sent_note || '').trim(),
    missing: Object.keys(validateState(formData, row.page_type, { schema: effectiveSchema }).invalidFields).length,
    approvedBy: row.approved_by || null,
    approvedAt: row.approved_at || null,
    onWordPress: !!row.wordpress_url
  };
}

// `publishSchema`: every field that's sent, `effectiveSchema`: with the Admin's field settings. A field
// the Admin has hidden is still sent when it holds something, so it's shown then - and only then.
// `handedOverJson`: the copy from when the interns handed the page over, if there is one.
export function buildReviewPage(draft, { publishSchema, effectiveSchema, handedOverJson = null }) {
  const pageType = draft.page_type;
  const data = normalizeLoadedFormData(draft.form_data, pageType);
  const before = handedOverJson ? normalizeLoadedFormData(JSON.parse(handedOverJson), pageType) : null;
  const { invalidFields } = validateState(draft.form_data, pageType, { schema: effectiveSchema });
  const settings = new Map(effectiveSchema.sections.flatMap(s => s.fields.map(f => [f.key, f])));

  const sections = publishSchema.sections.map(section => ({
    id: section.id,
    title: section.title,
    fields: section.fields.flatMap(field => {
      const shown = settings.get(field.key);
      const columns = field.type === 'REPEATER' ? (field.subfields || []).map(sf => ({ key: sf.key, label: sf.label })) : undefined;
      const lists = (field.subfields || []).filter(sf => sf.outputFormat === 'bullets').map(sf => sf.key);
      let value = data[field.key];
      if (columns) {
        // A row holding only the label the app gave it ("Semester I") is an empty one.
        const own = (field.subfields || []).filter(sf => !sf.autoDefault).map(sf => sf.key);
        value = rowsOf(value).filter(row => own.some(k => hasText(row[k])))
          .map(row => Object.fromEntries(columns.map(({ key }) => [key, lists.includes(key) ? splitSubjectItems(row[key]) : String(row[key] ?? '')])));
      } else {
        value = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
      }
      const filled = columns ? value.length > 0 : hasText(value);
      if (!shown && !filled) return [];
      return [{
        key: field.key,
        label: field.label,
        type: field.type,
        value,
        columns,
        filled,
        required: !!shown?.required,
        missing: !!invalidFields[field.key],
        heading: isHeadingFieldKey(field.key),
        // Notes that feed the AI: kept in Content Studio, never on the page.
        internal: wordpressTargetOf(pageType, field).kind === 'internal',
        edited: !!before && wordsOf(before[field.key]) !== wordsOf(data[field.key])
      }];
    })
  })).filter(section => section.fields.length);

  const required = sections.flatMap(s => s.fields).filter(f => f.required);
  // A university's name that was typed, not picked, is there but doesn't count (config/universities.js).
  const missing = required.filter(f => f.missing).map(f => (f.type === 'UNIVERSITY' && f.filled ? `${f.label} (not picked from the list)` : f.label));
  const title = pageTitle(pageType, data);
  return {
    id: draft.id,
    pageType,
    status: draft.status,
    title,
    university: universityLine(pageType, data, title),
    required: required.length,
    filled: required.length - missing.length,
    missing,
    sections
  };
}

// WordPress field names -> the words this app uses for them, for "these will change". One field can
// fill several (Fee Plans); one nobody here types is named from its key.
export function changeLabels(changes, pageType, publishSchema) {
  const labels = new Map([['title', 'Page title']]);
  for (const field of publishSchema.sections.flatMap(s => s.fields)) {
    for (const key of wordpressTargetOf(pageType, field).wpKeys) if (!labels.has(key)) labels.set(key, field.label);
  }
  return [...new Set(changes.map(key => labels.get(key) || humanizeFieldKey(key)))];
}

// One line of Activity, about a page (`draftId`) or a blog (`blogId`). `row`: see listTeamActivity. direction: 'sent' (by this user), 'received' (to
// them, or to their role) or 'other' (between other people).
export function activityItem(row, user) {
  const mine = row.by_user_id === user.id;
  const toMe = row.to_user_id === user.id || row.to_role === user.role;
  return {
    id: row.id,
    draftId: row.draft_id,
    blogId: row.blog_id,
    type: row.type,
    title: row.blog_id ? row.blog_name : pageTitle(row.page_type, row),
    note: String(row.message || '').trim() || null,
    at: row.created_at,
    by: row.by_name,
    byParser: !!row.by_parser && !row.blog_id, // it imports pages only
    to: row.to_name || null,
    toRole: row.to_role || null,
    toMe,
    direction: mine ? 'sent' : toMe ? 'received' : 'other',
    url: row.url || null
  };
}
