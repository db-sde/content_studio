import { useEffect, useRef, useState } from 'react';
import { createDocument, getHTMLFromFragment } from '@tiptap/react';
import { Fragment } from '@tiptap/pm/model';
import { listOf } from '../config/blogs';
import { fieldsThatDiffer, partsNotIn, textWithFaq } from './compareTexts';
import { lostParts } from './sections';
import { primaryButton, secondaryButton, td, th } from './styles';

function Text({ title, parts, schema }) {
  return (
    <section className="min-w-0 rounded-xl border border-border" aria-label={title}>
      <h3 className="px-4 py-2.5 text-xs font-bold text-navy bg-off border-b border-border rounded-t-xl">{title}</h3>
      <div className="blog-text px-4 py-4 text-[15px]! overflow-x-auto">
        {parts.map(({ node, isNew }, i) => (
          <div key={i} className={isNew ? 'blog-part-changed' : undefined}>
            {isNew && <span className="sr-only">Changed: </span>}
            {/* Only what the editor can make: it comes out of the editor's own document. */}
            <div className="blog-part" dangerouslySetInnerHTML={{ __html: getHTMLFromFragment(Fragment.from(node), schema) }} />
          </div>
        ))}
        {!parts.length && <p className="text-xs text-muted">No text.</p>}
      </div>
    </section>
  );
}

const box = 'rounded-lg border border-orange/30 bg-orange-soft px-3 py-2 text-xs text-navy';

// The blog here next to another version of it. `what`: which one, "the Google Doc". `load()`: resolves to { version,
// pictures, key }, the version's fields; the same function at every render. `here`: the open blog's fields with its text.
// `warning`: what to say above both. `onUse(key)` puts the other version in the blog's place, and may fail: the reason is
// shown. Without it the person can only look. `myText`: the text here, to copy.
export function CompareDialog({ what, load, here, warning, schema, onUse, useLabel, myText, onClose }) {
  const [state, setState] = useState({ status: 'loading' });
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef(null);
  useEffect(() => { if (!dialog.current.open) dialog.current.showModal(); }, []);
  useEffect(() => {
    let left = false;
    load().then(
      ({ version, pictures, key }) => { if (!left) setState({ status: 'ready', version, pictures, key }); },
      e => { if (!left) setState({ status: 'failed', message: e.message }); }
    );
    return () => { left = true; };
  }, [load]);

  const putIn = async () => {
    setBusy(true);
    setError('');
    try {
      await onUse(state.key);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  const copy = () => navigator.clipboard.writeText(myText)
    .then(() => setCopied(true), () => setError('Couldn\'t copy it. Close this, then select the text and copy it yourself.'));

  let compared = null;
  if (state.status === 'ready') {
    const mine = createDocument(textWithFaq(here), schema);
    const theirs = createDocument(textWithFaq(state.version), schema);
    compared = {
      mine: partsNotIn(mine, theirs), theirs: partsNotIn(theirs, mine),
      fields: fieldsThatDiffer(here, state.version), lost: lostParts(mine, { from: 0, to: mine.content.size }, theirs)
    };
  }
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="compare-title" className="m-auto w-[min(72rem,calc(100vw-2rem))] max-h-[calc(100dvh-2rem)] rounded-2xl border border-border shadow-2xl backdrop:bg-black/60 open:flex flex-col">
      <div className="px-6 pt-5 pb-4">
        <h2 id="compare-title" className="text-lg font-bold text-navy">Compare with {what}</h2>
        <p className="text-xs text-muted mt-1" role="status">{state.status === 'loading' ? 'Loading…' : 'Parts that differ are marked.'}</p>
      </div>
      <div className="px-6 pb-4 overflow-y-auto flex-1 min-h-0 space-y-4">
        {state.status === 'failed' && <p className="text-sm text-danger" role="alert">{state.message}</p>}
        {compared && (
          <>
            {warning && <p className={box}>{warning}</p>}
            {compared.lost.length > 0 && <p className={box}><strong>Protected here, but not in {what}:</strong> {listOf(compared.lost.map(text => `“${text}”`))}.</p>}
            {state.pictures > 0 && <p className={box}><strong>The Google Doc has {state.pictures === 1 ? 'a picture' : `${state.pictures} pictures`}.</strong> Content Studio can&apos;t keep pictures in the text: they&apos;re gone from the Doc once you change the blog here.</p>}
            {compared.fields.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="w-full table-fixed min-w-[36rem]">
                  <thead><tr><th className={`${th} w-40`}><span className="sr-only">Field</span></th><th className={th}>In Content Studio</th><th className={th}>In {what}</th></tr></thead>
                  <tbody>
                    {compared.fields.map(({ name, here: mine, there }) => (
                      <tr key={name}>
                        <td className={`${td} font-semibold`}>{name}</td>
                        {[mine, there].map((text, i) => <td key={i} className={`${td} whitespace-pre-line wrap-break-word`}>{text || '–'}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="grid md:grid-cols-2 gap-4 items-start">
              <Text title="In Content Studio" parts={compared.mine} schema={schema} />
              <Text title={`In ${what}`} parts={compared.theirs} schema={schema} />
            </div>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 px-6 py-4 border-t border-border">
        {error && <p className="flex-1 min-w-48 text-xs text-danger" role="alert">{error}</p>}
        <button type="button" className={secondaryButton} onClick={() => dialog.current.close()}>Close</button>
        {onUse && compared && (
          <>
            <button type="button" className={secondaryButton} onClick={copy}>{copied ? 'Copied' : 'Copy my text'}</button>
            <button type="button" className={primaryButton} disabled={busy} onClick={putIn}>{busy ? 'One moment…' : useLabel}</button>
          </>
        )}
      </div>
    </dialog>
  );
}
