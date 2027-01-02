import { useEffect, useRef, useState } from 'react';
import { createDocument } from '@tiptap/react';
import { listOf } from '../config/blogs';
import { lostParts } from './sections';
import { link, primaryButton, rupees, secondaryButton } from './styles';

const FACT_NAMES = {
  fee: 'fee', duration: 'duration', eligibility: 'eligibility', naac: 'NAAC grade', ugc_deb: 'UGC-DEB approval', aicte: 'AICTE approval',
  nirf: 'NIRF rank', exam_mode: 'exam mode', placement: 'placements'
};

function Text({ title, html, empty }) {
  return (
    <section className="min-w-0 rounded-xl border border-border" aria-label={title}>
      <h3 className="px-4 py-2.5 text-xs font-bold text-navy bg-off border-b border-border rounded-t-xl">{title}</h3>
      {/* Both texts only hold what the editor can make: one comes from it, the other is cleaned by the server. */}
      {html ? <div className="blog-text px-4 py-4 text-[15px]! overflow-x-auto" dangerouslySetInnerHTML={{ __html: html }} /> : <p className="px-4 py-4 text-xs text-muted">{empty}</p>}
    </section>
  );
}

function Checks({ answer, lost }) {
  const { figuresToCheck, disagreed, sources, fromWeb } = answer;
  const box = 'rounded-lg border border-orange/30 bg-orange-soft px-3 py-2';
  return (
    <div className="space-y-2 text-xs text-navy">
      {lost.length > 0 && <p className={box}><strong>Protected, but not in the new text:</strong> {listOf(lost.map(text => `“${text}”`))}.</p>}
      {figuresToCheck.length > 0 && <p className={box}><strong>Check {figuresToCheck.length === 1 ? 'this figure' : 'these figures'}:</strong> {listOf(figuresToCheck)}. {figuresToCheck.length === 1 ? 'It isn\'t' : 'They aren\'t'} in our knowledge base&apos;s facts.</p>}
      {disagreed.length > 0 && (
        <details className={box}>
          <summary className="cursor-pointer"><strong>Left out, because our own pages disagree:</strong> {disagreed.length === 1 ? '1 fact' : `${disagreed.length} facts`}</summary>
          <ul className="mt-1.5 list-disc pl-5 space-y-0.5">{disagreed.map((f, i) => <li key={i}>{f.about}, {FACT_NAMES[f.type] || f.type}: {f.value}</li>)}</ul>
        </details>
      )}
      {sources.length ? (
        <details className="text-muted">
          <summary className="cursor-pointer">Written with {sources.length === 1 ? '1 of our pages' : `${sources.length} of our pages`}</summary>
          <ul className="mt-1.5 list-disc pl-5 space-y-0.5">
            {sources.map((s, i) => {
              const href = s.wpUrl || (s.driveFileId && `https://docs.google.com/document/d/${s.driveFileId}/edit`);
              return <li key={i}>{href ? <a className={link} href={href} target="_blank" rel="noreferrer">{s.title}</a> : s.title}</li>;
            })}
          </ul>
        </details>
      ) : <p className="text-muted">Our knowledge base has nothing about this, so the new text has no facts from it.</p>}
      {fromWeb && <p className="text-muted">It may also have facts that Content Studio found on other websites. The fact check says which, and where they&apos;re from.</p>}
    </div>
  );
}

// A section's new text next to the one it has now. `rewrite`: { heading, from, to, doc, html, answer }, where `answer`
// is the promise of the new text: it's asked for once, on the click.
export function RewriteDialog({ rewrite, onUse, onAgain, onClose }) {
  const [state, setState] = useState({ status: 'writing' });
  const dialog = useRef(null);
  useEffect(() => { if (!dialog.current.open) dialog.current.showModal(); }, []);
  useEffect(() => {
    let left = false;
    rewrite.answer.then(
      answer => {
        if (left) return;
        const newDoc = createDocument(answer.html, rewrite.doc.type.schema);
        setState({ status: 'ready', answer, newDoc, lost: lostParts(rewrite.doc, rewrite, newDoc) });
      },
      error => { if (!left) setState({ status: 'failed', message: error.message }); }
    );
    return () => { left = true; };
  }, [rewrite]);

  const { status, answer } = state;
  const name = rewrite.heading ? `“${rewrite.heading}”` : 'the introduction';
  const close = () => dialog.current.close();
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="rewrite-title" className="m-auto w-[min(72rem,calc(100vw-2rem))] max-h-[calc(100dvh-2rem)] rounded-2xl border border-border shadow-2xl backdrop:bg-black/60 open:flex flex-col">
      <div className="px-6 pt-5 pb-4">
        <h2 id="rewrite-title" className="text-lg font-bold text-navy">{status === 'ready' ? `Choose the text for ${name}` : `New text for ${name}`}</h2>
        <p className="text-xs text-muted mt-1" role="status">
          {status === 'writing' && 'Claude is looking through our own pages and writing. This can take a minute.'}
          {status === 'ready' && `Nothing has changed yet. Writing this cost ${rupees(answer.costInr)}.`}
        </p>
      </div>
      <div className="px-6 pb-4 overflow-y-auto flex-1 min-h-0 space-y-4">
        {status === 'failed' && <p className="text-sm text-danger" role="alert">{state.message}</p>}
        {status === 'ready' && <Checks answer={answer} lost={state.lost} />}
        {status !== 'failed' && (
          <div className="grid md:grid-cols-2 gap-4 items-start">
            <Text title="Now" html={rewrite.html} empty="This section has no text yet." />
            {status === 'ready'
              ? <Text title="New" html={answer.html} />
              : <div className="rounded-xl border border-border h-48 bg-off animate-pulse" aria-hidden="true" />}
          </div>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2 px-6 py-4 border-t border-border">
        {status === 'ready' ? (
          <>
            <button type="button" className={secondaryButton} onClick={close}>Keep the old text</button>
            <button type="button" className={primaryButton} onClick={() => { onUse(state.newDoc); close(); }}>Use the new text</button>
          </>
        ) : (
          <>
            <button type="button" className={secondaryButton} onClick={close}>{status === 'failed' ? 'Close' : 'Cancel'}</button>
            {status === 'failed' && <button type="button" className={primaryButton} onClick={onAgain}>Try again</button>}
          </>
        )}
      </div>
    </dialog>
  );
}
