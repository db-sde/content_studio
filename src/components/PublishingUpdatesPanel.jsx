import { useCallback, useEffect, useState } from 'react';
import { getPublishingUpdatesStatus, startPublishingUpdates } from '../services/publishingUpdatesClient';
import { timeAgo } from '../utils/notificationFormat';
import { useActivePolling } from '../utils/useActivePolling';

const FIELD_LABELS = {
  placement_content: 'placement stats list',
  syllabus_content: 'syllabus paragraph',
  accreditation_paragraph: 'accreditations paragraph'
};
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const STATUS_WORDS = { trash: 'in Trash', draft: 'unpublished', pending: 'pending review', private: 'private', future: 'scheduled' };

// Popover off the user badge (Admin only): applies changes to how pages are published (placement
// stats as a list, the specialization syllabus paragraph, the university accreditations paragraph)
// to pages already live, without re-publishing them - only those fields change, so edits made in
// WordPress since stay.
export const PublishingUpdatesPanel = ({ onClose }) => {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);

  const refresh = useCallback(() => {
    getPublishingUpdatesStatus().then(s => { setStatus(s); setError(''); }).catch(e => setError(e.message));
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useActivePolling(refresh, 3000, { enabled: !!status?.running, immediate: false });

  const start = async () => {
    setStarting(true);
    setError('');
    try {
      setStatus(await startPublishingUpdates());
    } catch (e) {
      setError(e.message);
    } finally {
      setStarting(false);
    }
  };

  const ran = status?.startedAt;
  const running = status?.running;

  return (
    <div className="absolute top-full right-0 mt-2 w-96 bg-white border border-border rounded-xl shadow-premium-hover p-4 text-sm z-50">
      <div className="flex justify-between items-center mb-3">
        <span className="font-bold text-navy">Publishing updates</span>
        <button type="button" onClick={onClose} className="text-muted hover:text-navy" aria-label="Close">✕</button>
      </div>

      <p className="text-xs text-muted mb-3">
        Brings pages already on WordPress up to date with the latest publishing changes: Placement Stats as a list under
        Placement Content, a specialization&apos;s Syllabus Section Paragraph as its Syllabus Content, and a university&apos;s
        Accreditations Paragraph. Only those fields change, so edits made in WordPress since stay. Pages in Trash or
        unpublished are left alone.
      </p>

      {!status && !error && <p className="text-xs text-muted">Checking…</p>}

      {ran && (
        <div className="rounded-lg bg-off px-3 py-2 mb-3 space-y-1">
          <p className="text-xs text-navy">
            {running
              ? <>Checking pages… <span className="font-semibold">{status.done} of {status.total}</span></>
              : <>Last run {timeAgo(status.finishedAt || status.startedAt)}: checked {plural(status.total, 'page', 'pages')}.</>}
          </p>
          <p className="text-xs text-muted">
            Updated {status.updated.length} · already up to date {status.unchanged}
            {status.notLive.length > 0 && ` · not live ${status.notLive.length}`}
            {status.failed.length > 0 && ` · failed ${status.failed.length}`}
          </p>
          {status.notApproved > 0 && (
            <p className="text-[11px] text-muted">
              {plural(status.notApproved, 'page was', 'pages were')} skipped because the draft is reopened for editing - it gets the changes when it&apos;s approved and published again.
            </p>
          )}
        </div>
      )}

      {status?.updated?.length > 0 && (
        <ul className="mb-3 space-y-1 max-h-48 overflow-y-auto">
          {status.updated.map(p => (
            <li key={`${p.pageType}-${p.postId}`} className="text-[11px] text-navy">
              {p.link ? <a href={p.link} target="_blank" rel="noreferrer" className="underline">{p.title}</a> : p.title}
              <span className="text-muted"> - {p.fields.map(f => FIELD_LABELS[f] || f).join(', ')}</span>
            </li>
          ))}
        </ul>
      )}

      {status?.notLive?.length > 0 && !running && (
        <ul className="mb-3 space-y-1 max-h-24 overflow-y-auto">
          {status.notLive.map(p => (
            <li key={`${p.pageType}-${p.postId}`} className="text-[11px] text-muted">
              {p.title}: left alone ({p.pageStatus ? STATUS_WORDS[p.pageStatus] || p.pageStatus : 'deleted in WordPress'})
            </li>
          ))}
        </ul>
      )}

      {status?.failed?.length > 0 && (
        <ul className="mb-3 space-y-1">
          {status.failed.map((p, i) => (
            <li key={`${p.postId || 'run'}-${i}`} className="text-[11px] text-danger">{p.title ? `${p.title}: ` : ''}{p.error}</li>
          ))}
        </ul>
      )}

      <button
        type="button"
        onClick={start}
        disabled={starting || running || !status}
        className="w-full py-1.5 rounded-lg bg-navy text-white text-xs font-semibold hover:bg-navy/90 disabled:opacity-50 transition-colors"
      >
        {starting || running ? 'Applying…' : ran ? 'Apply again' : 'Apply to published pages'}
      </button>

      {error && <p className="text-xs font-semibold text-danger mt-2">{error}</p>}
    </div>
  );
};
