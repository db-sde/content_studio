import { useState } from 'react';
import './phone.css';
import { getBlogsToReview, getReviewQueue } from '../services/reviewClient.js';
import { LIST_POLL_INTERVAL_MS, useActivePolling } from '../utils/useActivePolling.js';
import ActivityScreen from './ActivityScreen.jsx';
import BlogPublishScreen from './BlogPublishScreen.jsx';
import BlogReviewScreen from './BlogReviewScreen.jsx';
import BlogsScreen from './BlogsScreen.jsx';
import PreviewScreen from './PreviewScreen.jsx';
import PublishScreen from './PublishScreen.jsx';
import PublishedScreen from './PublishedScreen.jsx';
import QueueScreen from './QueueScreen.jsx';
import { usePhoneRoute } from './usePhoneRoute.js';

// What waits for the Admin: { list: { items, now }, error, reload, drop }. Only the screens that show it ask for it
// (`enabled`); each asks as it opens.
function useWaiting(load, enabled) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const reload = () => load().then(
    ({ items }) => { setList({ items, now: Date.now() }); setError(null); },
    e => setError(e)
  );
  useActivePolling(reload, LIST_POLL_INTERVAL_MS, { enabled });
  // Off the list at once, not when the next answer arrives.
  const drop = (id) => setList(l => l && { ...l, items: l.items.filter(i => i.id !== id) });
  return { list, error, reload, drop };
}

// The Admin's phone version of Content Studio: read a page or a blog, approve it or send it back, publish it, see what the
// team did. One at a time - bulk actions, deleting and editing are on the full site.
export default function PhoneApp({ onOpenFullSite }) {
  const route = usePhoneRoute();
  const pages = useWaiting(getReviewQueue, route.name === 'queue' || route.name === 'published');
  const blogs = useWaiting(getBlogsToReview, route.name === 'blogs');
  const [queueView, setQueueView] = useState({ tab: 'approve', type: 'all' });
  const [blogsTab, setBlogsTab] = useState('admin_review');
  const [done, setDone] = useState(null);

  let screen;
  if (route.name === 'activity') screen = <ActivityScreen onOpenFullSite={onOpenFullSite} />;
  else if (route.name === 'blogs') screen = <BlogsScreen blogs={blogs.list} error={blogs.error} onRetry={blogs.reload} tab={blogsTab} onTab={setBlogsTab} onOpenFullSite={onOpenFullSite} />;
  else if (route.name === 'blog') screen = <BlogReviewScreen key={route.id} id={route.id} sheet={route.sheet} onMoved={blogs.drop} />;
  else if (route.name === 'blog-publish') screen = <BlogPublishScreen key={route.id} id={route.id} blogs={blogs.list} onMoved={blogs.drop} />;
  else if (route.name === 'page') screen = <PreviewScreen key={route.id} id={route.id} sendingBack={route.sendingBack} onMoved={pages.drop} />;
  else if (route.name === 'publish') screen = <PublishScreen key={route.id} id={route.id} onPublished={(result) => { setDone(result); pages.drop(result.id); }} />;
  else if (route.name === 'published') screen = <PublishedScreen key={route.id} id={route.id} done={done} queue={pages.list} />;
  else screen = <QueueScreen queue={pages.list} error={pages.error} onRetry={pages.reload} view={queueView} onView={setQueueView} onOpenFullSite={onOpenFullSite} />;

  return <div className="phone">{screen}</div>;
}
