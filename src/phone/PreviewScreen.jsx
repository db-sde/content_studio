import { useState } from 'react';
import { Check, CircleAlert, Globe, Undo2 } from 'lucide-react';
import { approveDraft, revertToIntern, revertToSenior } from '../services/draftsClient.js';
import { getReviewPage } from '../services/reviewClient.js';
import { useToast } from '../context/ToastContext.jsx';
import { Avatar, Badge, Loading, Problem, Tabs, TopBar } from './parts.jsx';
import { AsThePage, FieldByField } from './PageViews.jsx';
import SendBackSheet from './SendBackSheet.jsx';
import { QUICK_NOTES, firstName, pageTypeOf, sendBackTargets, timeAgo } from './phoneLogic.js';
import { useLoad } from './useLoad.js';
import { go, goBack } from './usePhoneRoute.js';

const STATUS = {
  admin_review: { label: 'Your review', tone: 'b' },
  approved: { label: 'Approved', tone: 'g' },
  senior_review: { label: 'With the Senior', tone: 'n', note: 'This page is with the Senior now. It comes back here when they send it to you.' },
  intern_editing: { label: 'With the interns', tone: 'n', note: 'This page is with the interns now. It comes back here once the Senior has checked it.' },
  generating: { label: 'Being written', tone: 'n', note: 'The AI is writing this page right now.' }
};
const ROLES = { senior: 'Senior', admin: 'Admin', intern: 'Intern' };

function Filled({ page, writer, reviewer }) {
  const complete = page.missing.length === 0;
  return (
    <div className="ph-card ph-filled">
      <span className={`ph-round ph-${complete ? 'g' : 'r'}`}>{complete ? <Check size={18} aria-hidden="true" /> : <CircleAlert size={18} aria-hidden="true" />}</span>
      <div className="ph-grow">
        <p className="ph-strong">{page.filled} of {page.required} required fields filled</p>
        {!complete && <p className="ph-small ph-over">Still to fill: {page.missing.join(', ')}</p>}
        <p className="ph-small ph-muted">{writer ? `Written by ${firstName(writer)}` : 'From the Micro App'}{reviewer && `, reviewed by ${firstName(reviewer)}`}</p>
      </div>
    </div>
  );
}

// `onMoved(id)`: the page has left the queue it was in.
export default function PreviewScreen({ id, sendingBack, onMoved }) {
  const toast = useToast();
  const { data, at, error, loading, reload } = useLoad(getReviewPage, id);
  const [view, setView] = useState('page');
  const [sendBack, setSendBack] = useState({ to: 'senior', note: '' });
  const [approving, setApproving] = useState(false);
  const [problem, setProblem] = useState(null);

  const status = STATUS[data?.page.status];
  const inReview = data?.page.status === 'admin_review';

  const approve = async () => {
    setApproving(true);
    setProblem(null);
    try {
      await approveDraft(id);
      onMoved(id);
      go(`/publish/${id}`, { replace: true });
    } catch (e) {
      // Someone may have moved the page meanwhile: show it as it is now.
      setProblem(e);
      setApproving(false);
      reload();
    }
  };

  const sendItBack = async (target, note) => {
    await (target.id === 'senior' ? revertToSenior : revertToIntern)(id, note);
    onMoved(id);
    toast.success(`Sent back to ${target.button}.`);
    go('/pages', { replace: true });
  };

  return (
    <>
      <TopBar title={data?.page.title || 'Page'}>{status && <Badge tone={status.tone}>{status.label}</Badge>}</TopBar>
      <main className="ph-body ph-above-bar">
        {error && <Problem error={error} onRetry={reload} />}
        {!data && loading && <Loading />}
        {data && (
          <>
            <Tabs label="How to show the page" value={view} onChange={setView} options={[{ id: 'page', label: 'As the page' }, { id: 'fields', label: 'Field by field' }]} />
            <Filled page={data.page} writer={data.writer} reviewer={data.reviewer} />
            {data.note && (
              <div className="ph-message">
                <Avatar name={data.note.by} size={30} />
                <div>
                  <p><b>{firstName(data.note.by)}</b> <span className="ph-small ph-muted">· {ROLES[data.note.role] || 'Team'} · {timeAgo(data.note.at, at)}</span></p>
                  <p className="ph-plain">{data.note.message}</p>
                </div>
              </div>
            )}
            {view === 'page' ? <AsThePage page={data.page} /> : <FieldByField page={data.page} />}
          </>
        )}
      </main>
      {data && (
        <div className="ph-bar">
          {problem && <Problem error={problem} />}
          {inReview && (
            <div className="ph-bar-buttons">
              <button type="button" className="ph-button ph-white" disabled={approving} onClick={() => go(`/pages/${id}/send-back`, { keepScroll: true })}><Undo2 size={18} aria-hidden="true" />Send back</button>
              <button type="button" className="ph-button ph-orange ph-main" disabled={approving || loading || data.page.missing.length > 0} onClick={approve}><Check size={18} aria-hidden="true" />{approving ? 'Approving…' : 'Approve'}</button>
            </div>
          )}
          {data.page.status === 'approved' && <button type="button" className="ph-button ph-orange ph-wide" onClick={() => go(`/publish/${id}`, { replace: true })}><Globe size={18} aria-hidden="true" />Go to publish</button>}
          {status?.note && <p className="ph-text ph-muted ph-centred">{status.note}</p>}
          {inReview && data.page.missing.length > 0 && <p className="ph-small ph-muted ph-centred">It can be approved once every required field is filled.</p>}
        </div>
      )}
      {data && inReview && sendingBack && (
        <SendBackSheet about={`${data.page.title} · ${pageTypeOf(data.page.pageType).noun}`} shownOn="the draft" targets={sendBackTargets(data)} quickNotes={QUICK_NOTES}
          draft={sendBack} onDraft={setSendBack} onSend={sendItBack} onClose={() => goBack(`/pages/${id}`)} />
      )}
    </>
  );
}
