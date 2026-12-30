// What the blog screens rely on (src/blogs): saving while someone types, protected parts that only change on purpose,
// what the Keywords tab says, and whom a blog waits for. No browser needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Schema } from '@tiptap/pm/model';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { createSaver } from '../src/blogs/saver.js';
import { brokenBy, lockedPartAt, lockedParts } from '../src/blogs/lockedParts.js';
import { describeText, keywordUse, timesUsed } from '../src/blogs/blogText.js';
import { fieldsThatDiffer, partsNotIn, textWithFaq } from '../src/blogs/compareTexts.js';
import { BOARD_TABS, waitsForUser, withWhom } from '../src/blogs/boardRules.js';
import { BLOG_STAGES } from '../src/config/blogs.js';

const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// A stand-in server: `answer` decides each save, `states` is what the page would show.
function saverWith(answer, delayMs = 10) {
  const sent = [];
  const states = [];
  const saver = createSaver({
    version: 1, fields: { title: 'Old', body: '' }, delayMs, onState: s => states.push(s.status),
    send: async (version, changes) => { sent.push({ version, changes }); return answer ? answer(version, changes) : { version: version + 1 }; }
  });
  return { saver, sent, states };
}

test('saving: once, a moment after the last change, and only what changed', async () => {
  const { saver, sent, states } = saverWith();
  saver.change({ title: 'N' });
  saver.change({ title: 'New' });
  assert.ok(saver.isUnsaved());
  await wait(60);
  assert.deepEqual(sent, [{ version: 1, changes: { title: 'New' } }]);
  assert.equal(states.at(-1), 'saved');
  assert.equal(saver.version(), 2);
  await saver.save();
  assert.equal(sent.length, 1, 'nothing left to save');
});

test('saving: changes typed during a save go with the next one, on top of its version', async () => {
  let letGo;
  const { saver, sent } = saverWith((version) => (version === 1 ? new Promise(resolve => { letGo = () => resolve({ version: 2 }); }) : { version: version + 1 }), 100000);
  saver.change({ title: 'A' });
  const first = saver.save();
  await wait(5);
  saver.change({ title: 'AB' });
  const second = saver.save();
  letGo();
  await Promise.all([first, second]);
  assert.deepEqual(sent, [{ version: 1, changes: { title: 'A' } }, { version: 2, changes: { title: 'AB' } }]);
  assert.ok(!saver.isUnsaved());
});

test('saving: typed and taken back is no change, and neither is what the editor makes of the stored text', async () => {
  const { saver, sent, states } = saverWith();
  saver.change({ title: 'New' });
  saver.change({ title: 'Old' });
  saver.startFrom({ body: '<p></p>' });
  saver.change({ body: '<p></p>' });
  await wait(40);
  assert.equal(sent.length, 0);
  assert.equal(states.at(-1), 'saved');
});

test('saving: a failure keeps the changes for the next try; a conflict stops everything', async () => {
  let error = new Error('Server away');
  const { saver, sent, states } = saverWith((version) => { if (error) throw error; return { version: version + 1 }; });
  saver.change({ title: 'New' });
  await assert.rejects(saver.save(), /Server away/);
  assert.equal(states.at(-1), 'error');
  assert.ok(saver.isUnsaved());
  error = null;
  await saver.save();
  assert.deepEqual(sent.at(-1), { version: 1, changes: { title: 'New' } });

  error = Object.assign(new Error('Ravi changed this blog'), { code: 'changed_elsewhere' });
  saver.change({ title: 'Mine' });
  await assert.rejects(saver.save(), /Ravi/);
  assert.equal(states.at(-1), 'conflict');
  const tries = sent.length;
  saver.change({ title: 'Mine too' });
  await wait(40);
  await assert.rejects(saver.save(), /Ravi/);
  assert.equal(sent.length, tries, 'their version is never overwritten');
  assert.ok(saver.inConflict());
});

const schema = new Schema({
  nodes: { doc: { content: 'block+' }, paragraph: { group: 'block', content: 'text*' }, heading: { group: 'block', content: 'text*', attrs: { level: { default: 2 } } }, text: {} },
  marks: { locked: { attrs: { kind: { default: 'fact' } }, inclusive: false }, bold: {} }
});
const text = (t, ...marks) => schema.text(t, marks);
const p = (...content) => schema.node('paragraph', null, content);
const fact = schema.marks.locked.create({ kind: 'fact' });
const keyword = schema.marks.locked.create({ kind: 'keyword' });
const bold = schema.marks.bold.create();
// "It costs [INR 1,53,000] now." then "[online mba] rules"
const doc = schema.node('doc', null, [p(text('It costs '), text('INR ', fact), text('1,53,000', fact, bold), text(' now.')), p(text('online mba', keyword), text(' rules'))]);
const change = (edit, of = doc) => { const { tr } = EditorState.create({ doc: of }); edit(tr); return brokenBy(tr).map(part => part.text); };

test('protected parts: found whole, also when half bold', () => {
  assert.deepEqual(lockedParts(doc).map(({ text: t, kind }) => [t, kind]), [['INR 1,53,000', 'fact'], ['online mba', 'keyword']]);
  assert.equal(doc.textBetween(10, 22), 'INR 1,53,000');
  assert.deepEqual([lockedParts(doc)[0].from, lockedParts(doc)[0].to], [10, 22]);
});

test('protected parts: changing, deleting or unmarking one is noticed; anything around it is free', () => {
  assert.deepEqual(change(tr => tr.insertText('9', 15)), ['INR 1,53,000'], 'typing in it');
  assert.deepEqual(change(tr => tr.delete(12, 25)), ['INR 1,53,000'], 'deleting half of it');
  assert.deepEqual(change(tr => tr.delete(1, doc.content.size - 1)), ['INR 1,53,000', 'online mba'], 'deleting everything');
  assert.deepEqual(change(tr => tr.removeMark(10, 22, schema.marks.locked)), ['INR 1,53,000'], 'taking off the protection');
  assert.deepEqual(change(tr => tr.split(15)), ['INR 1,53,000'], 'a new line in the middle');

  assert.deepEqual(change(tr => tr.insertText('about ', 10)), [], 'typing right before it');
  assert.deepEqual(change(tr => tr.insertText(' only', 22)), [], 'typing right after it');
  assert.deepEqual(change(tr => tr.delete(1, 10)), [], 'deleting what comes before it');
  assert.deepEqual(change(tr => tr.addMark(10, 22, bold)), [], 'making it bold');
  assert.deepEqual(change(tr => tr.setNodeMarkup(0, schema.nodes.heading)), [], 'making its line a heading');
  assert.deepEqual(change(tr => { const moved = doc.child(1); tr.delete(doc.child(0).nodeSize, doc.content.size); tr.insert(0, moved); }), [], 'moving its paragraph');
});

test('protected parts: the one at the cursor', () => {
  const at = (from, to = from) => lockedPartAt({ doc, selection: TextSelection.create(doc, from, to) })?.text;
  assert.equal(at(15), 'INR 1,53,000');
  assert.equal(at(10), undefined, 'at its edge, typing doesn\'t change it');
  assert.equal(at(10, 22), 'INR 1,53,000');
  assert.equal(at(5, 15), undefined);
});

test('comparing with the Google Doc: only what reads differently is marked', () => {
  const theirs = schema.node('doc', null, [p(text('It costs INR '), text('1,53,000', bold), text(' now.')), p(text('Online MBA rules')), p()]);
  const marked = (one, other) => partsNotIn(one, other).map(({ node, isNew }) => [node.textContent, isNew]);
  assert.deepEqual(marked(doc, theirs), [['It costs INR 1,53,000 now.', false], ['online mba rules', true]], 'being protected makes no difference');
  assert.deepEqual(marked(theirs, doc), [['It costs INR 1,53,000 now.', false], ['Online MBA rules', true]]);

  const blog = { title: 'One', seo_title: 'Two', meta_description: '', slug: 'one', summary: '', body: '<p>Text</p>', faq: [{ question: 'Is a < b?', answer: 'Yes.\n\nIt is.' }] };
  assert.deepEqual(fieldsThatDiffer(blog, { ...blog, seo_title: 'Three', body: '' }), [{ name: 'SEO title', here: 'Two', there: 'Three' }]);
  assert.equal(textWithFaq(blog), '<p>Text</p><h2>Frequently asked questions</h2><h3>Is a &lt; b?</h3><p>Yes.</p><p>It is.</p>');
  assert.equal(textWithFaq({ ...blog, faq: [] }), '<p>Text</p>');
});

test('keywords are counted as whole words, whatever the punctuation', () => {
  assert.equal(timesUsed('online mba vs distance mba', 'Online MBA vs. Distance MBA: which? An online mba vs distance mba guide.'), 2);
  assert.equal(timesUsed('mba', 'MBA mba, embark MBAs'), 2);
  assert.equal(timesUsed('mba', 'mba mba mba'), 3);
  assert.equal(timesUsed(' ', 'anything'), 0);
});

test('the Keywords tab says where a keyword is and what is missing', () => {
  const described = describeText(schema.node('doc', null, [schema.node('heading', { level: 2 }, [text('Online MBA fees')]), schema.node('heading', { level: 3 }, [text('Per year')]), p(text('An online MBA costs less.'))]));
  assert.deepEqual(described.headings.map(h => [h.level, h.text]), [[2, 'Online MBA fees'], [3, 'Per year']]);
  assert.equal(described.text, 'Online MBA fees Per year An online MBA costs less.');
  const blog = { title: 'Online MBA in 2026', meta_description: '', faq: [{ question: 'Is it valid?', answer: 'Yes, by UGC.' }] };

  const primary = keywordUse({ keyword: 'online mba', role: 'primary' }, blog, described);
  assert.equal(primary.times, 2);
  assert.deepEqual(primary.places, { Title: true, Meta: false, 'First 100 words': true, H2: true, FAQ: false });
  assert.equal(primary.advice, 'The primary keyword should also be in the meta description.');
  assert.match(keywordUse({ keyword: 'ugc', role: 'tertiary' }, blog, described).advice, /Only in the FAQ/);
  assert.equal(keywordUse({ keyword: 'distance mba', role: 'secondary' }, blog, described).advice, 'Not used yet.');
});

test('the board: every stage has a tab, and a blog waits for the right person', () => {
  for (const stage of Object.keys(BLOG_STAGES)) assert.equal(BOARD_TABS.slice(1).filter(tab => tab.stages.includes(stage)).length, 1, stage);
  const [ravi, meera, admin, intern] = [{ id: 1, role: 'senior' }, { id: 2, role: 'senior' }, { id: 3, role: 'admin' }, { id: 4, role: 'intern' }];
  const ravis = { stage: 'senior_review', senior_user_id: 1, senior_name: 'Ravi' };
  assert.deepEqual([ravi, meera, admin, intern].map(u => waitsForUser(ravis, u)), [true, false, false, false]);
  assert.equal(withWhom(ravis, ravi), 'You');
  assert.equal(withWhom(ravis, admin), 'Ravi');
  const admins = { stage: 'senior_review', senior_user_id: 3, senior_name: 'Admin' };
  assert.deepEqual([ravi, admin].map(u => waitsForUser(admins, u)), [false, true], 'the Admin writes this one');
  assert.ok(waitsForUser({ stage: 'topic_suggested', senior_user_id: null }, meera), 'a new topic is for any Senior');
  assert.equal(withWhom({ stage: 'admin_review', senior_user_id: 1, senior_name: 'Ravi' }, ravi), 'Admin');
  assert.equal(withWhom({ stage: 'published' }, admin), '–');
});
