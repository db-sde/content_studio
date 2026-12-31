import { useCallback, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { Check, CircleAlert, CircleDashed, CornerUpLeft, Monitor, Smartphone } from 'lucide-react';
import { BLOG_STAGES } from '../config/blogs';
import { readingTimeOf, wordCount } from '../config/summaryPages';
import { useToast } from '../context/ToastContext';
import { avatarColour, initials } from '../phone/phoneLogic';
import { getDocAndPost, getDriveVersion, lookAtWordPress, moveBlog, pullDriveVersion } from '../services/blogsClient';
import { timeAgo } from '../utils/notificationFormat';
import { useActivePolling, LIST_POLL_INTERVAL_MS } from '../utils/useActivePolling';
import { ArticleTop, Faq } from './Article';
import { blogExtensions } from './blogExtensions';
import { imagesLine, namesLine, stageLabel, wordpressLine } from './boardRules';
import { describeText } from './blogText';
import { CompareDialog } from './CompareDialog';
import { DocChanged, DocStatus, NoteDialog, Row, SheetProblem, StageBar } from './parts';
import { PublishDialog } from './PublishDialog';
import { afterApproval, inShort, notClear, reviewChecks } from './reviewChecks';
import { card, link, primaryButton, rupees, secondaryButton } from './styles';
import { useChecks } from './useCheck';

const TEXT_PROPS = { attributes: { 'aria-label': 'Text of the blog', class: 'blog-text' } };
const LOOK = {
  ok: { Icon: Check, colour: 'text-green-success', badge: 'bg-green-soft text-green-success', word: 'Fine' },
  look: { Icon: CircleAlert, colour: 'text-orange', badge: 'bg-orange-soft text-orange', word: 'To look at' },
  open: { Icon: CircleDashed, colour: 'text-muted', badge: 'bg-off text-muted border border-border', word: 'Not checked' }
};

function Checks({ rows, onEdit }) {
  const short = inShort(rows);
  return (
    <section className={`${card} p-5`} aria-labelledby="review-checks">
      <div className="flex items-center gap-2 mb-2">
        <h2 id="review-checks" className="flex-1 text-sm font-bold text-navy">Checks</h2>
        <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${LOOK[short.state].badge}`}>{short.text}</span>
      </div>
      <ul className="text-xs">
        {rows.map(({ key, name, value, note, state }) => {
          const { Icon, colour, word } = LOOK[state];
          return (
            <li key={key} className="flex gap-2.5 py-2.5 border-t border-border first:border-0">
              <Icon className={`w-4 h-4 shrink-0 ${colour}`} role="img" aria-label={word} />
              <div className="flex-1 min-w-0">
                <p className="flex justify-between gap-3"><span className="text-navy">{name}</span><strong className={`text-right ${state === 'ok' ? 'text-navy' : colour}`}>{value}</strong></p>
                {note && <p className="mt-0.5 text-muted wrap-break-word">{note}</p>}
              </div>
            </li>
          );
        })}
      </ul>
      {onEdit && short.state !== 'ok' && <p className="pt-2.5 border-t border-border text-xs"><button type="button" className={link} onClick={onEdit}>Open the editor</button> <span className="text-muted">to see each one in the text, or to check again.</span></p>}
    </section>
  );
}

// The note the blog came with, and below it what people wrote in earlier rounds.
function SentWith({ sent, notes }) {
  const earlier = notes.filter(note => note.id !== sent.id);
  return (
    <section className={`${card} p-5 text-xs`} aria-label="Note for you">
      <div className="flex items-center gap-2.5">
        <span className="w-8 h-8 shrink-0 rounded-full inline-flex items-center justify-center text-[11px] font-bold text-white" style={{ background: avatarColour(sent.by_name) }} aria-hidden="true">{initials(sent.by_name)}</span>
        <p className="min-w-0"><strong className="text-navy">{sent.by_name}</strong><span className="block text-muted">sent it {timeAgo(sent.created_at)}</span></p>
      </div>
      <p className={`mt-3 whitespace-pre-line wrap-break-word ${sent.message ? 'text-navy' : 'text-muted'}`}>{sent.message || 'Without a note.'}</p>
      {earlier.length > 0 && (
        <details className="mt-3 pt-3 border-t border-border">
          <summary className="cursor-pointer font-semibold text-navy">{earlier.length} earlier {earlier.length === 1 ? 'note' : 'notes'}</summary>
          <ul className="mt-2 space-y-2">
            {earlier.map(note => (
              <li key={note.id} className="whitespace-pre-line wrap-break-word"><strong className="text-navy">{note.by_name} {note.type === 'reverted_to_senior' ? 'sent it back' : 'sent it for Admin review'}</strong><span className="text-muted"> · {timeAgo(note.created_at)}</span><br />{note.message}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

// Where the approved blog is now, and its draft or page in WordPress. `line`: what wordpressLine says, null once it's live.
function InWordPress({ line, post }) {
  const details = post?.there ? post.details : null;
  return (
    <section className={`${card} p-5 text-xs`} aria-labelledby="review-wordpress">
      <h2 id="review-wordpress" className="text-sm font-bold text-navy mb-2">WordPress</h2>
      <p role="status" className={`wrap-break-word ${line?.look ? 'text-danger' : 'text-navy'}`}>{line ? line.text : `It went live on ${post.site} ${timeAgo(post.publishedAt)}.`}</p>
      {details && (
        <dl className="mt-3 space-y-1.5 text-muted">
          <Row name="Images">{imagesLine(details)}</Row>
          <Row name="Category">{namesLine(details.categories)}</Row>
          <Row name="Tags">{namesLine(details.tags)}</Row>
          <Row name="Web address"><span className="break-all">{post.address}</span></Row>
        </dl>
      )}
      {post?.there && (
        <>
          <p className="mt-3"><a className={link} href={post.url} target="_blank" rel="noreferrer">Open it in WordPress</a>{line && post.sentAt && <span className="text-muted"> · made {timeAgo(post.sentAt)}</span>}</p>
          <p className="mt-3 pt-3 border-t border-border text-muted">The text is locked here now. Make {line ? 'small corrections in WordPress. To do the blog again, delete the draft there. Content Studio notices that by itself, and then you can take the approval back.' : 'corrections in WordPress.'}</p>
        </>
      )}
    </section>
  );
}

// `line`: what wordpressLine says about an approved blog.
function WhatHappens({ blog, line, there }) {
  const approved = !!line;
  const steps = afterApproval(blog).slice(line?.ready ? 2 : there ? 1 : 0);
  return (
    <section className={`${card} p-5 text-xs`} aria-labelledby="review-next">
      <h2 id="review-next" className="text-sm font-bold text-navy mb-3">{approved ? 'What happens next' : 'What happens when you approve'}</h2>
      <ol className="space-y-3">
        {steps.map(([name, more], i) => (
          <li key={name} className="flex gap-2.5">
            <span className="w-5.5 h-5.5 shrink-0 rounded-full bg-off border border-border inline-flex items-center justify-center text-[11px] font-semibold text-navy">{i + 1}</span>
            <p><strong className="text-navy">{name}</strong><span className="block text-muted">{more}</span></p>
          </li>
        ))}
      </ol>
      {!there && <p className="mt-3 pt-3 border-t border-border text-muted">{approved ? 'Take the approval back if something still has to change.' : `“Send back” returns it to ${blog.senior_name || 'the Seniors'} with your note.`}</p>}
    </section>
  );
}

// What the Admin decides on: the blog as its readers will see it, how its checks stand, and approving it or sending it
// back. An approved one stays here, with how it stands in WordPress, and is published from here. `onEdit`: opens it in the
// editor.
export function ReviewPage({ blog, onBack, onMoved, onReload, onEdit }) {
  const approved = blog.stage === 'wp_draft';
  const live = blog.stage === 'published';
  const inReview = !approved && !live;
  const [phone, setPhone] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [{ doc, post }, setFiles] = useState({ doc: blog.doc, post: blog.post });
  const [costInr, setCostInr] = useState(blog.costInr);
  const toast = useToast();
  const checks = useChecks(blog, setCostInr);
  const refreshFiles = async (inDialog = !!dialog) => {
    // People work on an approved one in WordPress. When that can't be asked, this shows how it stood before.
    if (approved) await lookAtWordPress().catch(() => {});
    const now = await getDocAndPost(blog.id).catch(() => null);
    if (!now) return;
    setFiles(now);
    // Somebody put it live there. A question that's open says so itself.
    if (approved && !inDialog && now.post?.complete && now.post.status === 'publish') onReload();
  };
  useActivePolling(() => refreshFiles(), LIST_POLL_INTERVAL_MS, { immediate: approved });

  const editor = useEditor({ extensions: blogExtensions, content: blog.body, editable: false, editorProps: TEXT_PROPS });
  const described = describeText(editor.state.doc);
  const rows = reviewChecks({ blog, checks, doc: editor.state.doc, described });
  const open = notClear(rows);
  const wordpress = wordpressLine({ ...blog, post, doc_changed: !!doc?.changed, doc_problem: doc?.problem });

  const act = async (action, note) => {
    try {
      onMoved(await moveBlog(blog.id, { action, version: blog.version, message: note }), action);
    } catch (e) {
      if (['doc_changed', 'in_wordpress'].includes(e.code)) refreshFiles();
      if (e.code !== 'changed_elsewhere') throw e;
      toast.error(`${e.message} This is the newest version.`);
      onReload();
    }
  };
  const loadDriveVersion = useCallback(() => getDriveVersion(blog.id), [blog.id]);
  const newerHere = doc?.syncedVersion !== blog.version;
  const pullDoc = async (key) => {
    try {
      onMoved(await pullDriveVersion(blog.id, { version: blog.version, key }), 'pull');
    } catch (e) {
      refreshFiles();
      throw e;
    }
  };
  // Straight away when nothing here gets lost by it; otherwise the person sees both versions first.
  const pullOrCompare = () => (newerHere ? setDialog('drive_version') : pullDoc(doc.changed.key).catch(e => toast.error(e.message)));

  const { title, faq, slug, seo_title, meta_description, summary } = blog;
  const view = (forPhone, name, Icon) => (
    <button type="button" aria-pressed={phone === forPhone} onClick={() => setPhone(forPhone)} className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 ${phone === forPhone ? 'bg-white text-navy shadow-soft' : 'text-muted hover:text-navy'}`}>
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />{name}
    </button>
  );
  return (
    <div className="max-w-[1392px] w-full mx-auto px-6 py-8">
      <button type="button" className={`${link} text-xs`} onClick={onBack}>← Blogs</button>
      <div className="flex flex-wrap items-start gap-4 mt-3">
        <div className="flex-1 min-w-72">
          <p className="text-xs font-semibold text-orange">Step {BLOG_STAGES[blog.stage].step + 1} · {inReview ? 'Your review' : stageLabel({ ...blog, post })}</p>
          <h1 className="mt-1 text-2xl font-bold text-navy wrap-break-word">{title || blog.topic}</h1>
          <p className="text-xs text-muted mt-1 flex flex-wrap gap-x-2">
            {live ? <span>Published {timeAgo(post.publishedAt)}</span> : approved ? <span>Approved by {blog.updated_by_name}, {timeAgo(blog.updated_at)}</span> : blog.sent && <span>Sent by {blog.sent.by_name}, {timeAgo(blog.sent.created_at)}</span>}
            <span>· {wordCount(described.text).toLocaleString('en-IN')} words · {readingTimeOf(described.text)}</span>
            <DocStatus doc={doc} version={blog.version} />
            <SheetProblem doc={doc} />
            <span>· AI cost {rupees(costInr)}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {live && <a className={primaryButton} href={post.address} target="_blank" rel="noreferrer">Open the page</a>}
          {approved && !post?.there && <button type="button" className={secondaryButton} onClick={() => setDialog('take_back')}><CornerUpLeft className="w-3.5 h-3.5" aria-hidden="true" />Take the approval back</button>}
          {approved && post?.there && <a className={secondaryButton} href={post.url} target="_blank" rel="noreferrer">Open in WordPress</a>}
          {wordpress?.ready && <button type="button" className={primaryButton} onClick={() => setDialog('publish')}>Publish</button>}
          {inReview && (
            <>
              <button type="button" className={secondaryButton} onClick={onEdit}>Edit</button>
              <button type="button" className={secondaryButton} onClick={() => setDialog('send_back')}><CornerUpLeft className="w-3.5 h-3.5" aria-hidden="true" />Send back with a note</button>
              <button type="button" className={primaryButton} disabled={!!doc?.changed} onClick={() => setDialog('approve')}><Check className="w-3.5 h-3.5" aria-hidden="true" />Approve</button>
            </>
          )}
        </div>
      </div>
      <StageBar stage={blog.stage} />
      {doc?.changed && <DocChanged changed={doc.changed} onCompare={() => setDialog('drive_version')} onPull={inReview ? pullOrCompare : null} otherwise={post?.there ? 'make the same change in WordPress, too.' : 'take the approval back first, then pull that version in.'} />}

      <div className="grid lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_380px] gap-6 items-start">
        <div className={`${card} min-w-0 overflow-hidden`}>
          <div className="flex flex-wrap items-center gap-3 px-5 py-3 border-b border-border bg-off">
            <p className="flex-1 min-w-40 text-xs font-semibold text-muted">{post?.there ? 'As it was approved. What changed in WordPress since then isn\'t shown here.' : 'Preview: how it reads on degreebaba.com'}</p>
            <div className="inline-flex gap-1 p-1 rounded-xl bg-border/60">{view(false, 'Desktop', Monitor)}{view(true, 'Phone', Smartphone)}</div>
          </div>
          <div className={phone ? 'bg-off py-6 px-3' : ''}>
            <div className={`blog-preview ${phone ? 'blog-phone w-[375px] max-w-full mx-auto bg-white border border-border-strong rounded-2xl overflow-hidden' : 'max-w-3xl mx-auto'}`}>
              <ArticleTop title={title || blog.topic} summary={summary} readingTime={readingTimeOf(described.text)} updatedAt={blog.updated_at} phone={phone} />
              <EditorContent editor={editor} />
              <Faq faq={faq} phone={phone} />
            </div>
          </div>
        </div>
        <div className="space-y-4 min-w-0">
          {!inReview && <InWordPress line={wordpress} post={post} />}
          <Checks rows={rows} onEdit={inReview ? onEdit : null} />
          {blog.sent && <SentWith sent={blog.sent} notes={blog.notes} />}
          {!live && <WhatHappens blog={blog} line={wordpress} there={!!post?.there} />}
        </div>
      </div>

      {dialog === 'drive_version' && (
        <CompareDialog
          what="the Google Doc" load={loadDriveVersion} here={{ title, faq, slug, seo_title, meta_description, summary, body: blog.body }} schema={editor.schema}
          warning={newerHere && <><strong>This blog may also have newer changes that never reached the Google Doc.</strong> Pulling the Drive version replaces them. Copy what you need first.</>}
          onUse={inReview ? pullDoc : null} useLabel="Pull Drive version" myText={[title, editor.getText()].join('\n\n')} onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'approve' && (
        <NoteDialog
          title="Approve this blog?" hint={`${open.length ? `Not everything is clear. ${open.join('; ')}. ` : 'All checks are clear. '}It then becomes a draft in WordPress. Nothing goes live. Until the draft is there, you can take the approval back.`} confirmLabel={open.length ? 'Approve anyway' : 'Approve'}
          onConfirm={() => act(dialog)} onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'publish' && <PublishDialog blog={{ id: blog.id, name: title || blog.topic }} onClose={nowLive => { setDialog(null); if (nowLive) onReload(); else refreshFiles(false); }} />}
      {dialog === 'take_back' && (
        <NoteDialog
          title="Take the approval back?" hint="The blog goes back to your review. You can then change it there, or send it back." confirmLabel="Take it back"
          onConfirm={() => act(dialog)} onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'send_back' && (
        <NoteDialog
          title="Send back to the Senior?" hint="The Senior gets a notification with your note." noteLabel="What should change?" required confirmLabel="Send back"
          onConfirm={note => act(dialog, note)} onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
