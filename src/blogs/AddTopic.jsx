import { useState } from 'react';
import { addTopic } from '../services/blogsClient';
import { card, input, label, link, primaryButton, secondaryButton } from './styles';

// A topic someone thought of themselves.
// `checked`: it goes through the same checks as the topics that Content Studio finds.
export function AddTopic({ checked, onAdded, onCancel }) {
  const [topic, setTopic] = useState('');
  const [keyword, setKeyword] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onAdded(await addTopic({ topic, keyword, reason }));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  const optional = <span className="font-normal text-muted"> (optional)</span>;
  return (
    <div className="max-w-2xl w-full mx-auto px-6 py-8">
      <button type="button" className={`${link} text-xs`} onClick={onCancel}>← Blogs</button>
      <h1 className="text-2xl font-bold text-navy mt-3">Add a topic</h1>
      <p className="text-sm text-muted mt-1">{checked && 'It goes through the same checks as the suggested topics. '}A Senior or the Admin approves it before anyone writes.</p>
      <form onSubmit={submit} className={`${card} p-6 mt-6 space-y-5`}>
        <div>
          <label className={label} htmlFor="topic">Topic</label>
          <input id="topic" autoFocus required maxLength={200} value={topic} onChange={e => setTopic(e.target.value)} placeholder="Online MBA after 10 years of work" className={input} />
        </div>
        <div>
          <label className={label} htmlFor="topic-keyword">Main keyword{optional}</label>
          <input id="topic-keyword" maxLength={150} value={keyword} onChange={e => setKeyword(e.target.value)} placeholder="online mba after 10 years experience" className={input} />
          <p className="text-[11px] text-muted mt-1">{checked ? 'What people type into Google. Leave it empty and Content Studio picks one from the keyword data.' : 'What people type into Google. You can add it later, before the topic is approved.'}</p>
        </div>
        <div>
          <label className={label} htmlFor="topic-reason">Why this topic{optional}</label>
          <textarea id="topic-reason" rows={3} maxLength={1000} value={reason} onChange={e => setReason(e.target.value)} placeholder="Counsellors get this question every week." className={input} />
          {checked && <p className="text-[11px] text-muted mt-1">The decision model reads this. It doesn&apos;t change the score.</p>}
        </div>
        {error && <p className="text-xs text-danger" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={secondaryButton} onClick={onCancel}>Cancel</button>
          <button type="submit" className={primaryButton} disabled={busy || !topic.trim()}>{busy ? 'Adding…' : checked ? 'Check this topic' : 'Add topic'}</button>
        </div>
      </form>
    </div>
  );
}
