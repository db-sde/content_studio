import { useEffect, useState } from 'react';
import { EditorContent, getHTMLFromFragment, useEditor, useEditorState } from '@tiptap/react';
import { BLOG_STAGES, listOf, mayDo, mayEditBlog, missingIn } from '../config/blogs';
import { readingTimeOf, wordCount } from '../config/summaryPages';
import { useToast } from '../context/ToastContext';
import { getBlogDoc, rewriteSection } from '../services/blogsClient';
import { timeAgo } from '../utils/notificationFormat';
import { useActivePolling, LIST_POLL_INTERVAL_MS } from '../utils/useActivePolling';
import { UNLOCK, blogExtensions, bodyOf, contentOf } from './blogExtensions';
import { describeText } from './blogText';
import { DriveVersionDialog } from './DriveVersionDialog';
import { CursorBar, EditorToolbar } from './EditorToolbar';
import { ChangedElsewhere, DocChanged, DocStatus, NoteDialog, Notes, SaveStatus, StageBar } from './parts';
import { RewriteDialog } from './RewriteDialog';
import { replaceSection, sectionAt } from './sections';
import { SideTabs } from './SideTabs';
import { card, link, primaryButton, rupees, secondaryButton } from './styles';
import { useBlogSaver } from './useBlogSaver';

const EDITOR_PROPS = { attributes: { 'aria-label': 'Text of the blog', class: 'blog-text' } };

function Outline({ editor, described }) {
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
  const { saver, state, savedAt, move, pull } = useBlogSaver(blog, { ...fields, body: blog.body });
  const [previewing, setPreviewing] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [warned, setWarned] = useState(false);
  const [blocked, setBlocked] = useState(null);
  const [rewrite, setRewrite] = useState(null);
  const [rewritesInr, setRewritesInr] = useState(0);
  const [doc, setDoc] = useState(blog.doc);
  const toast = useToast();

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
    answer.then(({ costInr }) => setRewritesInr(sum => sum + costInr), () => {});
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
            <span>· AI cost {rupees(blog.costInr + rewritesInr)}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondaryButton} disabled title="Works once Content Studio writes the drafts itself">Send back to drafting</button>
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
        {!previewing && <Outline editor={editor} described={described} />}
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
        {!previewing && <div className="lg:col-start-2 xl:col-start-auto min-w-0"><SideTabs fields={fields} described={described} disabled={disabled} set={set} /></div>}
      </div>

      {rewrite && <RewriteDialog key={rewrite.no} rewrite={rewrite} onUse={putIn} onAgain={askForNewText} onClose={() => setRewrite(null)} />}
      {dialog === 'drive_version' && (
        <DriveVersionDialog
          blogId={blog.id} here={{ ...fields, body: bodyOf(editor) }} newerHere={newerHere} schema={editor.schema}
          onPull={mayEdit && state.status !== 'conflict' ? pullDoc : null} myText={myText()} onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'send_to_admin' && (
        <NoteDialog
          title="Send to Admin review?" hint={`The Admin gets a notification. ${role === 'admin' ? 'You can still change the blog there.' : 'You can read the blog, but not change it, until it comes back.'}`} noteLabel="Note for the Admin" confirmLabel="Send"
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
