import { useState } from 'react';
import { listOf, mayDo, mayEditBlog, missingIn } from '../config/blogs';
import { asSearch } from '../config/topics';
import { useToast } from '../context/ToastContext';
import { checkTopic } from '../services/blogsClient';
import { NEXT_RUN } from './boardRules';
import { ChangedElsewhere, KeywordList, NoteDialog, SaveStatus, StageBar } from './parts';
import { card, input, label, link, primaryButton, secondaryButton } from './styles';
import { AnglePicker, ClosestPages, CompetitorsCard, DecisionCard, GoogleCard, KeywordNumbers, TopicChecking } from './TopicResearch';
import { useBlogSaver } from './useBlogSaver';
import { useTopicChecks } from './useTopicChecks';
import { WriterDialog } from './WriterDialog';

const STEP_LINE = {
  topic_suggested: 'Step 1 · A Senior or the Admin approves',
  topic_approved: 'Step 2 · Ready to be written',
  rejected: 'Rejected'
};

// A blog that's still a topic: what to write about, its keywords and the angle, and what Content Studio found out about it. While it's
// being looked into, the page only shows how far that is: its keywords are filled in by that.
export function TopicPage({ blog, role, onBack, onMoved, onReload }) {
  const [fields, setFields] = useState(() => ({ topic: blog.topic, reason: blog.reason, angle: blog.angle, keywords: blog.keywords }));
  const { saver, state, move, check } = useBlogSaver(blog, fields);
  const { on, here, threshold, competitors, checkPriceInr, research, show } = useTopicChecks(blog, { onFinished: onReload, isUnsaved: () => saver.isUnsaved() });
  const [rejecting, setRejecting] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const set = (patch) => { setFields(now => ({ ...now, ...patch })); saver.change(patch); };
  const save = () => { saver.save().catch(() => {}); };
  const click = async (action) => {
    setBusy(true);
    try {
      onMoved(await move(action), action);
    } catch (e) {
      toast.error(e.message);
      setBusy(false);
    }
  };

  const look = async (fresh) => {
    setBusy(true);
    try {
      const now = await check(id => checkTopic(id, { fresh }));
      if (now.research?.finishedAt) onReload();
      else show(now);
    } catch (e) {
      toast.error(e.message);
    }
    setBusy(false);
  };

  const undecided = blog.stage === 'topic_suggested';
  const checking = undecided && research && !research.finishedAt;
  const steps = research?.finishedAt ? research.steps : null;
  const primary = fields.keywords.find(k => k.role === 'primary')?.keyword.trim() || '';
  const otherKeyword = steps && undecided && primary && asSearch(primary) !== asSearch(research.keyword);
  const disabled = !mayEditBlog(role, blog.stage) || state.status === 'conflict';
  const angleBox = (
    <div>
      <label className={label} htmlFor="blog-angle">{steps?.angles.angles.length ? 'The angle in your words' : 'Angle'}</label>
      <textarea id="blog-angle" rows={4} maxLength={1000} value={fields.angle} disabled={disabled} onChange={e => set({ angle: e.target.value })} placeholder="A step-by-step guide for government staff, from getting permission to how the degree counts for promotion." className={input} />
      <p className="text-[11px] text-muted mt-1">{steps?.angles.angles.length ? 'Pick one above, then change it as you like. The draft follows it.' : 'What this blog says that others don\'t, and who it is for.'}</p>
    </div>
  );
  const missing = missingIn(fields, 'approve_topic');
  return (
    <div className="max-w-6xl w-full mx-auto px-6 py-8">
      <button type="button" className={`${link} text-xs`} onClick={onBack}>← Blogs</button>
      <div className="flex flex-wrap items-start gap-4 mt-3">
        <div className="flex-1 min-w-64">
          <p className="text-xs font-semibold text-orange">{blog.stage === 'topic_approved' && blog.autoDrafts ? 'Step 2 · Content Studio writes the draft' : STEP_LINE[blog.stage]}</p>
          <h1 className="text-2xl font-bold text-navy mt-1">{fields.topic || blog.topic}</h1>
          <p className="text-xs text-muted mt-1.5 flex flex-wrap gap-x-2"><span>{research?.found ? `Found in the search of ${new Date(research.found).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : `Added by ${blog.created_by_name}`}</span>{!disabled && !research?.running && <SaveStatus state={state} onSave={save} />}</p>
        </div>
        {mayDo('reject_topic', role, blog.stage) && !research?.running && (
          <div className="flex gap-2">
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => setRejecting(true)}>Reject topic</button>
            <button type="button" className={primaryButton} disabled={busy || missing.length > 0} onClick={() => (blog.autoDrafts ? setChoosing(true) : click('approve_topic'))}>Approve topic and angle</button>
          </div>
        )}
        {mayDo('start_writing', role, blog.stage) && (
          <button type="button" className={blog.autoDrafts ? secondaryButton : primaryButton} disabled={busy} onClick={() => click('start_writing')}>Write it myself</button>
        )}
      </div>
      <StageBar stage={blog.stage} />

      {state.status === 'conflict' && <ChangedElsewhere message={state.message} onReload={onReload} />}
      {blog.stage === 'rejected' && <p className="mb-5 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-xs text-navy"><strong>Rejected by {blog.updated_by_name}.</strong> {blog.rejection_reason}</p>}
      {checking && <TopicChecking research={research} threshold={threshold} here={here} busy={busy} onTryAgain={() => look(false)} />}
      {on && undecided && !research && (
        <div className="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-white px-4 py-3 text-xs text-navy">
          <p className="flex-1 min-w-64">This topic hasn&apos;t been checked yet: how often it&apos;s searched for, who ranks for it, and whether we have a page like it. That costs about ₹{checkPriceInr}.</p>
          <button type="button" className={secondaryButton} disabled={busy} onClick={() => look(true)}>{busy ? 'One moment…' : 'Check this topic'}</button>
        </div>
      )}
      {otherKeyword && (
        <div className="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-orange/30 bg-orange-soft px-4 py-3 text-xs text-navy">
          <p className="flex-1 min-w-64">What you see below is for the keyword “{research.keyword}”. Checking the new one costs about ₹{checkPriceInr}.</p>
          {on && <button type="button" className={secondaryButton} disabled={busy} onClick={() => look(true)}>{busy ? 'One moment…' : 'Check again'}</button>}
        </div>
      )}
      {undecided && !research?.running && missing.length > 0 && <p className="mb-5 text-xs text-muted">Before you can approve it, add {listOf(missing)}.</p>}
      {blog.stage === 'topic_approved' && (
        <p className="mb-5 text-xs text-muted">
          {blog.autoDrafts
            ? <>Content Studio starts on the draft at its next run, {NEXT_RUN}. If you&apos;d rather write this one yourself, click &quot;Write it myself&quot; before that.</>
            : 'Content Studio doesn\'t write drafts by itself at the moment, so a person writes this one.'}
        </p>
      )}

      {!(checking && research.running) && (
        <div className="grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-6 items-start">
          <div className="space-y-6">
            <section className={`${card} p-5`}>
              <h2 className="text-sm font-bold text-navy mb-1">Keywords</h2>
              <p className="text-xs text-muted mb-4">One primary keyword, then the ones that support it.{steps && ' The numbers are for India, a month.'}</p>
              <KeywordList keywords={fields.keywords} disabled={disabled} onChange={keywords => set({ keywords })}>
                {steps && (k => <KeywordNumbers keyword={k.keyword} keywords={steps.keywords} />)}
              </KeywordList>
            </section>
            {steps && <GoogleCard steps={steps} keyword={research.keyword} />}
            {steps && (
              <section className={`${card} p-5 space-y-5`}>
                <h2 className="text-sm font-bold text-navy">{steps.angles.angles.length ? 'Pick one of the angles' : 'Angle'}</h2>
                {steps.angles.angles.length
                  ? <AnglePicker angles={steps.angles.angles} angle={fields.angle} disabled={disabled} onPick={angle => set({ angle })} />
                  : <p className="text-xs text-muted">A topic marked Skip gets no angles. To have it written all the same, write one yourself.</p>}
                {angleBox}
              </section>
            )}
          </div>
          <div className="space-y-6">
            {steps && <DecisionCard steps={steps} threshold={threshold} />}
            <section className={`${card} p-5 space-y-5`}>
              <div>
                <label className={label} htmlFor="blog-topic">Topic</label>
                <input id="blog-topic" maxLength={200} value={fields.topic} disabled={disabled} onChange={e => set({ topic: e.target.value })} className={input} />
              </div>
              {!steps && angleBox}
              <div>
                <label className={label} htmlFor="blog-reason">Why this topic <span className="font-normal text-muted">(optional)</span></label>
                <textarea id="blog-reason" rows={3} maxLength={1000} value={fields.reason} disabled={disabled} onChange={e => set({ reason: e.target.value })} className={input} />
              </div>
            </section>
            {steps && <ClosestPages pages={steps.pages} />}
            {steps && <CompetitorsCard google={steps.google} named={competitors} mayAdd={role === 'admin'} />}
          </div>
        </div>
      )}

      {choosing && (
        <WriterDialog
          topic={fields.topic || blog.topic} priceInr={blog.draftPriceInr}
          onChoose={async action => onMoved(await move(action), action)} onClose={() => setChoosing(false)}
        />
      )}
      {rejecting && (
        <NoteDialog
          title="Reject this topic?" hint="It stays in the list of rejected topics, with your reason." noteLabel="Why?" required confirmLabel="Reject topic" danger
          onConfirm={async note => onMoved(await move('reject_topic', note), 'reject_topic')} onClose={() => setRejecting(false)}
        />
      )}
    </div>
  );
}
