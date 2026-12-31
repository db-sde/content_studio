import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { getTeamActivity } from '../services/reviewClient.js';
import { SLOW_POLL_INTERVAL_MS, useActivePolling } from '../utils/useActivePolling.js';
import { Avatar, Badge, BottomNav, Loading, PhoneLink, Problem, Tabs } from './parts.jsx';
import AccountButton from './AccountButton.jsx';
import { ACTIVITY_TABS, activityLine, clockTime, groupActivity } from './phoneLogic.js';

function Entry({ item }) {
  const { who, before, title, after, badge, tone } = activityLine(item);
  return (
    <PhoneLink to={item.blogId ? `/blogs/${item.blogId}` : `/pages/${item.draftId}`} className="ph-entry">
      <Avatar name={item.by} />
      <span className="ph-grow">
        <span className="ph-block"><b>{who}</b> {before} <b>{title}</b> {after}</span>
        <span className="ph-row ph-entry-meta"><Badge tone={tone}>{badge}</Badge><span className="ph-small ph-muted">{clockTime(item.at)}</span></span>
        {item.note && <span className="ph-entry-note">{item.note}</span>}
      </span>
    </PhoneLink>
  );
}

// The Micro App's pages of one day, together: opened, each is a link.
function Imports({ items }) {
  const line = <><b>Document Parser</b> imported {items.length === 1 ? <b>{items[0].title}</b> : `${items.length} pages`} from the Micro App</>;
  return (
    <details className="ph-imports">
      <summary className="ph-entry">
        <span className="ph-avatar ph-parser" aria-hidden="true"><Sparkles size={15} /></span>
        <span className="ph-grow">
          <span className="ph-block">{line}</span>
          <span className="ph-row ph-entry-meta"><Badge>{items.length === 1 ? 'New draft' : 'New drafts'}</Badge><span className="ph-small ph-muted">{clockTime(items[0].at)}</span></span>
        </span>
      </summary>
      <ul>{items.map(item => <li key={item.id}><PhoneLink to={`/pages/${item.draftId}`}>{item.title}</PhoneLink></li>)}</ul>
    </details>
  );
}

export default function ActivityScreen({ onOpenFullSite }) {
  const [feed, setFeed] = useState(null);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('all');
  const load = () => getTeamActivity().then(
    ({ activity }) => { setFeed({ items: activity, now: Date.now() }); setError(null); },
    e => setError(e)
  );
  useActivePolling(load, SLOW_POLL_INTERVAL_MS);

  const items = (feed?.items || []).filter(ACTIVITY_TABS.find(t => t.id === tab).keep);
  return (
    <>
      <div className="ph-head">
        <div className="ph-row"><h1 className="ph-grow">Activity</h1><AccountButton onOpenFullSite={onOpenFullSite} /></div>
        <Tabs label="Which activity" options={ACTIVITY_TABS} value={tab} onChange={setTab} />
      </div>
      <main className="ph-body ph-above-nav">
        {error && <Problem error={error} onRetry={load} />}
        {!feed && !error && <Loading />}
        {feed && !items.length && <div className="ph-card ph-empty"><p className="ph-text ph-muted">Nothing here yet.</p></div>}
        {feed && groupActivity(items, feed.now).map(day => (
          <section key={day.label}>
            <h2 className="ph-label ph-day">{day.label}</h2>
            <div className="ph-card ph-entries">
              {day.entries.map(e => (e.imports ? <Imports key={e.id} items={e.imports} /> : <Entry key={e.id} item={e.item} />))}
            </div>
          </section>
        ))}
      </main>
      <BottomNav current="activity" />
    </>
  );
}
