import { useState } from 'react';
import './phone.css';
import { getReviewQueue } from '../services/reviewClient.js';
import { LIST_POLL_INTERVAL_MS, useActivePolling } from '../utils/useActivePolling.js';
import ActivityScreen from './ActivityScreen.jsx';
import PreviewScreen from './PreviewScreen.jsx';
import PublishScreen from './PublishScreen.jsx';
import PublishedScreen from './PublishedScreen.jsx';
import QueueScreen from './QueueScreen.jsx';
import { usePhoneRoute } from './usePhoneRoute.js';

// The Admin's phone version of Content Studio: read a page, approve it or send it back, publish it,
// see what the team did. One page at a time - bulk actions, deleting and editing are on the full site.
export default function PhoneApp({ onOpenFullSite }) {
  const route = usePhoneRoute();
  const [queue, setQueue] = useState(null);
  const [queueError, setQueueError] = useState(null);
  const [queueView, setQueueView] = useState({ tab: 'approve', type: 'all' });
  const [done, setDone] = useState(null);

  const loadQueue = () => getReviewQueue().then(
    ({ items }) => { setQueue({ items, now: Date.now() }); setQueueError(null); },
    e => setQueueError(e)
  );
  // Only the screens that show the queue ask for it; each asks as it opens.
  useActivePolling(loadQueue, LIST_POLL_INTERVAL_MS, { enabled: route.name === 'queue' || route.name === 'published' });
  // Off the list at once, not when the next answer arrives.
  const drop = (id) => setQueue(q => q && { ...q, items: q.items.filter(i => i.id !== id) });

  let screen;
  if (route.name === 'activity') screen = <ActivityScreen onOpenFullSite={onOpenFullSite} />;
  else if (route.name === 'page') screen = <PreviewScreen key={route.id} id={route.id} sendingBack={route.sendingBack} onMoved={drop} />;
  else if (route.name === 'publish') screen = <PublishScreen key={route.id} id={route.id} onPublished={(result) => { setDone(result); drop(result.id); }} />;
  else if (route.name === 'published') screen = <PublishedScreen key={route.id} id={route.id} done={done} queue={queue} />;
  else screen = <QueueScreen queue={queue} error={queueError} onRetry={loadQueue} view={queueView} onView={setQueueView} onOpenFullSite={onOpenFullSite} />;

  return <div className="phone">{screen}</div>;
}
