import { useCallback, useEffect, useState } from 'react';
import { EditorContent, createDocument, getHTMLFromFragment, useEditor, useEditorState } from '@tiptap/react';
import { BLOG_STAGES, listOf, mayDo, mayEditBlog, missingIn } from '../config/blogs';
import { readingTimeOf, wordCount } from '../config/summaryPages';
import { useToast } from '../context/ToastContext';
import { getBlogDoc, getCopyCheck, getDriveVersion, getFactCheck, getLinkSearch, getOverlapCheck, rewriteSection, setLinkDropped, startCopyCheck, startFactCheck, startLinkSearch, startOverlapCheck } from '../services/blogsClient';
import { timeAgo } from '../utils/notificationFormat';
import { useActivePolling, LIST_POLL_INTERVAL_MS } from '../utils/useActivePolling';
import { UNLOCK, blogExtensions, bodyOf, contentOf } from './blogExtensions';
import { describeText, missingKeywords } from './blogText';
import { BriefDialog } from './Brief';
import { CompareDialog } from './CompareDialog';
import { copiesNow } from './copies';
import { CursorBar, EditorToolbar } from './EditorToolbar';
import { claimsNow } from './factCheck';
import { ChangedElsewhere, DocChanged, DocStatus, NoteDialog, Notes, SaveStatus, SheetProblem, StageBar } from './parts';
import { RewriteDialog } from './RewriteDialog';
import { repeatsNow } from './repeats';
import { replaceSection, sectionAt } from './sections';
import { SideTabs } from './SideTabs';
import { card, link, primaryButton, rupees, secondaryButton } from './styles';
import { acceptLink, showSuggestions, suggestionsIn } from './suggestedLinks';
import { useBlogSaver } from './useBlogSaver';
import { useCheck } from './useCheck';

const NO_REPEATS = { percent: 0, parts: [] };
const EDITOR_PROPS = { attributes: { 'aria-label': 'Text of the blog', class: 'blog-text' } };

function Outline({ editor, described, toDecide }) {
  const go = ({ pos }) => {
    editor.chain().setTextSelection(pos + 1).focus(undefined, { scrollIntoView: false }).run();
    editor.view.nodeDOM(pos)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  const fact = (name, value) => <div className="flex justify-between"><dt>{name}</dt><dd className="font-semibold text-navy">{value}</dd></div>;
  return (
    <nav aria-label="Outline" className="lg:sticky lg:top-4 text-xs text-muted">
      <h2 className="text-xs font-bold text-navy mb-2">Outline</h2>
      {!described.headings.length && <p>The headings show up here.</p>}
      <ul className="space-y-0.5">
        {described.headings.map(h => (
          <li key={h.pos}>
            <button type="button" className={`w-full text-left py-1 hover:text-orange ${h.level === 3 ? 'pl-3' : 'font-semibold text-navy'}`} onClick={() => go(h)}>{h.text || 'Empty heading'}</button>
          </li>
        ))}
      </ul>
      <dl className="mt-4 pt-3 border-t border-border space-y-1.5">
        {fact('Words', wordCount(described.text).toLocaleString('en-IN'))}
        {fact('Reading time', readingTimeOf(described.text).replace(' read', ''))}
        {fact('Protected parts', described.protectedParts)}
      </dl>
      <p className="mt-4 pt-3 border-t border-border"><span data-locked="fact">₹1,10,000</span> Protected fact or keyword</p>
      {toDecide > 0 && <p className="mt-2"><span className="suggested-link text-navy">NMIMS</span> Suggested link</p>}
    </nav>
  );
}

// The FAQ as readers see it, below the text.
const Faq = ({ faq }) => faq.length > 0 && (
  <section className="blog-text px-6 sm:px-11 pb-10">
    <h2>Frequently asked questions</h2>
    {faq.map((q, i) => <div key={i}><h3>{q.question}</h3><p className="whitespace-pre-line">{q.answer}</p></div>)}
  </section>
);

// A written blog: its text with everything about it, and handing it on.
export function BlogEditor({ blog, role, onBack, onMoved, onReload }) {
  const [fields, setFields] = useState(() => ({
    title: blog.title, keywords: blog.keywords, angle: blog.angle, faq: blog.faq, slug: blog.slug,
    seo_title: blog.seo_title, meta_description: blog.meta_description, summary: blog.summary
  }));
  const { saver, state, savedAt, keys, move, pull, check } = useBlogSaver(blog, { ...fields, body: blog.body });
  const [previewing, setPreviewing] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [warned, setWarned] = useState(false);
  const [blocked, setBlocked] = useState(null);
  const [rewrite, setRewrite] = useState(null);
  const [costInr, setCostInr] = useState(blog.costInr);
  const [doc, setDoc] = useState(blog.doc);
  const toast = useToast();
  const factCheck = useCheck(blog.factCheck, { start: () => check(startFactCheck), ask: () => getFactCheck(blog.id), onCost: setCostInr });
  const linkSearch = useCheck(blog.links, { start: () => check(startLinkSearch), ask: () => getLinkSearch(blog.id), onCost: setCostInr });
  const overlap = useCheck(blog.overlap, { start: () => check(startOverlapCheck), ask: () => getOverlapCheck(blog.id), onCost: setCostInr });
  const copies = useCheck(blog.copies, { start: () => check(startCopyCheck), ask: () => getCopyCheck(blog.id), onCost: setCostInr });
  // While Content Studio's own checks are switched off, what they found before is still shown, but they can't be made again.
  const offered = (search) => (blog.autoDrafts ? search : { ...search, again: null });

  const refreshDoc = () => getBlogDoc(blog.id).then(setDoc, () => {});
  useActivePolling(refreshDoc, LIST_POLL_INTERVAL_MS, { immediate: false });

  const mayEdit = mayEditBlog(role, blog.stage);
  // Nothing more is typed over a Google Doc that someone changed: that version comes in first.
  const disabled = !mayEdit || state.status === 'conflict' || !!doc?.changed;
  const editor = useEditor({
    extensions: blogExtensions,
    content: contentOf(blog.body),
    editorProps: EDITOR_PROPS,
    onCreate: ({ editor: e }) => saver.startFrom({ body: bodyOf(e) }),
    onUpdate: ({ editor: e }) => { setBlocked(null); saver.change({ body: bodyOf(e) }); }
  });
  useEffect(() => {
    editor.on('blocked', setBlocked);
    return () => { editor.off('blocked', setBlocked); };
  }, [editor]);
  useEffect(() => { editor.setEditable(!disabled && !previewing, false); }, [editor, disabled, previewing]);
  const described = useEditorState({ editor, selector: ({ editor: e }) => describeText(e.state.doc) });
  const found = factCheck.check?.result;
  const claims = useEditorState({ editor, selector: ({ editor: e }) => (found ? claimsNow(found.claims, e.state.doc, fields) : []) });
  const toLookAt = claims.filter(c => c.look).length;
  const suggested = linkSearch.check?.result?.links;
  useEffect(() => { editor.view.dispatch(showSuggestions(editor.state.tr, suggested || [])); }, [editor, suggested]);
  const links = useEditorState({ editor, selector: ({ editor: e }) => suggestionsIn(e.state) });
  const toDecide = links.filter(l => l.status === 'open').length;
  const compared = overlap.check?.result;
  const repeats = useEditorState({ editor, selector: ({ editor: e }) => (compared ? repeatsNow(compared, e.state.doc, fields) : NO_REPEATS) });
  // None when the rule didn't pick this draft.
  const searched = copies.check?.result?.matches && copies.check.result;
  const copied = useEditorState({ editor, selector: ({ editor: e }) => (searched ? copiesNow(searched, e.state.doc, blog.copyscape.limit) : null) });
  const partsToLookAt = repeats.parts.filter(p => p.look).length;

  const set = (patch) => { setFields(now => ({ ...now, ...patch })); saver.change(patch); };
  const save = () => { saver.save().catch(() => {}); };
  const sendOn = () => {
    const missing = missingIn({ ...fields, body: described.text }, 'send_to_admin');
    if (missing.length) toast.error(`Before you send it, add ${listOf(missing)}.`);
    else setDialog('send_to_admin');
  };
  const askForNewText = () => {
    const { doc, selection } = editor.state;
    const section = sectionAt(doc, selection.from);
    const html = getHTMLFromFragment(doc.slice(section.from, section.to).content, doc.type.schema).replace(/(<p><\/p>)+$/, '');
    const answer = rewriteSection(blog.id, { heading: section.heading, html });
    answer.then(rewritten => setCostInr(sum => sum + rewritten.costInr), () => {});
    setRewrite(last => ({ ...section, doc, html, answer, no: (last?.no || 0) + 1 }));
  };
  // Chosen on purpose, so protected parts may go: the dialog said which. Undo brings the old text back.
  const putIn = (newDoc) => {
    const { state: now, view } = editor;
    if (!now.doc.eq(rewrite.doc)) { toast.error('The text changed in the meantime, so the new one wasn\'t put in.'); return; }
    view.dispatch(replaceSection(now.tr, rewrite, newDoc).setMeta(UNLOCK, true));
  };
  const myText = () => [fields.title, editor.getText()].join('\n\n');
  const copyText = () => navigator.clipboard.writeText(myText())
    .then(() => toast.success('Text copied.'), () => toast.error('Couldn\'t copy it. Select the text and copy it yourself.'));

  const newerHere = doc?.syncedVersion !== saver.version() || state.status !== 'saved';
  const pullDoc = async (key) => {
    try {
      onMoved(await pull(key), 'pull');
    } catch (e) {
      refreshDoc();
      throw e;
    }
  };
  const loadDriveVersion = useCallback(() => getDriveVersion(blog.id), [blog.id]);
  // Content Studio wrote this blog again, and it had a text before.
  const { before } = blog;
  const loadTextBefore = useCallback(async () => ({ version: before }), [before]);
  // A change like any other: it's saved by itself, and undo brings the newer text back. The web address stayed the same.
  const bringBack = async () => {
    const { state: now, view } = editor;
    const { title, faq, seo_title, meta_description, summary } = before;
    set({ title, faq, seo_title, meta_description, summary });
    view.dispatch(now.tr.replaceWith(0, now.doc.content.size, createDocument(contentOf(before.body), now.schema).content).setMeta(UNLOCK, true));
    setDialog(null);
  };
  // Straight away when nothing here gets lost by it; otherwise the person sees both versions first.
  const pullOrCompare = () => (newerHere ? setDialog('drive_version') : pullDoc(doc.changed.key).catch(e => toast.error(e.message)));

  // Leaving saves what's left. When the last try failed, that may fail again, so the first click only says so.
  const leave = async () => {
    if (state.status !== 'error' || warned) { onBack(); return; }
    try {
      await saver.save();
      onBack();
    } catch (e) {
      setWarned(true);
      toast.error(`Your last changes aren't saved. ${e.message} To leave without them, click “← Blogs” again.`, 15000);
    }
  };

  // Selected, so that it can be changed, linked to a source or taken out right away.
  const showInText = ({ from, to }) => {
    editor.chain().focus(undefined, { scrollIntoView: false }).setTextSelection({ from, to }).run();
    const { node } = editor.view.domAtPos(from);
    (node.nodeType === Node.TEXT_NODE ? node.parentElement : node).scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const dropLink = async ({ url }, dropped) => {
    try {
      linkSearch.setCheck(await setLinkDropped(blog.id, { url, dropped }));
    } catch (e) {
      toast.error(e.message);
    }
  };

  const showTools = !previewing && !disabled;
  return (
    <div className="max-w-[1392px] w-full mx-auto px-6 py-8">
      <button type="button" className={`${link} text-xs`} onClick={leave}>← Blogs</button>
      <div className="flex flex-wrap items-start gap-4 mt-3">
        <div className="flex-1 min-w-72">
          <p className="text-xs font-semibold text-orange">Step {BLOG_STAGES[blog.stage].step + 1} · {BLOG_STAGES[blog.stage].label}</p>
          <textarea
            aria-label="Title of the blog" rows={1} maxLength={200} value={fields.title} disabled={disabled || previewing} placeholder={blog.topic}
            onChange={e => set({ title: e.target.value.replace(/\n/g, ' ') })}
            className="w-full field-sizing-content resize-none mt-1 -mx-2 px-2 py-1 rounded-lg text-2xl font-bold text-navy placeholder:text-muted/50 border border-transparent enabled:hover:border-border focus:outline-none focus:border-navy"
          />
          <p className="text-xs text-muted mt-1 flex flex-wrap gap-x-2">
            {mayEdit ? <SaveStatus state={state} onSave={save} /> : <span>{blog.stage === 'admin_review' ? 'The Admin has this blog now. You can read it.' : 'You can read this blog.'}</span>}
            <span>· Last changed by {savedAt ? 'you' : blog.updated_by_name}, {timeAgo(savedAt || blog.updated_at)}</span>
            <DocStatus doc={doc} version={saver.version()} />
            <SheetProblem doc={doc} />
            <span>· AI cost {rupees(costInr)}</span>
            {blog.brief && <span>· <button type="button" className={link} onClick={() => setDialog('brief')}>See the brief</button></span>}
            {before?.body && <span>· Written again {timeAgo(before.at)}. <button type="button" className={link} onClick={() => setDialog('text_before')}>Compare with the text before</button></span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {blog.autoDrafts && mayDo('redraft', role, blog.stage) && <button type="button" className={secondaryButton} disabled={disabled} onClick={() => setDialog('redraft')}>Send back to drafting</button>}
          <button type="button" className={secondaryButton} aria-pressed={previewing} onClick={() => setPreviewing(!previewing)}>{previewing ? 'Back to editing' : 'Preview'}</button>
          {!disabled && <button type="button" className={secondaryButton} disabled={state.status === 'saved' || state.status === 'saving'} onClick={save}>Save</button>}
          {mayDo('send_to_admin', role, blog.stage) && <button type="button" className={primaryButton} disabled={disabled} onClick={sendOn}>Send to Admin review</button>}
          {mayDo('send_back', role, blog.stage) && <button type="button" className={primaryButton} disabled={disabled} onClick={() => setDialog('send_back')}>Send back to Senior</button>}
        </div>
      </div>
      <StageBar stage={blog.stage} />

      {state.status === 'conflict' && (
        <ChangedElsewhere message={state.message} onReload={onReload}>
          <button type="button" className={secondaryButton} onClick={copyText}>Copy my text</button>
        </ChangedElsewhere>
      )}
      {doc?.changed && <DocChanged changed={doc.changed} onCompare={() => setDialog('drive_version')} onPull={mayEdit && state.status !== 'conflict' ? pullOrCompare : null} />}
      <Notes notes={blog.notes} />
      {blog.stage === 'admin_review' && role === 'admin' && <p className="mb-5 text-xs text-muted">Approving a blog and sending it to WordPress come in a later step.</p>}

      <div className={previewing ? 'max-w-3xl mx-auto' : 'grid lg:grid-cols-[200px_minmax(0,1fr)] xl:grid-cols-[200px_minmax(0,1fr)_380px] gap-6 items-start'}>
        {!previewing && <Outline editor={editor} described={described} toDecide={toDecide} />}
        <div className={`${card} min-w-0 ${previewing ? 'blog-preview' : ''}`}>
          {showTools && <EditorToolbar editor={editor} keywords={fields.keywords} onRewrite={askForNewText} />}
          {previewing && (
            <div className="px-6 sm:px-11 pt-8">
              <h1 className="text-3xl font-bold text-navy">{fields.title || blog.topic}</h1>
              <p className="text-xs text-muted mt-2">{readingTimeOf(described.text)}</p>
              {fields.summary && <p className="mt-4 text-sm text-muted whitespace-pre-line">{fields.summary}</p>}
            </div>
          )}
          <EditorContent editor={editor} />
          {showTools && <CursorBar editor={editor} blocked={blocked} onUnblock={() => setBlocked(null)} />}
          {previewing && <Faq faq={fields.faq} />}
        </div>
        {!previewing && (
          <div className="lg:col-start-2 xl:col-start-auto min-w-0">
            <SideTabs
              fields={fields} described={described} disabled={disabled} set={set} claims={claims} toLookAt={toLookAt}
              factCheck={{ ...offered(factCheck), outdated: !!found && factCheck.check.textKey !== keys.text }} onShow={showInText}
              links={links} toDecide={toDecide} linkSearch={offered(linkSearch)} onAcceptLink={l => editor.view.dispatch(acceptLink(editor.state, l))} onDropLink={dropLink}
              overlap={{ ...overlap, outdated: !!compared && overlap.check.textKey !== keys.wording }} repeats={repeats} missing={missingKeywords(fields, described)}
              copying={{ copies: { ...copies, outdated: !!searched && copies.check.textKey !== keys.body }, copied, copyscape: blog.copyscape, words: wordCount(described.text) }}
            />
          </div>
        )}
      </div>

      {rewrite && <RewriteDialog key={rewrite.no} rewrite={rewrite} onUse={putIn} onAgain={askForNewText} onClose={() => setRewrite(null)} />}
      {dialog === 'drive_version' && (
        <CompareDialog
          what="the Google Doc" load={loadDriveVersion} here={{ ...fields, body: bodyOf(editor) }} schema={editor.schema}
          warning={newerHere && <><strong>This blog may also have newer changes that never reached the Google Doc.</strong> Pulling the Drive version replaces them. Copy what you need first.</>}
          onUse={mayEdit && state.status !== 'conflict' ? pullDoc : null} useLabel="Pull Drive version" myText={myText()} onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'brief' && <BriefDialog brief={blog.brief} onClose={() => setDialog(null)} />}
      {dialog === 'text_before' && (
        <CompareDialog
          what="the text before" load={loadTextBefore} here={{ ...fields, body: bodyOf(editor) }} schema={editor.schema}
          warning={<><strong>{before.by} had it written again:</strong> {before.note}</>}
          onUse={disabled ? null : bringBack} useLabel="Bring back the text before" myText={myText()} onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'redraft' && (
        <NoteDialog
          title="Have it written again?" hint="Content Studio writes a new draft, with your note and our own facts. Nobody can change the blog until that's done. This text is kept, so you can compare the two." noteLabel="What should change?" required confirmLabel="Send back to drafting"
          onConfirm={async note => onMoved(await move(dialog, note), dialog)} onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'send_to_admin' && (
        <NoteDialog
          title="Send to Admin review?" hint={`${toLookAt ? `The fact check has ${toLookAt} ${toLookAt === 1 ? 'thing' : 'things'} to look at. ` : ''}${toDecide ? `${toDecide} suggested ${toDecide === 1 ? 'link isn\'t' : 'links aren\'t'} decided yet, so ${toDecide === 1 ? 'it isn\'t' : 'they aren\'t'} in the text. ` : ''}${partsToLookAt ? `${partsToLookAt} ${partsToLookAt === 1 ? 'part repeats' : 'parts repeat'} text we already have. ` : ''}${copied?.look ? `${copied.percent}% of the text is on other websites, too. ` : ''}The Admin gets a notification. ${role === 'admin' ? 'You can still change the blog there.' : 'You can read the blog, but not change it, until it comes back.'}`} noteLabel="Note for the Admin" confirmLabel="Send"
          onConfirm={async note => onMoved(await move(dialog, note), dialog)} onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'send_back' && (
        <NoteDialog
          title="Send back to the Senior?" hint="The Senior gets a notification with your note." noteLabel="What should change?" required confirmLabel="Send back"
          onConfirm={async note => onMoved(await move(dialog, note), dialog)} onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
