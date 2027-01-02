import { useEffect, useId, useRef, useState } from 'react';
import { NEXT_RUN } from './boardRules';
import { secondaryButton } from './styles';

const choice = 'block w-full text-left rounded-xl border border-border-strong bg-white px-4 py-3 transition-colors enabled:hover:border-orange enabled:hover:bg-orange-soft disabled:opacity-50';

// Asks who writes the blog, as a part of approving its topic: Content Studio starts on an approved topic by itself, and that costs
// money. `onChoose(action)`: approve_topic or approve_and_write (src/config/blogs.js). It may fail; the reason is shown.
export function WriterDialog({ topic, priceInr, onChoose, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef(null);
  const title = useRef(null);
  const id = useId();
  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
    // Not on the first choice: a second press of Enter would take it.
    title.current.focus();
  }, []);

  const choose = async (action) => {
    setBusy(true);
    setError('');
    try {
      await onChoose(action);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby={`${id}-title`} className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-border p-6 shadow-2xl backdrop:bg-black/60">
      <h2 ref={title} tabIndex={-1} id={`${id}-title`} className="text-lg font-bold text-navy focus:outline-none">Who writes this blog?</h2>
      <p className="text-xs text-muted mt-1 wrap-break-word">{topic}</p>
      <div className="mt-4 space-y-3">
        <button type="button" className={choice} disabled={busy} onClick={() => choose('approve_topic')}>
          <span className="block text-sm font-bold text-navy">Content Studio writes it</span>
          <span className="block text-xs text-muted mt-1">Starts {NEXT_RUN}.{priceInr > 0 && ` Costs about ₹${priceInr}.`} The draft then waits for the Senior.</span>
        </button>
        <button type="button" className={choice} disabled={busy} onClick={() => choose('approve_and_write')}>
          <span className="block text-sm font-bold text-navy">I&apos;ll write it myself</span>
          <span className="block text-xs text-muted mt-1">The blog is yours, and you start with an empty text. Content Studio doesn&apos;t write it, so no draft is paid for.</span>
        </button>
      </div>
      {error && <p className="mt-3 text-xs text-danger" role="alert">{error}</p>}
      <div className="flex justify-end mt-4"><button type="button" className={secondaryButton} disabled={busy} onClick={() => dialog.current.close()}>Cancel</button></div>
    </dialog>
  );
}
