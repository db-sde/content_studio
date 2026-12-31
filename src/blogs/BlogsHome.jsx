import { useCallback, useEffect, useState } from 'react';
import { KnowledgeBasePanel } from '../screens/KnowledgeBasePanel';
import { DRAFTING_STAGES } from '../config/blogs';
import { getBlog } from '../services/blogsClient';
import { useToast } from '../context/ToastContext';
import { AddTopic } from './AddTopic';
import { BlogEditor } from './BlogEditor';
import { Board } from './Board';
import { DraftingPage } from './DraftingPage';
import { SettingsTab } from './SettingsTab';
import { TopicPage } from './TopicPage';
import { link } from './styles';

const MOVED = {
  approve_topic: 'Topic approved.',
  reject_topic: 'Topic rejected. It stays in the list of rejected topics.',
  send_to_admin: 'Sent to the Admin.',
  send_back: 'Sent back to the Senior, with your note.',
  redraft: 'Content Studio writes it again, with your note.',
  pull: 'The Google Doc\'s version is in Content Studio now.'
};

// One blog: its topic page until it's written, a page that says how far it is while Content Studio writes it, then the
// editor.
function BlogScreen({ id, role, onBack }) {
  const [blog, setBlog] = useState(null);
  const [error, setError] = useState('');
  const [opened, setOpened] = useState(0);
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
  return ['topic_suggested', 'topic_approved', 'rejected'].includes(blog.stage) ? <TopicPage key={opened} {...page} /> : <BlogEditor key={opened} {...page} />;
}

// The Blogs tab. `openBlogId`: the blog that's open, if any (the bell and Activity open one, too).
export function BlogsHome({ user, today, openBlogId, onOpenBlog, onOpenDraft }) {
  const [tab, setTab] = useState('pipeline');
  const [adding, setAdding] = useState(false);

  if (openBlogId) return <BlogScreen key={openBlogId} id={openBlogId} role={user.role} onBack={() => onOpenBlog(null)} />;
  if (adding) return <AddTopic onCancel={() => setAdding(false)} onAdded={blog => { setAdding(false); onOpenBlog(blog.id); }} />;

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
      {user.role === 'admin' && (
        <div className="max-w-6xl w-full mx-auto px-6 pt-6 -mb-2">
          <div className="inline-flex gap-1 p-1 rounded-xl bg-border/60">{tabButton('pipeline', 'Pipeline')}{tabButton('knowledge-base', 'Knowledge base')}{tabButton('settings', 'Settings')}</div>
        </div>
      )}
      {tab === 'knowledge-base' && <KnowledgeBasePanel onOpenDraft={onOpenDraft} />}
      {tab === 'settings' && <SettingsTab />}
      {tab === 'pipeline' && <Board user={user} today={today} onOpen={onOpenBlog} onAdd={() => setAdding(true)} />}
    </>
  );
}
