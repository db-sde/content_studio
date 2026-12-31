import { useState } from 'react';
import { ChevronRight, Info } from 'lucide-react';
import { readingTimeFor } from '../config/summaryPages.js';
import { Avatar, Badge, BottomNav, Loading, PhoneLink, Problem, Tabs } from './parts.jsx';
import AccountButton from './AccountButton.jsx';
import { blogBadges, firstName, timeAgo } from './phoneLogic.js';

const TABS = [
  { id: 'admin_review', label: 'To review', empty: 'Nothing to review', about: 'Blogs show up here when the Senior sends them to you.' },
  { id: 'wp_draft', label: 'Approved', empty: 'Nothing approved yet', about: 'Blogs you approve wait here for WordPress.' }
];
const PAGE = 30;

function BlogCard({ blog, now }) {
  const approved = blog.stage === 'wp_draft';
  const by = approved ? blog.updated_by_name : blog.sent_by;
  return (
    <PhoneLink to={`/blogs/${blog.id}`} className="ph-card ph-queue-card">
      <span className="ph-row">
        {by && <Avatar name={by} size={22} />}
        <span className="ph-grow ph-small ph-muted">{by && (approved ? `Approved by ${firstName(by)}` : firstName(by))}</span>
        <span className="ph-small ph-muted">{timeAgo((!approved && blog.sent_at) || blog.updated_at, now)}</span>
      </span>
      <span className="ph-card-title">{blog.name}</span>
      <span className="ph-badges">{blogBadges(blog).map(({ text, tone }) => <Badge key={text} tone={tone} dot={tone !== 'n'}>{text}</Badge>)}</span>
      <span className="ph-row ph-gap-top">
        <span className="ph-grow ph-small ph-muted">{readingTimeFor(blog.words)} · {blog.has_note ? `${firstName(blog.sent_by)} left a note` : 'no note'}</span>
        <ChevronRight size={18} className="ph-faint" aria-hidden="true" />
      </span>
    </PhoneLink>
  );
}

// The blogs that wait for the Admin, and the ones they approved. `tab` is kept by PhoneApp, so coming back from a blog finds
// the list as it was left.
export default function BlogsScreen({ blogs, error, onRetry, tab, onTab, onOpenFullSite }) {
  const [shown, setShown] = useState(PAGE);
  const at = (stage) => (blogs?.items || []).filter(blog => blog.stage === stage);
  const waiting = at('admin_review').length;
  const list = at(tab);
  const { empty, about } = TABS.find(t => t.id === tab);

  return (
    <>
      <div className="ph-head">
        <div className="ph-row">
          <h1 className="ph-grow">Blogs</h1>
          <AccountButton onOpenFullSite={onOpenFullSite} />
        </div>
        <p className="ph-muted ph-text">{blogs ? (waiting ? `${waiting} to review` : 'Nothing waiting on you') : ' '}</p>
        <Tabs label="Which blogs" value={tab} onChange={(id) => { setShown(PAGE); onTab(id); }}
          options={TABS.map(({ id, label }) => ({ id, label, count: blogs ? at(id).length : undefined }))} />
      </div>
      <main className="ph-body ph-above-nav">
        {error && <Problem error={error} onRetry={onRetry} />}
        {!blogs && !error && <Loading />}
        {blogs && !list.length && (
          <div className="ph-card ph-empty">
            <p className="ph-card-title">{empty}</p>
            <p className="ph-text ph-muted">{about}</p>
          </div>
        )}
        {list.slice(0, shown).map(blog => <BlogCard key={blog.id} blog={blog} now={blogs.now} />)}
        {list.length > shown && <button type="button" className="ph-button ph-white" onClick={() => setShown(n => n + PAGE)}>Show more ({list.length - shown})</button>}
        {blogs && (
          <div className="ph-notice ph-b">
            <Info size={16} aria-hidden="true" />
            <p>Approving puts nothing on the website. An approved blog waits for WordPress, and you can take the approval back.</p>
          </div>
        )}
      </main>
      <BottomNav current="blogs" />
    </>
  );
}
