import { useState } from 'react';
import { Check, ChevronRight, ExternalLink, Eye, Globe, RefreshCw, TriangleAlert } from 'lucide-react';
import { wordpressLine } from '../blogs/boardRules.js';
import { getBlogPost, moveBlog } from '../services/blogsClient.js';
import { LIST_POLL_INTERVAL_MS, useActivePolling } from '../utils/useActivePolling.js';
import { Badge, Line, Loading, PhoneLink, Problem, TopBar } from './parts.jsx';
import { draftParts, nextBlog, safeUrl, shownUrl, timeAgo } from './phoneLogic.js';
import { useLoad } from './useLoad.js';
import { go } from './usePhoneRoute.js';

const away = { target: '_blank', rel: 'noopener noreferrer' };

// One that doesn't load is left out.
function Pictures({ urls }) {
  const [broken, setBroken] = useState([]);
  const shown = urls.filter(url => safeUrl(url) && !broken.includes(url));
  if (!shown.length) return null;
  return <div className="ph-pictures">{shown.map(url => <img key={url} src={url} alt="" onError={() => setBroken(list => [...list, url])} />)}</div>;
}

function Address({ post, site }) {
  return (
    <div className="ph-card ph-padded">
      <h2 className="ph-label">WordPress address</h2>
      <p className="ph-address">{post.address ? shownUrl(post.address) : 'WordPress sets it when the blog is published'}</p>
      <div className="ph-row ph-gap-top"><span className="ph-grow">Site</span>{site.staging ? <Badge tone="a">Staging · not the live site</Badge> : <Badge tone="r">Live site</Badge>}</div>
      <p className="ph-small ph-muted ph-right">{site.host}</p>
      <p className="ph-small ph-muted ph-gap-top">{site.staging ? 'New blogs won\'t link to this one, because it isn\'t on the live site.' : 'Once it\'s live, the blog is added to the knowledge base, so new blogs can link to it.'}</p>
    </div>
  );
}

function Live({ id, name, post, site, blogs }) {
  const next = nextBlog(blogs?.items || [], id);
  const href = safeUrl(post?.address);
  return (
    <main className="ph-body ph-published">
      <span className="ph-big-tick"><Check size={36} aria-hidden="true" /></span>
      <h2 className="ph-published-title">It&apos;s live</h2>
      <p className="ph-live-name">{name}</p>
      <p className="ph-text ph-muted">Published on {site.staging ? 'staging' : 'the live site'}. To take it offline again, you need WordPress.</p>
      {href && <a className="ph-button ph-white" href={href} {...away}><ExternalLink size={16} aria-hidden="true" />Open the page</a>}
      {next && (
        <>
          <PhoneLink to={next.to} replace className="ph-card ph-padded ph-next">
            <span className="ph-label ph-block">Next for you</span>
            <span className="ph-row"><span className="ph-grow ph-card-title">{next.blog.name}</span><ChevronRight size={18} className="ph-faint" aria-hidden="true" /></span>
          </PhoneLink>
          <PhoneLink to={next.to} replace className="ph-button ph-orange ph-wide">{next.label}</PhoneLink>
        </>
      )}
      <button type="button" className={`ph-button ph-wide ${next ? 'ph-plain' : 'ph-white'}`} onClick={() => go('/blogs', { replace: true })}>Back to the blogs</button>
    </main>
  );
}

// The question before an approved blog goes live: what its draft in WordPress has right now, where it goes, and "Publish"
// itself. `blogs`: the list, if it was open before. `onMoved(id)`: the blog has left the list it was in.
export default function BlogPublishScreen({ id, blogs, onMoved }) {
  const { data, at, error, loading, reload } = useLoad(getBlogPost, id);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const [published, setPublished] = useState(null);

  const now = data && { ...data, ...published };
  const live = now?.stage === 'published';
  const lookAgain = () => { setProblem(null); reload(); };
  // Also when the Admin comes back from WordPress.
  useActivePolling(lookAgain, LIST_POLL_INTERVAL_MS, { enabled: !live && !busy, immediate: false });

  if (live) return <><TopBar title="Published" back="/blogs" /><Live id={id} name={now.post?.details?.title || now.name} post={now.post} site={now.site} blogs={blogs} /></>;

  const { stage, post, site, docChanged } = now || {};
  const line = now && wordpressLine({ stage, post, doc_changed: docChanged, wordpressReady: !!site.host });
  // Not when the draft was deleted in WordPress, or isn't there yet.
  const inWordPress = line && post?.there;
  const details = inWordPress ? post.details : null;

  const publish = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const { stage: newStage, post: newPost } = await moveBlog(id, { action: 'publish', version: now.version });
      setPublished({ stage: newStage, post: newPost });
      onMoved(id);
    } catch (e) {
      setProblem(e);
      reload(); // what's missing now, or that it went live after all
    }
    setBusy(false);
  };

  return (
    <>
      <TopBar title="Publish blog" back="/blogs" />
      <main className="ph-body ph-above-bar ph-tall-bar">
        {error && <Problem error={error} onRetry={reload} />}
        {!now && loading && <Loading>Looking at the draft in WordPress…</Loading>}
        {now && !line && <div className="ph-notice ph-a"><TriangleAlert size={18} aria-hidden="true" /><p>This blog isn&apos;t approved any more, so it can&apos;t be published. Open it to see where it is.</p></div>}
        {line && (
          <div className="ph-card ph-padded">
            <div className="ph-row">
              <span className="ph-grow"><Badge tone={line.look ? 'r' : line.ready ? 'g' : line.turn ? 'a' : 'n'} dot>{line.short}</Badge></span>
              <span className="ph-small ph-muted">Approved {timeAgo(now.approvedAt, at)}</span>
            </div>
            <h2 className="ph-publish-title">{details?.title || now.name}</h2>
            <Pictures urls={now.pictures} />
            {!line.turn || line.look ? <p className="ph-text ph-muted ph-gap-top">{line.text}</p> : null}
            {details && <ul className="ph-lines">{draftParts(details).map(({ done, title, detail }) => <Line key={title} tone={done ? 'g' : 'a'} title={title} detail={detail} />)}</ul>}
            {inWordPress && <PhoneLink to={`/blogs/${id}`} className="ph-text-link">Read it as you approved it</PhoneLink>}
          </div>
        )}
        {inWordPress && docChanged && (
          <div className="ph-notice ph-a">
            <TriangleAlert size={18} aria-hidden="true" />
            <p><b>Someone changed the Google Doc after the approval.</b> That change isn&apos;t in the WordPress draft.</p>
          </div>
        )}
        {inWordPress && <Address post={post} site={site} />}
      </main>
      {now && (
        <div className="ph-bar">
          {problem && <Problem error={problem} />}
          {line?.ready && (
            <>
              <button type="button" className="ph-button ph-orange ph-wide" disabled={busy} onClick={publish}><Globe size={18} aria-hidden="true" />{busy ? 'Publishing… keep this open' : `Publish on ${site.staging ? 'staging' : 'the live site'}`}</button>
              <a className="ph-button ph-plain ph-wide" href={post.previewUrl} {...away}><Eye size={18} aria-hidden="true" />Preview the WordPress draft</a>
            </>
          )}
          {inWordPress && !line.ready && (
            <>
              <a className="ph-button ph-orange ph-wide" href={post.url} {...away}><ExternalLink size={18} aria-hidden="true" />Open it in WordPress</a>
              <button type="button" className="ph-button ph-plain ph-wide" disabled={loading} onClick={lookAgain}><RefreshCw size={18} aria-hidden="true" />{loading ? 'Looking…' : 'Look again'}</button>
            </>
          )}
          {!inWordPress && <button type="button" className="ph-button ph-white ph-wide" onClick={() => go(`/blogs/${id}`, { replace: true })}>Open the blog</button>}
        </div>
      )}
    </>
  );
}
