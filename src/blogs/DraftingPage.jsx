import { useState } from 'react';
import { mayDo } from '../config/blogs';
import { useToast } from '../context/ToastContext';
import { getDrafting, moveBlog, tryDraftingAgain } from '../services/blogsClient';
import { timeAgo } from '../utils/notificationFormat';
import { useActivePolling, LIST_POLL_INTERVAL_MS } from '../utils/useActivePolling';
import { draftingLine } from './boardRules';
import { BriefCard } from './Brief';
import { KeywordList, Notes, StageBar } from './parts';
import { card, link, primaryButton, secondaryButton } from './styles';

// A blog that Content Studio is writing or checking: how far it is, and what to do when it can't go on, or when its drafts
// were switched off in the meantime.
export function DraftingPage({ blog, role, onBack, onMoved, onReload }) {
  const [drafting, setDrafting] = useState(blog.drafting);
  const [brief, setBrief] = useState(blog.brief);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  // Once it's at another stage, the whole blog is loaded again.
  const refresh = async () => {
    let now;
    try {
      now = await getDrafting(blog.id);
    } catch {
      return; // asked again in a moment
    }
    if (now.drafting?.stage !== blog.stage) {
      onReload();
      return;
    }
    setDrafting(now.drafting);
    setBrief(now.brief);
  };
  useActivePolling(refresh, LIST_POLL_INTERVAL_MS, { immediate: false });

  const click = async (doIt) => {
    setBusy(true);
    try {
      await doIt();
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };
  const tryAgain = () => click(async () => setDrafting(await tryDraftingAgain(blog.id)));
  const takeOver = () => click(async () => onMoved(await moveBlog(blog.id, { action: 'take_over', version: blog.version }), 'take_over'));

  const { autoDrafts } = blog;
  const switchedOff = !autoDrafts && !drafting?.doing; // a run that's still under way goes on
  const problem = autoDrafts && drafting?.problem;
  const waitsForPerson = switchedOff || problem;
  const { before } = blog;
  return (
    <div className="max-w-6xl w-full mx-auto px-6 py-8">
      <button type="button" className={`${link} text-xs`} onClick={onBack}>← Blogs</button>
      <p className="text-xs font-semibold text-orange mt-3">Step 2 · {switchedOff ? 'Ready to be written' : `Content Studio ${blog.stage === 'checks' ? 'checks' : 'writes'} the draft`}</p>
      <h1 className="text-2xl font-bold text-navy mt-1">{blog.title || blog.topic}</h1>
      <StageBar stage={blog.stage} />
      <Notes notes={blog.notes} />

      <section role={problem ? 'alert' : 'status'} className={`flex flex-wrap items-center gap-3 my-4 rounded-xl border px-4 py-3 text-xs text-navy ${problem ? 'border-danger/30 bg-danger-soft' : 'border-border bg-white'}`}>
        <p className="flex-1 min-w-64">
          <strong>{switchedOff ? 'Content Studio doesn\'t write drafts by itself at the moment, so a person goes on with this one.' : draftingLine(drafting)}</strong>
          {!waitsForPerson && ' You don\'t have to wait here. The blog shows up under "Waiting on you" when the draft is ready.'}
        </p>
        {waitsForPerson && mayDo('take_over', role, blog.stage) && (
          <>
            <button type="button" className={autoDrafts ? secondaryButton : primaryButton} disabled={busy} onClick={takeOver}>Write it myself</button>
            {autoDrafts && <button type="button" className={primaryButton} disabled={busy} onClick={tryAgain}>Try again</button>}
          </>
        )}
      </section>

      {before && (
        <p className="my-4 rounded-xl border border-orange/30 bg-orange-soft px-4 py-3 text-xs text-navy whitespace-pre-line">
          <strong>{before.by} wants it written again</strong><span className="text-muted"> · {timeAgo(before.at)}</span><br />
          {before.note}
        </p>
      )}

      <div className="grid lg:grid-cols-2 gap-6 items-start">
        <section className={`${card} p-5`}>
          <h2 className="text-sm font-bold text-navy mb-4">Keywords</h2>
          <KeywordList keywords={blog.keywords} disabled />
        </section>
        <section className={`${card} p-5 text-sm text-navy`}>
          <h2 className="text-sm font-bold text-navy mb-2">Angle</h2>
          <p className="whitespace-pre-line">{blog.angle}</p>
        </section>
      </div>
      {brief && <BriefCard brief={brief} />}
    </div>
  );
}
