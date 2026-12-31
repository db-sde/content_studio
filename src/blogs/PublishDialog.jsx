import { useEffect, useRef, useState } from 'react';
import { getBlogPost, moveBlog } from '../services/blogsClient';
import { imagesLine, namesLine, wordpressLine } from './boardRules';
import { Row } from './parts';
import { link, primaryButton, secondaryButton } from './styles';

const box = 'mt-4 rounded-lg border border-orange/30 bg-orange-soft px-3 py-2 text-xs text-navy';
const away = { target: '_blank', rel: 'noreferrer' };

// The question before an approved blog goes live, with what its draft in WordPress has right now, and "Publish" itself.
// `onClose(live)`: whether the blog is live now.
export function PublishDialog({ blog: { id, name }, onClose }) {
  const [now, setNow] = useState(null);
  const [looks, setLooks] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef(null);
  useEffect(() => { if (!dialog.current.open) dialog.current.showModal(); }, []);
  useEffect(() => {
    let left = false;
    getBlogPost(id).then(
      found => { if (!left) setNow(found); },
      e => { if (!left) setNow({ failed: e.message }); }
    );
    return () => { left = true; };
  }, [id, looks]);

  const publish = async () => {
    setBusy(true);
    setError('');
    try {
      const { stage, post } = await moveBlog(id, { action: 'publish', version: now.version });
      setNow({ ...now, stage, post });
    } catch (e) {
      setError(e.message);
      setLooks(n => n + 1); // what's missing now, or that it went live after all
    }
    setBusy(false);
  };

  const { failed, stage, post, site, docChanged } = now || {};
  const live = stage === 'published';
  const line = post && wordpressLine({ stage, post });
  // None of this when the draft was deleted in WordPress, except its name.
  const inWordPress = line && post.there;
  const { details } = post || {};
  return (
    <dialog ref={dialog} onClose={() => onClose(live)} aria-labelledby="publish-title" className="m-auto w-[min(32rem,calc(100vw-2rem))] max-h-[calc(100dvh-2rem)] rounded-2xl border border-border p-6 shadow-2xl backdrop:bg-black/60">
      <h2 id="publish-title" className="text-lg font-bold text-navy">{live ? 'It\'s live' : 'Publish this blog?'}</h2>
      <p className="mt-1 text-sm font-semibold text-navy wrap-break-word">{details?.title || name}</p>
      <div role="status" className="text-xs">
        {!now && <p className="mt-4 text-muted">Looking at the draft in WordPress…</p>}
        {failed && <p className="mt-4 text-danger">{failed}</p>}
        {live && <p className="mt-4 text-navy">Readers can see it now: <a className={`${link} break-all`} href={post.address} {...away}>{post.address}</a></p>}
        {stage && !live && !line && <p className="mt-4 text-danger">This blog isn&apos;t waiting in WordPress any more.</p>}
        {line && !line.ready && !error && <p className={box}>{line.text}</p>}
      </div>
      {inWordPress && details && (
        <dl className="mt-4 space-y-2 text-xs text-muted">
          <Row name="Images">{imagesLine(details)}</Row>
          <Row name="Category">{namesLine(details.categories)}</Row>
          <Row name="Tags">{namesLine(details.tags)}</Row>
          <Row name="Web address"><span className="break-all">{post.address}</span></Row>
          <Row name="Website">{site.host}{site.staging && ' (a test website)'}</Row>
        </dl>
      )}
      {inWordPress && docChanged && <p className={box}><strong>Someone changed the Google Doc after the approval.</strong> That change isn&apos;t in the WordPress draft.</p>}
      {inWordPress && (
        <p className="mt-4 pt-3 border-t border-border text-xs text-muted">
          {line.ready && 'Readers can see it at once. To take it offline again, you need WordPress. '}
          <a className={link} href={post.previewUrl} {...away}>Preview the draft</a> · <a className={link} href={post.url} {...away}>Open it in WordPress</a>
        </p>
      )}
      {error && !live && <p className="mt-3 text-xs text-danger" role="alert">{error}</p>}
      <div className="flex justify-end gap-2 mt-4">
        <button type="button" className={live ? primaryButton : secondaryButton} onClick={() => dialog.current.close()}>{line?.ready ? 'Cancel' : 'Close'}</button>
        {now && !live && !line?.ready && <button type="button" className={secondaryButton} onClick={() => { setNow(null); setError(''); setLooks(n => n + 1); }}>Look again</button>}
        {line?.ready && <button type="button" className={primaryButton} disabled={busy} onClick={publish}>{busy ? 'Publishing…' : `Publish on ${site.host}`}</button>}
      </div>
    </dialog>
  );
}
