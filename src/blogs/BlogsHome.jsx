import { useCallback, useEffect, useState } from 'react';
import { KnowledgeBasePanel } from '../screens/KnowledgeBasePanel';
import { DRAFTING_STAGES, mayWorkOnBlogs } from '../config/blogs';
import { getBlog } from '../services/blogsClient';
import { useToast } from '../context/ToastContext';
import { AddTopic } from './AddTopic';
import { BlogEditor } from './BlogEditor';
import { Board } from './Board';
import { MOVED } from './boardRules';
import { DraftingPage } from './DraftingPage';
import { ReviewPage } from './ReviewPage';
import { SettingsTab } from './SettingsTab';
import { StyleTab } from './StyleTab';
import { TopicPage } from './TopicPage';
import { TopicsTab } from './TopicsTab';
import { link } from './styles';

// One blog: its topic page until it's written, a page that says how far it is while Content Studio writes it, then the
// editor. The Admin gets the review page from the moment it's sent to them, and opens the editor from there.
function BlogScreen({ id, role, onBack }) {
  const [blog, setBlog] = useState(null);
  const [error, setError] = useState('');
  const [opened, setOpened] = useState(0);
  const [editing, setEditing] = useState(false);
  const toast = useToast();

  useEffect(() => {
    let cancelled = false;
    getBlog(id)
      .then(b => { if (!cancelled) { setBlog(b); setError(''); setOpened(n => n + 1); } })
      .catch(e => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [id]);

  const show = useCallback((next) => { setBlog(next); setOpened(n => n + 1); }, []);
  const reload = () => getBlog(id).then(show).catch(e => toast.error(e.message));
  const moved = (next, action) => {
    const nowDrafted = action === 'approve_topic' && next.autoDrafts;
    if (MOVED[action]) toast.success(nowDrafted ? 'Topic approved. Content Studio writes the draft.' : MOVED[action]);
    // Whoever has it next takes over: back to the board.
    if (nowDrafted || ['reject_topic', 'redraft', 'send_to_admin', 'send_back'].includes(action)) onBack();
    else show(next);
  };

  if (error || !blog) {
    return (
      <div className="max-w-6xl w-full mx-auto px-6 py-8 text-sm">
        <button type="button" className={`${link} text-xs`} onClick={onBack}>← Blogs</button>
        {error ? <p className="mt-4 text-danger" role="alert">{error}</p> : <p className="mt-4 text-muted">Loading…</p>}
      </div>
    );
  }
  const page = { blog, role, onBack, onMoved: moved, onReload: reload };
  if (DRAFTING_STAGES.includes(blog.stage)) return <DraftingPage key={opened} {...page} />;
  const forReview = role === 'admin' && ['admin_review', 'wp_draft', 'published'].includes(blog.stage);
  if (forReview && !editing) return <ReviewPage key={opened} {...page} onEdit={() => setEditing(true)} />;
  const backToReview = forReview ? async () => { show(await getBlog(id)); setEditing(false); } : null;
  return ['topic_suggested', 'topic_approved', 'rejected'].includes(blog.stage) ? <TopicPage key={opened} {...page} /> : <BlogEditor key={opened} {...page} onReview={backToReview} />;
}

// The Blogs tab. `openBlogId`: the blog that's open, if any (the bell and Activity open one, too).
export function BlogsHome({ user, today, openBlogId, onOpenBlog, onOpenDraft }) {
  const [tab, setTab] = useState('pipeline');
  const [adding, setAdding] = useState(null); // { checked }, while someone adds a topic

  if (openBlogId) return <BlogScreen key={openBlogId} id={openBlogId} role={user.role} onBack={() => onOpenBlog(null)} />;
  if (adding) return <AddTopic checked={adding.checked} onCancel={() => setAdding(null)} onAdded={blog => { setAdding(null); onOpenBlog(blog.id); }} />;

  const tabButton = (key, name) => (
    <button
      type="button" aria-pressed={tab === key} onClick={() => setTab(key)}
      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold ${tab === key ? 'bg-white text-navy shadow-soft' : 'text-muted hover:text-navy'}`}
    >
      {name}
    </button>
  );
  return (
    <>
      {mayWorkOnBlogs(user.role) && (
        <div className="max-w-6xl w-full mx-auto px-6 pt-6 -mb-2">
          <div className="inline-flex gap-1 p-1 rounded-xl bg-border/60">
            {tabButton('pipeline', 'Pipeline')}{tabButton('topics', 'Topic suggestions')}
            {user.role === 'admin' && <>{tabButton('knowledge-base', 'Knowledge base')}{tabButton('style', 'Style learning')}{tabButton('settings', 'Settings')}</>}
          </div>
        </div>
      )}
      {tab === 'topics' && <TopicsTab onOpen={onOpenBlog} onAdd={checked => setAdding({ checked })} />}
      {tab === 'knowledge-base' && <KnowledgeBasePanel onOpenDraft={onOpenDraft} onOpenBlog={onOpenBlog} />}
      {tab === 'style' && <StyleTab onOpen={onOpenBlog} />}
      {tab === 'settings' && <SettingsTab />}
      {tab === 'pipeline' && <Board user={user} today={today} onOpen={onOpenBlog} onAdd={checked => setAdding({ checked })} onTopics={() => setTab('topics')} />}
    </>
  );
}
