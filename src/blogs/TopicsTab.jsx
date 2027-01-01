import { useState } from 'react';
import { Plus } from 'lucide-react';
import { INTENTS } from '../config/topics';
import { useToast } from '../context/ToastContext';
import { findTopics, listTopics } from '../services/blogsClient';
import { useActivePolling, LIST_POLL_INTERVAL_MS } from '../utils/useActivePolling';
import { NEXT_RUN } from './boardRules';
import { NoteDialog } from './parts';
import { TOPIC_TABS, decisionOf, isShown, rankingLine, searchLine, waitingLine } from './topicRules';
import { card, link, primaryButton, secondaryButton, td, th } from './styles';

const VERDICT_LOOK = { worth: 'text-green-success', unsure: 'text-orange', skip: 'text-muted' };
const number = (n) => (n == null ? '–' : n.toLocaleString('en-IN'));

function Decision({ topic, state }) {
  const decision = topic.finished || topic.probability != null ? decisionOf(topic, state.threshold) : null;
  if (!decision) {
    const { text, look } = waitingLine(topic, state);
    return <span className={look ? 'text-danger' : 'text-muted'}>{text}</span>;
  }
  return (
    <>
      <span className={`font-semibold ${VERDICT_LOOK[decision.verdict]}`}>{decision.text}</span>
      <span className="block mt-0.5 text-[11px] text-muted">{topic.taken ? 'We have this page already' : decision.sure ? 'High confidence' : 'Low confidence'}</span>
    </>
  );
}

const Explanation = ({ title, children }) => <div><h3 className="text-xs font-bold text-navy">{title}</h3><p className="mt-1 text-xs text-muted">{children}</p></div>;

// Blogs > Topic suggestions, for Seniors and the Admin: what Content Studio found and what people added, with what's known about
// each topic, the best first.
export function TopicsTab({ onOpen, onAdd }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('all');
  const [asking, setAsking] = useState(false);
  const toast = useToast();

  const refresh = async () => {
    try {
      setData(await listTopics());
      setError('');
    } catch (e) {
      setError(e.message);
    }
  };
  useActivePolling(refresh, LIST_POLL_INTERVAL_MS);

  if (!data) {
    return <div className="max-w-6xl w-full mx-auto px-6 py-8 text-sm">{error ? <p className="text-danger" role="alert">{error}</p> : <p className="text-muted">Loading…</p>}</div>;
  }
  const { on, threshold, search, looksAt: { competitors, seeds, topicsPerSearch, monthly }, priceInr } = data;
  const shown = data.topics.filter(isShown);
  const hidden = data.topics.length - shown.length;
  const inTab = ({ has }) => shown.filter(topic => has(topic, threshold));
  const topics = inTab(TOPIC_TABS.find(t => t.key === tab));
  const line = searchLine(search);
  const nothingToLookAt = !competitors.length && !seeds.length;

  const start = async () => {
    const next = await findTopics();
    setData(now => ({ ...now, search: next }));
    setAsking(false);
    toast.success('Content Studio looks for topics at its next run.');
  };
  const tryAgain = () => start().catch(e => toast.error(e.message));
  return (
    <div className="max-w-6xl w-full mx-auto px-6 py-8">
      <div className="flex flex-wrap items-end gap-4 mb-5">
        <div className="flex-1 min-w-64">
          <h1 className="text-2xl font-bold text-navy">Topic suggestions</h1>
          <p className="text-xs text-muted mt-1" role="status">{line.text}{hidden > 0 && ` · ${hidden} still being checked`}</p>
        </div>
        <button type="button" className={secondaryButton} onClick={() => onAdd(on)}><Plus className="w-3.5 h-3.5" aria-hidden="true" />Add your own topic</button>
        {on && !line.busy && <button type="button" className={primaryButton} disabled={nothingToLookAt} onClick={() => setAsking(true)}>{search ? 'Search again' : 'Find topics now'}</button>}
      </div>

      {error && <p className="mb-4 text-xs text-danger" role="alert">{error}</p>}
      {!on && <p className="mb-5 rounded-xl border border-border bg-white px-4 py-3 text-xs text-navy">Content Studio doesn&apos;t look for topics by itself yet. Topics that you add are listed here without numbers.</p>}
      {on && nothingToLookAt && <p className="mb-5 rounded-xl border border-orange/30 bg-orange-soft px-4 py-3 text-xs text-navy">A search needs something to look at. The Admin adds competitors, or words to look for, in the Settings tab.</p>}
      {on && line.problem && (
        <p role="alert" className="mb-5 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-xs text-navy">
          <strong>{line.problem}</strong> {search.stopped ? <button type="button" className={link} onClick={tryAgain}>Try again</button> : 'It goes on by itself once that\'s solved.'}
        </p>
      )}

      <section className={`${card} overflow-hidden`}>
        <div className="flex flex-wrap items-center gap-2 px-5 py-4">
          {TOPIC_TABS.map(t => (
            <button
              key={t.key} type="button" aria-pressed={tab === t.key} onClick={() => setTab(t.key)}
              className={`px-3 py-1.5 rounded-full text-xs font-bold ${tab === t.key ? 'bg-navy text-white' : 'bg-off text-muted hover:text-navy'}`}
            >
              {t.name} {inTab(t).length}
            </button>
          ))}
          <span className="ml-auto text-[11px] text-muted">Sorted by score</span>
        </div>
        {topics.length === 0 ? (
          <p className="px-5 pb-5 text-xs text-muted">{shown.length ? 'No topics here.' : 'No topic waits for approval.'}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px]">
              <thead>
                <tr>
                  <th className={th}>Topic and primary keyword</th><th className={`${th} text-right`}>Searches a month</th><th className={`${th} text-right`}>Difficulty</th><th className={th}>Intent</th>
                  <th className={th}>Competitors ranking</th><th className={th}>Closest page we have</th><th className={`${th} text-right`}>Score</th><th className={th}>Decision</th><th className={th}><span className="sr-only">Open</span></th>
                </tr>
              </thead>
              <tbody>
                {topics.map(topic => (
                  <tr key={topic.id}>
                    <td className={`${td} min-w-44 max-w-72`}>
                      <button type="button" className="text-left font-semibold text-navy hover:text-orange hover:underline" onClick={() => onOpen(topic.id)}>{topic.topic}</button>
                      {topic.keyword && <p className="mt-0.5 text-[11px] text-muted">{topic.keyword}</p>}
                      {topic.addedBy && <p className="mt-0.5 text-[11px] text-orange">Added by {topic.addedBy}</p>}
                    </td>
                    <td className={`${td} text-right`}>{number(topic.numbers?.volume)}</td>
                    <td className={`${td} text-right`}>{number(topic.numbers?.difficulty)}</td>
                    <td className={td}>{INTENTS[topic.numbers?.intent] || '–'}</td>
                    <td className={`${td} whitespace-nowrap`}>{topic.named == null ? '–' : rankingLine(topic.named, topic.others)}</td>
                    <td className={`${td} max-w-52`}>{topic.closest ? <><span className="line-clamp-2" title={topic.closest.title}>{topic.closest.title}</span><span className="block mt-0.5 text-[11px] text-muted">{topic.closest.overlap}% overlap</span></> : '–'}</td>
                    <td className={`${td} text-right text-sm font-bold`}>{topic.score ?? '–'}</td>
                    <td className={`${td} whitespace-nowrap`}><Decision topic={topic} state={data} /></td>
                    <td className={td}><button type="button" className={secondaryButton} aria-label={`Open ${topic.topic}`} onClick={() => onOpen(topic.id)}>Open</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid md:grid-cols-3 gap-5 mt-6">
        <Explanation title="Where topics come from">
          Keywords that {competitors.length ? competitors.join(', ') : 'other websites'} and other sites rank for on Google{seeds.length ? `, and what people search for around ${seeds.map(seed => `“${seed}”`).join(', ')}` : ''}.
          {on && monthly && search ? ' The search is repeated every month.' : ''}
        </Explanation>
        <Explanation title="How the score works">Searches, difficulty, how many competitors rank, and how well the topic fits our own pages. The overlap says how many telling words it shares with a page&apos;s main keyword.</Explanation>
        <Explanation title="The decision">
          A decision model says how likely the topic is worth writing, and how sure it is. From {threshold}% on it&apos;s “Worth writing”. “Skip” is under 40%, or we already have a page with the same main keyword. You can approve any of them.
        </Explanation>
      </div>

      {asking && (
        <NoteDialog
          title="Look for new topics?" confirmLabel="Start the search" onConfirm={start} onClose={() => setAsking(false)}
          hint={`Content Studio starts ${NEXT_RUN} and suggests up to ${topicsPerSearch} topics. It takes up to an hour and costs at most about ₹${priceInr.toLocaleString('en-IN')}.`}
        />
      )}
    </div>
  );
}
