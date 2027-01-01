import { useState } from 'react';
import { Plus } from 'lucide-react';
import { BLOGS_A_MONTH, BLOG_STAGES, BLOG_STEPS, DRAFTING_STAGES, mayWorkOnBlogs } from '../config/blogs';
import { listBlogs, lookAtWordPress, tryDraftingAgain } from '../services/blogsClient';
import { timeAgo } from '../utils/notificationFormat';
import { useActivePolling, LIST_POLL_INTERVAL_MS } from '../utils/useActivePolling';
import { BOARD_TABS, copiesLine, draftingLine, factsLine, paceLine, repeatsLine, stageLabel, waitsForUser, withWhom, wordpressLine } from './boardRules';
import { PublishDialog } from './PublishDialog';
import { WordPressDrafts } from './WordPressDrafts';
import { card, input, link, primaryButton, rupees, secondaryButton, td, th } from './styles';

function Figure({ label, value, children }) {
  return (
    <div className={`${card} px-5 py-4`}>
      <p className="text-[11px] font-semibold text-muted">{label}</p>
      <p className="text-2xl font-bold text-navy mt-1">{value}</p>
      <p className="text-[11px] text-muted mt-1">{children}</p>
    </div>
  );
}

function Stage({ blog }) {
  const { stage } = blog;
  const { step } = BLOG_STAGES[stage];
  const label = stageLabel(blog);
  if (stage === 'rejected') return <span className="text-danger font-semibold">{label}</span>;
  return (
    <div className="w-36">
      <span className="flex gap-0.5 mb-1.5" aria-hidden="true">
        {BLOG_STEPS.map((name, i) => <span key={name} className={`h-1 flex-1 rounded-full ${i <= step ? 'bg-orange' : 'bg-border'}`} />)}
      </span>
      <span className="font-semibold">{label}</span>
    </div>
  );
}

// Where an approved blog is on its way to WordPress.
function OnItsWay({ blog }) {
  const line = wordpressLine(blog);
  return line && <p title={line.text} className={`mt-0.5 text-[11px] ${line.look ? 'text-danger' : 'text-muted'}`}>{line.short}</p>;
}

// Every blog and where it is. `today`: today's AI spending and its limit, as the home screen shows them.
// `onAdd(checked)`: whether a new topic goes through Content Studio's checks. `onTopics` opens the topic suggestions.
export function Board({ user, today, onOpen, onAdd, onTopics }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('all');
  const [senior, setSenior] = useState('');
  const [wordpressProblem, setWordpressProblem] = useState('');
  const [publishing, setPublishing] = useState(null);

  const load = async () => {
    const next = await listBlogs();
    setData(next);
    setError('');
    return next.blogs;
  };
  const refresh = async () => {
    let now;
    try {
      now = await load();
    } catch (e) {
      setError(e.message);
      return;
    }
    // People work on the approved ones in WordPress: what they did there since.
    if (user.role !== 'admin' || !now.some(b => b.stage === 'wp_draft' && b.post?.status)) return;
    try {
      const { changed } = await lookAtWordPress();
      setWordpressProblem('');
      if (changed) await load();
    } catch (e) {
      setWordpressProblem(e.message);
    }
  };
  useActivePolling(refresh, LIST_POLL_INTERVAL_MS);
  const tryAgain = async (blog) => {
    try {
      await tryDraftingAgain(blog.id);
    } catch (e) {
      setError(e.message);
      return;
    }
    await refresh();
  };

  const mayOpen = mayWorkOnBlogs(user.role);
  const blogs = data?.blogs || [];
  const waiting = mayOpen ? blogs.filter(b => waitsForUser(b, user)) : [];
  const topics = blogs.filter(b => b.stage === 'topic_suggested').length + (data?.foundTopics || 0);
  const seniors = [...new Map(blogs.filter(b => b.senior_user_id).map(b => [b.senior_user_id, b.senior_name]))].sort((a, b) => a[1].localeCompare(b[1]));
  const ofSenior = blogs.filter(b => !senior || String(b.senior_user_id) === senior);
  const inTab = ({ stages }) => ofSenior.filter(b => stages.includes(b.stage));
  const shown = inTab(BOARD_TABS.find(t => t.key === tab));
  const title = (blog) => (mayOpen
    ? <button type="button" className="text-left font-semibold text-navy hover:text-orange hover:underline" onClick={() => onOpen(blog.id)}>{blog.name}</button>
    : <span className="font-semibold">{blog.name}</span>);

  return (
    <div className="max-w-6xl w-full mx-auto px-6 py-8">
      <div className="flex flex-wrap items-end gap-4 mb-6">
        <div className="flex-1 min-w-64">
          <h1 className="text-2xl font-bold text-navy">Blogs</h1>
          <p className="text-sm text-muted mt-1">Every automated blog, from topic to published.</p>
        </div>
        {mayOpen && <button type="button" className={primaryButton} onClick={() => onAdd(!!data?.autoTopics)}><Plus className="w-3.5 h-3.5" aria-hidden="true" />Add a topic</button>}
      </div>

      {error && <p className="mb-4 text-xs text-danger" role="alert">{error}</p>}
      {!data && !error && <p className="text-sm text-muted">Loading…</p>}
      {data && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Figure label="Published this month" value={<>{data.publishedThisMonth} <span className="text-sm font-semibold text-muted">/ {BLOGS_A_MONTH}</span></>}>{paceLine(data.publishedThisMonth)}</Figure>
            <Figure label="Waiting on you" value={waiting.length}>{waiting.length ? 'listed below' : 'nothing right now'}</Figure>
            <Figure label="Topics to approve" value={topics}>{mayOpen ? <button type="button" className={`${link} text-left`} onClick={onTopics}>Open the suggestions</button> : 'by a Senior or the Admin'}</Figure>
            <Figure label="AI cost of blogs this month" value={rupees(data.costThisMonthInr)}>
              {today?.budgetInr != null ? `all AI today: ${rupees(today.spentInr)} of ${rupees(today.budgetInr)}` : 'pages not included'}
            </Figure>
          </div>

          {waiting.length > 0 && (
            <section className={`${card} mt-6 overflow-hidden`}>
              <h2 className="px-5 py-4 text-sm font-bold text-navy">Waiting on you <span className="ml-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-orange-soft text-orange">{waiting.length}</span></h2>
              <ul>
                {waiting.map(blog => (
                  <li key={blog.id} className="flex flex-wrap items-center gap-4 px-5 py-3 border-t border-border text-xs">
                    <div className="flex-1 min-w-64">
                      <p className="font-semibold text-navy">{blog.name}</p>
                      <p className="text-muted mt-0.5">{stageLabel(blog)} · {blog.draft_stopped ? blog.draft_problem : wordpressLine(blog)?.text || `last changed by ${blog.updated_by_name}, ${timeAgo(blog.updated_at)}`}</p>
                    </div>
                    <button type="button" className={secondaryButton} aria-label={`Open ${blog.name}`} onClick={() => onOpen(blog.id)}>{blog.draft_stopped || blog.stage === 'wp_draft' ? 'Open' : 'Review'}</button>
                    {wordpressLine(blog)?.ready && <button type="button" className={primaryButton} aria-label={`Publish ${blog.name}`} onClick={() => setPublishing(blog)}>Publish</button>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className={`${card} mt-6 overflow-hidden`}>
            <div className="flex flex-wrap items-center gap-2 px-5 py-4">
              <h2 className="text-sm font-bold text-navy mr-2">All blogs</h2>
              {BOARD_TABS.map(t => (
                <button
                  key={t.key} type="button" aria-pressed={tab === t.key} onClick={() => setTab(t.key)}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold ${tab === t.key ? 'bg-navy text-white' : 'bg-off text-muted hover:text-navy'}`}
                >
                  {t.name} {inTab(t).length}
                </button>
              ))}
              {seniors.length > 0 && (
                <select aria-label="Show the blogs of" value={senior} onChange={e => setSenior(e.target.value)} className={`${input} w-auto! ml-auto text-xs!`}>
                  <option value="">All Seniors</option>
                  {seniors.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              )}
            </div>
            {shown.length === 0 ? (
              <p className="px-5 pb-5 text-xs text-muted">{blogs.length ? 'No blogs here.' : mayOpen ? <>No blogs yet. <button type="button" className={link} onClick={() => onAdd(data.autoTopics)}>Add the first topic</button></> : 'No blogs yet.'}</p>
            ) : tab === 'wordpress' ? (
              <WordPressDrafts blogs={shown} user={user} title={title} problem={wordpressProblem} onPublish={setPublishing} />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px]">
                  <thead>
                    <tr><th className={th}>Title</th><th className={th}>Stage</th><th className={th}>With</th><th className={th}>Checks</th><th className={`${th} text-right`}>AI cost</th><th className={th}>Updated</th></tr>
                  </thead>
                  <tbody>
                    {shown.map(blog => (
                      <tr key={blog.id}>
                        <td className={td}>
                          {title(blog)}
                          {blog.autoDrafts && blog.draft_problem && (
                            <p className="mt-0.5 text-[11px] text-danger">
                              {draftingLine({ problem: blog.draft_problem, stopped: blog.draft_stopped })}
                              {mayOpen && <> <button type="button" className={link} onClick={() => tryAgain(blog)}>Try again</button></>}
                            </p>
                          )}
                          {blog.doc_problem && <p className="mt-0.5 text-[11px] text-danger">Not saved to Google Drive</p>}
                          {blog.sheet_problem && <p className="mt-0.5 text-[11px] text-danger">Its row in the content sheet isn&apos;t up to date</p>}
                          {!blog.doc_problem && blog.doc_changed && <p className="mt-0.5 text-[11px] text-orange">Changed in Google Drive</p>}
                        </td>
                        <td className={td}>
                          <Stage blog={blog} />
                          <OnItsWay blog={blog} />
                          {blog.stage === 'published' && blog.post?.address && <p className="mt-0.5 text-[11px]"><a className={link} href={blog.post.address} target="_blank" rel="noreferrer" aria-label={`Open the page of ${blog.name}`}>Open the page</a></p>}
                          {DRAFTING_STAGES.includes(blog.stage) && blog.doing && <p className="mt-0.5 text-[11px] text-muted">{blog.doing}</p>}
                        </td>
                        <td className={`${td} whitespace-nowrap`}>{withWhom(blog, user)}</td>
                        <td className={`${td} whitespace-nowrap space-y-0.5`}>
                          {[factsLine(blog), copiesLine(blog), repeatsLine(blog) && { text: repeatsLine(blog), look: true }].filter(Boolean).map(({ text, look }) => (
                            <p key={text} className={look ? 'font-semibold text-orange' : 'text-muted'}>{text}</p>
                          ))}
                        </td>
                        <td className={`${td} text-right whitespace-nowrap`}>{rupees(blog.costInr)}</td>
                        <td className={`${td} whitespace-nowrap`}>{timeAgo(blog.updated_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
      {publishing && <PublishDialog blog={publishing} onClose={() => { setPublishing(null); refresh(); }} />}
    </div>
  );
}
