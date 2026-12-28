import { Check, ChevronRight, ExternalLink } from 'lucide-react';
import { getReviewPage } from '../services/reviewClient.js';
import { Loading, PhoneLink, Problem, TopBar, TypeBadge } from './parts.jsx';
import { firstName, notSentLine, pathOfItem, safeUrl, timeAgo, toApprove, toPublish } from './phoneLogic.js';
import { useLoad } from './useLoad.js';
import { go } from './usePhoneRoute.js';

function Next({ id, queue }) {
  const items = (queue?.items || []).filter(i => i.id !== id);
  const next = toApprove(items)[0] || toPublish(items)[0];
  return (
    <>
      {next && (
        <>
          <PhoneLink to={pathOfItem(next)} replace className="ph-card ph-padded ph-next">
            <span className="ph-label ph-block">Next in your queue</span>
            <span className="ph-row">
              <span className="ph-grow">
                <TypeBadge type={next.pageType} />
                <span className="ph-card-title">{next.title}</span>
                <span className="ph-small ph-muted">{next.sentBy ? `Sent by ${firstName(next.sentBy)} · ` : ''}{timeAgo(next.sentAt, queue.now)}</span>
              </span>
              <ChevronRight size={18} className="ph-faint" aria-hidden="true" />
            </span>
          </PhoneLink>
          <PhoneLink to={pathOfItem(next)} replace className="ph-button ph-orange ph-wide">{next.status === 'approved' ? 'Publish next page' : 'Review next page'}</PhoneLink>
        </>
      )}
      <button type="button" className={`ph-button ph-wide ${next ? 'ph-plain' : 'ph-white'}`} onClick={() => go('/pages', { replace: true })}>Back to the queue{queue ? ` (${items.length} left)` : ''}</button>
    </>
  );
}

// Things that were left out, or that need a hand on WordPress. The page is live without them.
function LeftOut({ result }) {
  const { skipped = [], imageWarnings = [], chatbot } = result;
  const chatbotNote = chatbot?.status === 'skipped' && chatbot.reason && !/only takes/.test(chatbot.reason) ? `Not sent to the chatbot: ${chatbot.reason}` : null;
  const lines = [...imageWarnings.map(w => `${notSentLine(w)}. Publish again to retry.`), ...skipped.map(notSentLine), chatbotNote].filter(Boolean);
  if (!lines.length) return null;
  return (
    <details className="ph-card ph-left-out" open={imageWarnings.length > 0}>
      <summary>{lines.length} {lines.length === 1 ? 'thing wasn\'t' : 'things weren\'t'} sent</summary>
      <ul className="ph-bullets">{lines.map(line => <li key={line}>{line}</li>)}</ul>
    </details>
  );
}

function Live({ done, queue }) {
  const href = safeUrl(done.url);
  const where = done.staging === undefined ? 'WordPress' : done.staging ? 'staging' : 'the live site';
  return (
    <main className="ph-body ph-published">
      <span className="ph-big-tick"><Check size={36} aria-hidden="true" /></span>
      <h2 className="ph-published-title">{done.title} is live</h2>
      <p className="ph-text ph-muted">{done.updated ? 'Updated' : 'Published'} on {where}. The link is saved on the draft and in Activity.</p>
      {href && <a className="ph-button ph-white" href={href} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} aria-hidden="true" />Open the page</a>}
      {done.result && <LeftOut result={done.result} />}
      <Next id={done.id} queue={queue} />
    </main>
  );
}

// Reached again after a reload: what happened is on the draft.
function LiveFromDraft({ id, queue }) {
  const { data, error, loading, reload } = useLoad(getReviewPage, id);
  if (loading) return <main className="ph-body"><Loading /></main>;
  if (error) return <main className="ph-body"><Problem error={error} onRetry={reload} /></main>;
  if (!data.published) return <main className="ph-body"><div className="ph-notice ph-a"><p>This page hasn't been published yet.</p></div><Next id={null} queue={queue} /></main>;
  return <Live done={{ id, title: data.page.title, url: data.published.url }} queue={queue} />;
}

export default function PublishedScreen({ id, done, queue }) {
  return (
    <>
      <TopBar title="Published" />
      {done?.id === id ? <Live done={done} queue={queue} /> : <LiveFromDraft id={id} queue={queue} />}
    </>
  );
}
