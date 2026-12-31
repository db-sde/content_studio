import { useState } from 'react';
import { Check, ChevronRight, Clock3, Info } from 'lucide-react';
import { readingTimeFor } from '../config/summaryPages.js';
import { lookAtWordPress } from '../services/blogsClient.js';
import { LIST_POLL_INTERVAL_MS, useActivePolling } from '../utils/useActivePolling.js';
import { Avatar, Badge, BottomNav, Loading, PhoneLink, Problem, Tabs } from './parts.jsx';
import AccountButton from './AccountButton.jsx';
import { blogBadges, blogsLine, draftCard, firstName, sortDrafts, timeAgo } from './phoneLogic.js';

const TABS = [
  {
    id: 'admin_review', label: 'To review', empty: 'Nothing to review', about: 'Blogs show up here when the Senior sends them to you.',
    info: 'Approving puts nothing live. An approved blog becomes a draft in WordPress. Until it\'s there, you can take the approval back.'
  },
  {
    id: 'wp_draft', label: 'WordPress drafts', empty: 'No WordPress drafts', about: 'Blogs you approve show up here, until they\'re published.',
    info: 'You set the category and tags in WordPress. A draft shows Ready once it has images, a category and tags.'
  }
];
const PAGE = 30;

function BlogCard({ blog, now }) {
  const by = blog.sent_by;
  return (
    <PhoneLink to={`/blogs/${blog.id}`} className="ph-card ph-queue-card">
      <span className="ph-row">
        {by && <Avatar name={by} size={22} />}
        <span className="ph-grow ph-small ph-muted">{by && firstName(by)}</span>
        <span className="ph-small ph-muted">{timeAgo(blog.sent_at || blog.updated_at, now)}</span>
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

function DraftCard({ blog }) {
  const { to, badge, lines, text } = draftCard(blog);
  return (
    <PhoneLink to={to} className="ph-card ph-queue-card">
      <span className="ph-row">
        <span className="ph-grow ph-badges ph-badges-top">
          <Badge tone={badge.tone} dot>{badge.text}</Badge>
          {blog.doc_changed && <Badge tone="a" dot>Google Doc changed</Badge>}
        </span>
        <ChevronRight size={18} className="ph-faint" aria-hidden="true" />
      </span>
      <span className="ph-card-title">{blog.name}</span>
      {text && <span className="ph-small ph-muted ph-block ph-gap-top">{text}</span>}
      {lines.length > 0 && (
        <span className="ph-has">
          {lines.map(line => <span key={line.text}>{line.done ? <Check size={14} className="ph-mark-g" aria-hidden="true" /> : <Clock3 size={14} className="ph-faint" aria-hidden="true" />}{line.text}</span>)}
        </span>
      )}
    </PhoneLink>
  );
}

// The blogs that wait for the Admin, and the ones they approved. `tab` is kept by PhoneApp, so coming back from a blog finds
// the list as it was left.
export default function BlogsScreen({ blogs, error, onRetry, tab, onTab, onOpenFullSite }) {
  const [shown, setShown] = useState(PAGE);
  const [wordpressProblem, setWordpressProblem] = useState('');
  const at = (stage) => (blogs?.items || []).filter(blog => blog.stage === stage);
  const drafts = tab === 'wp_draft';
  const list = drafts ? sortDrafts(at(tab)) : at(tab);
  const { empty, about, info } = TABS.find(t => t.id === tab);

  // The list may be a minute old by now.
  const choose = (id) => { setShown(PAGE); onTab(id); onRetry(); };
  // People work on the drafts in WordPress: what they did there since.
  const look = async () => {
    try {
      const { changed } = await lookAtWordPress();
      setWordpressProblem('');
      if (changed) onRetry();
    } catch (e) {
      setWordpressProblem(e.message);
    }
  };
  useActivePolling(look, LIST_POLL_INTERVAL_MS, { enabled: drafts && list.some(blog => blog.post?.status) });

  return (
    <>
      <div className="ph-head">
        <div className="ph-row">
          <h1 className="ph-grow">Blogs</h1>
          <AccountButton onOpenFullSite={onOpenFullSite} />
        </div>
        <p className="ph-muted ph-text">{blogs ? blogsLine(blogs.items, tab) : ' '}</p>
        <Tabs label="Which blogs" value={tab} onChange={choose}
          options={TABS.map(({ id, label }) => ({ id, label, count: blogs ? at(id).length : undefined }))} />
      </div>
      <main className="ph-body ph-above-nav">
        {error && <Problem error={error} onRetry={onRetry} />}
        {!blogs && !error && <Loading />}
        {drafts && wordpressProblem && !error && <div className="ph-notice ph-r" role="alert"><p>{wordpressProblem} Below is how the drafts stood before.</p></div>}
        {blogs && !list.length && (
          <div className="ph-card ph-empty">
            <p className="ph-card-title">{empty}</p>
            <p className="ph-text ph-muted">{about}</p>
          </div>
        )}
        {list.slice(0, shown).map(blog => (drafts ? <DraftCard key={blog.id} blog={blog} /> : <BlogCard key={blog.id} blog={blog} now={blogs.now} />))}
        {list.length > shown && <button type="button" className="ph-button ph-white" onClick={() => setShown(n => n + PAGE)}>Show more ({list.length - shown})</button>}
        {blogs && (
          <div className="ph-notice ph-b">
            <Info size={16} aria-hidden="true" />
            <p>{info}</p>
          </div>
        )}
      </main>
      <BottomNav current="blogs" />
    </>
  );
}
