import { useMemo, useState } from 'react';
import { Check, CircleAlert, CircleDashed, ExternalLink, Globe, Image, TriangleAlert, Undo2 } from 'lucide-react';
import { docOf } from '../blogs/blogExtensions.js';
import { describeText } from '../blogs/blogText.js';
import { MOVED, wordpressLine } from '../blogs/boardRules.js';
import { afterApproval, inShort, notClear, reviewChecks } from '../blogs/reviewChecks.js';
import { useChecks } from '../blogs/useCheck.js';
import { readingTimeFor, wordCount } from '../config/summaryPages.js';
import { useToast } from '../context/ToastContext.jsx';
import { getBlog, moveBlog, pullDriveVersion } from '../services/blogsClient.js';
import { Questions } from './FieldValue.jsx';
import { SeoLine } from './PageViews.jsx';
import RichText from './RichText.jsx';
import SendBackSheet from './SendBackSheet.jsx';
import { AskSheet, Avatar, Badge, Loading, PhoneLink, Problem, TopBar } from './parts.jsx';
import { BLOG_QUICK_NOTES, blogStatus, firstName, safeUrl, sendBackTargets, timeAgo } from './phoneLogic.js';
import { useLoad } from './useLoad.js';
import { go, goBack } from './usePhoneRoute.js';

const LOOK = {
  ok: { Icon: Check, tone: 'g', word: 'Fine' },
  look: { Icon: CircleAlert, tone: 'a', word: 'To look at' },
  open: { Icon: CircleDashed, tone: 'n', word: 'Not checked' }
};

function Checks({ rows, about }) {
  const short = inShort(rows);
  const { Icon, tone } = LOOK[short.state];
  return (
    <section className="ph-card ph-checks" aria-label="Checks">
      <div className="ph-filled">
        <span className={`ph-round ph-${tone}`}><Icon size={18} aria-hidden="true" /></span>
        <div className="ph-grow">
          <h2 className="ph-strong">{short.state === 'ok' ? 'All checks clear' : `Checks: ${short.text.toLowerCase()}`}</h2>
          <p className="ph-small ph-muted">{about}</p>
        </div>
      </div>
      <ul>
        {rows.map(({ key, name, value, note, state }) => {
          const { Icon: Mark, tone: rowTone, word } = LOOK[state];
          return (
            <li key={key}>
              <Mark size={16} className={`ph-mark-${rowTone}`} role="img" aria-label={word} />
              <div className="ph-grow">
                <p className="ph-row"><span className="ph-grow">{name}</span><Badge tone={rowTone}>{value}</Badge></p>
                {note && <p className="ph-small ph-muted">{note}</p>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// Below this many words, the text is shown whole at once.
const SHORT = 300;

function Article({ blog, words }) {
  const [whole, setWhole] = useState(words <= SHORT);
  return (
    <article className="ph-card ph-article">
      <p className="ph-small ph-kicker">{readingTimeFor(words)}</p>
      <h2>{blog.title || blog.topic}</h2>
      {blog.summary && <p className="ph-text ph-muted ph-plain">{blog.summary}</p>}
      <p className="ph-no-picture"><Image size={16} aria-hidden="true" />Images are added later in WordPress</p>
      <div className={whole ? undefined : 'ph-fold'}><RichText text={blog.body} /></div>
      {!whole && <button type="button" className="ph-button ph-white ph-wide" onClick={() => setWhole(true)}>Read the full blog</button>}
    </article>
  );
}

function SeoAndFaq({ blog }) {
  const { seo_title, meta_description, slug, faq } = blog;
  return (
    <details className="ph-card ph-more">
      <summary>
        <span className="ph-grow">
          <span className="ph-strong ph-block">SEO title, description and FAQs</span>
          <span className="ph-small ph-muted">{seo_title.length} and {meta_description.length} characters · {faq.length} {faq.length === 1 ? 'FAQ' : 'FAQs'}</span>
        </span>
      </summary>
      <div>
        <SeoLine field={{ key: 'seo_title', value: seo_title }} />
        <SeoLine field={{ key: 'meta_description', value: meta_description }} />
        <h3 className="ph-label ph-gap-top">Web address</h3>
        <p className="ph-text ph-break">{slug || 'None yet'}</p>
        {faq.length > 0 && <h3 className="ph-label ph-gap-top">Frequently asked questions</h3>}
        <Questions rows={faq} />
      </div>
    </details>
  );
}

// Someone changed the Google Doc, which is the master copy. That version can only be pulled in from here when nothing gets
// lost by it: comparing the two needs a bigger screen.
function DocChanged({ blog, at, onPulled }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const { changed, syncedVersion } = blog.doc;
  const approved = blog.stage === 'wp_draft';
  const newerHere = syncedVersion !== blog.version;

  const pull = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await pullDriveVersion(blog.id, { version: blog.version, key: changed.key });
      onPulled();
    } catch (e) {
      setProblem(e);
      setBusy(false);
    }
  };
  return (
    <>
      <div className="ph-notice ph-a">
        <TriangleAlert size={18} aria-hidden="true" />
        <div className="ph-grow">
          <p>
            <b>{changed.by || 'Someone'} edited the Google Doc in Drive</b> {timeAgo(changed.at, at)}. {approved
              ? blog.post?.there ? 'Make the same change in the WordPress draft, too.' : 'Take the approval back first, then pull that version in.'
              : newerHere
                ? 'The blog may also have newer changes here, so compare the two on a computer before you approve it.'
                : 'Drive is the master copy, so pull that version in before you approve.'}
          </p>
          {!approved && !newerHere && <button type="button" className="ph-notice-button" disabled={busy} onClick={pull}>{busy ? 'One moment…' : 'Pull Drive version'}</button>}
        </div>
      </div>
      {problem && <Problem error={problem} />}
    </>
  );
}

function ApproveSheet({ blog, open, onApprove, onClose }) {
  return (
    <AskSheet title="Approve this blog?" about={blog.title} confirmLabel={open.length ? 'Approve anyway' : 'Approve'} onConfirm={onApprove} onClose={onClose}>
      {open.length > 0 && (
        <div className="ph-notice ph-a">
          <TriangleAlert size={18} aria-hidden="true" />
          <div className="ph-grow"><p><b>Not everything is clear</b></p><ul className="ph-bullets">{open.map(line => <li key={line}>{line}</li>)}</ul></div>
        </div>
      )}
      <ol className="ph-steps">
        {afterApproval(blog).map(([name, more]) => <li key={name}><div><p className="ph-strong">{name}</p><p className="ph-small ph-muted">{more}</p></div></li>)}
      </ol>
    </AskSheet>
  );
}

// One blog as it was when it was opened (`at`). `act(action, message)` moves it. `sheet`: the question that's open, if any.
function Review({ blog, at, loading, sheet, note, onNote, act, onPulled }) {
  const checks = useChecks(blog, () => {});
  const doc = useMemo(() => docOf(blog.body), [blog.body]);
  const described = describeText(doc);
  const rows = reviewChecks({ blog, checks, doc, described });
  const here = `/blogs/${blog.id}`;
  const close = () => goBack(here);

  const inReview = blog.stage === 'admin_review';
  const approved = blog.stage === 'wp_draft';
  const inWordPress = !!blog.post?.there;
  const page = blog.stage === 'published' && safeUrl(blog.post?.address);
  const mine = inReview || approved;
  const docChanged = mine && !!blog.doc?.changed;
  const wordpress = wordpressLine({ ...blog, doc_changed: docChanged, doc_problem: blog.doc?.problem });
  // The note it came with. Once it has gone back: the newest one, which says why.
  const message = mine ? blog.sent : blog.notes[0];
  const about = approved ? `Approved by ${firstName(blog.updated_by_name)}, ${timeAgo(blog.updated_at, at)}`
    : blog.sent && `Sent by ${firstName(blog.sent.by_name)}, ${timeAgo(blog.sent.created_at, at)}`;

  return (
    <>
      <main className="ph-body ph-above-bar">
        {docChanged && <DocChanged blog={blog} at={at} onPulled={onPulled} />}
        {mine && <Checks rows={rows} about={about} />}
        {message?.message && (
          <div className="ph-message">
            <Avatar name={message.by_name} size={30} />
            <div>
              <p><b>{firstName(message.by_name)}</b> <span className="ph-small ph-muted">· {timeAgo(message.created_at, at)}</span></p>
              <p className="ph-plain">{message.message}</p>
            </div>
          </div>
        )}
        <Article blog={blog} words={wordCount(described.text)} />
        <SeoAndFaq blog={blog} />
      </main>
      <div className="ph-bar">
        {inReview && (
          <div className="ph-bar-buttons">
            <button type="button" className="ph-button ph-white" disabled={loading} onClick={() => go(`${here}/send-back`, { keepScroll: true })}><Undo2 size={18} aria-hidden="true" />Send back</button>
            <button type="button" className="ph-button ph-orange ph-main" disabled={loading || docChanged} onClick={() => go(`${here}/approve`, { keepScroll: true })}><Check size={18} aria-hidden="true" />Approve</button>
          </div>
        )}
        {approved && !inWordPress && <button type="button" className="ph-button ph-white ph-wide" disabled={loading} onClick={() => go(`${here}/take-back`, { keepScroll: true })}><Undo2 size={18} aria-hidden="true" />Take the approval back</button>}
        {approved && inWordPress && <PhoneLink to={`${here}/publish`} className={`ph-button ph-wide ${wordpress.ready ? 'ph-orange' : 'ph-white'}`}>{wordpress.ready ? <><Globe size={18} aria-hidden="true" />Go to Publish</> : 'See its WordPress draft'}</PhoneLink>}
        {page && <a className="ph-button ph-white ph-wide" href={page} target="_blank" rel="noopener noreferrer"><ExternalLink size={18} aria-hidden="true" />Open the page</a>}
        <p className="ph-small ph-muted ph-centred">{inReview && docChanged ? 'It can be approved once the Google Doc\'s version is in.' : wordpress?.text || blogStatus(blog.stage).note}</p>
      </div>
      {inReview && !docChanged && sheet === 'approve' && <ApproveSheet blog={blog} open={notClear(rows)} onApprove={() => act('approve')} onClose={close} />}
      {approved && !inWordPress && sheet === 'take-back' && (
        <AskSheet title="Take the approval back?" about={blog.title} confirmLabel="Take it back" onConfirm={() => act('take_back')} onClose={close}>
          <p className="ph-text ph-gap-top">The blog goes back to your review. You can then change it on a computer, or send it back.</p>
        </AskSheet>
      )}
      {inReview && sheet === 'send-back' && (
        <SendBackSheet about={`${blog.title} · Blog`} shownOn="the blog" targets={sendBackTargets({ reviewer: blog.senior_name }).slice(0, 1)} quickNotes={BLOG_QUICK_NOTES} needsNote
          draft={{ to: 'senior', note }} onDraft={draft => onNote(draft.note)} onSend={(_, message) => act('send_back', message)} onClose={close} />
      )}
    </>
  );
}

// `onMoved(id)`: the blog has left the list it was in.
export default function BlogReviewScreen({ id, sheet, onMoved }) {
  const toast = useToast();
  const { data: blog, at, error, loading, reload } = useLoad(getBlog, id);
  // Kept here, so closing the sheet to look something up, or a newer version of the blog, doesn't lose what was typed.
  const [note, setNote] = useState('');
  const status = blog && blogStatus(blog.stage);

  const act = async (action, message) => {
    try {
      await moveBlog(id, { action, version: blog.version, message });
    } catch (e) {
      if (!['changed_elsewhere', 'doc_changed', 'in_wordpress'].includes(e.code)) throw e;
      toast.error(e.code === 'changed_elsewhere' ? `${e.message} This is the newest version.` : e.message);
      goBack(`/blogs/${id}`);
      reload();
      return;
    }
    onMoved(id);
    toast.success(MOVED[action]);
    if (action === 'take_back') {
      goBack(`/blogs/${id}`);
      reload();
    } else go('/blogs', { replace: true });
  };

  return (
    <>
      <TopBar title="Review blog" back="/blogs">{status && <Badge tone={status.tone}>{status.label}</Badge>}</TopBar>
      {(error || !blog) && <main className="ph-body">{error ? <Problem error={error} onRetry={reload} /> : <Loading />}</main>}
      {blog && (
        <Review key={at} blog={blog} at={at} loading={loading} sheet={sheet} note={note} onNote={setNote} act={act}
          onPulled={() => { toast.success(MOVED.pull); reload(); }} />
      )}
    </>
  );
}
