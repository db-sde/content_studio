import { useEffect, useId, useRef, useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import { BLOG_STAGES, BLOG_STEPS, KEYWORD_ROLES } from '../config/blogs';
import { timeAgo } from '../utils/notificationFormat';
import { card, dangerButton, input, label, link, primaryButton, secondaryButton } from './styles';

// The six steps every blog goes through, and where this one is.
export function StageBar({ stage }) {
  const current = BLOG_STAGES[stage].step;
  return (
    <ol className={`${card} flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3.5 my-5`}>
      {BLOG_STEPS.map((name, i) => {
        const done = i < current || stage === 'published';
        return (
          <li key={name} aria-current={i === current ? 'step' : undefined} className="flex items-center gap-2 text-xs font-semibold">
            <span className={`w-5.5 h-5.5 rounded-full inline-flex items-center justify-center text-[11px] ${
              done ? 'bg-green-soft text-green-success' : i === current ? 'bg-orange text-white' : 'bg-off text-muted border border-border'
            }`}>
              {done ? <Check className="w-3 h-3" aria-hidden="true" /> : i + 1}
            </span>
            <span className={done ? 'text-green-success' : i === current ? 'text-navy' : 'text-muted'}>{name}</span>
            {i < BLOG_STEPS.length - 1 && <span className="hidden xl:block w-8 h-px bg-border-strong ml-1" aria-hidden="true" />}
          </li>
        );
      })}
    </ol>
  );
}

const SAVE_TEXT = { saved: 'Saved', unsaved: 'Not saved yet', saving: 'Saving…', error: 'Not saved', conflict: 'Not saved' };
export function SaveStatus({ state, onSave }) {
  return (
    <>
      <span role="status" className={['error', 'conflict'].includes(state.status) ? 'text-danger font-semibold' : ''}>{SAVE_TEXT[state.status]}</span>
      {state.status === 'error' && <span className="text-danger">{state.message} <button type="button" className={link} onClick={onSave}>Try again</button></span>}
    </>
  );
}

const DRIVE_TIMES = 'Google Drive is updated every 15 minutes from 8 am to 10 pm, and every hour at night.';

// How the blog's Google Doc stands. `version`: the blog's newest version here.
export function DocStatus({ doc, version }) {
  const open = (words) => <a className={link} href={doc.url} target="_blank" rel="noreferrer">{words}</a>;
  if (doc?.problem) return <span className="text-danger">· Not saved to Google Drive: {doc.problem} It&apos;s tried again by itself. {doc.url && open('Google Doc')}</span>;
  if (!doc?.url) return <span title={`It's made once the blog has a text. ${DRIVE_TIMES}`}>· No Google Doc yet</span>;
  if (doc.changed) return <span>· {open('Google Doc')}</span>;
  if (doc.syncedVersion === version) return <span>· Saved to the {open('Google Doc')}, {timeAgo(doc.syncedAt)}</span>;
  return <span title={DRIVE_TIMES}>· Your newest changes go to the {open('Google Doc')} soon</span>;
}

// Its row in the team's content sheet: only worth a word when something is wrong with it.
export function SheetProblem({ doc }) {
  if (!doc?.sheetProblem) return null;
  return <span className="text-danger">· Its row in the content sheet isn&apos;t up to date: {doc.sheetProblem} It&apos;s tried again by itself.</span>;
}

// Someone changed the Google Doc itself. `onPull` is for whoever may change the blog now; it may fail. `otherwise`: what to do
// without it.
export function DocChanged({ changed, onCompare, onPull, otherwise = 'that version has to be pulled in here first, by whoever has the blog now.' }) {
  const [busy, setBusy] = useState(false);
  const pull = async () => {
    setBusy(true);
    try { await onPull(); } finally { setBusy(false); }
  };
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 my-4 rounded-xl border border-orange/30 bg-orange-soft px-4 py-3 text-xs text-navy">
      <p className="flex-1 min-w-64">
        <strong>{changed.by || 'Someone'} edited the Google Doc in Drive</strong> {timeAgo(changed.at)}. Drive is the master copy, so {onPull ? 'pull that version in before you go on here.' : otherwise}
      </p>
      <button type="button" className={secondaryButton} onClick={onCompare}>Compare</button>
      {onPull && <button type="button" className={primaryButton} disabled={busy} onClick={pull}>{busy ? 'One moment…' : 'Pull Drive version'}</button>}
    </div>
  );
}

// Someone else changed the blog while it was open here: this page's changes can't be saved over theirs.
export function ChangedElsewhere({ message, onReload, children }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 my-4 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-xs text-navy">
      <p className="flex-1 min-w-64"><strong>{message}</strong> What you typed since then isn&apos;t saved. Copy what you need, then open the newest version.</p>
      {children}
      <button type="button" className={secondaryButton} onClick={onReload}>Open the newest version</button>
    </div>
  );
}

// A line in a <dl>: what it is, and how it stands.
export const Row = ({ name, children }) => <div className="flex justify-between gap-3"><dt className="shrink-0">{name}</dt><dd className="min-w-0 text-right font-semibold text-navy wrap-break-word">{children}</dd></div>;

// What people wrote when they handed the blog on, the newest in full.
export function Notes({ notes }) {
  const [all, setAll] = useState(false);
  if (!notes.length) return null;
  return (
    <section className="my-4 rounded-xl border border-orange/30 bg-orange-soft px-4 py-3 text-xs text-navy space-y-2" aria-label="Notes">
      {(all ? notes : notes.slice(0, 1)).map(note => (
        <p key={note.id} className="whitespace-pre-line">
          <strong>{note.by_name} {note.type === 'reverted_to_senior' ? 'sent it back' : 'sent it for Admin review'}</strong>
          <span className="text-muted"> · {timeAgo(note.created_at)}</span><br />
          {note.message}
        </p>
      ))}
      {notes.length > 1 && <button type="button" className={link} onClick={() => setAll(!all)}>{all ? 'Show only the newest note' : `Show all ${notes.length} notes`}</button>}
    </section>
  );
}

// Asks for a note, or without a `noteLabel` only whether to go on, then does it. `onConfirm(note)` may fail: the reason is
// shown and the note is kept.
export function NoteDialog({ title, hint, noteLabel, required, confirmLabel, danger, onConfirm, onClose }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef(null);
  const id = useId();
  useEffect(() => { if (!dialog.current.open) dialog.current.showModal(); }, []);

  const confirm = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onConfirm(note.trim());
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby={`${id}-title`} className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-border p-6 shadow-2xl backdrop:bg-black/60">
      <form onSubmit={confirm}>
        <h2 id={`${id}-title`} className="text-lg font-bold text-navy">{title}</h2>
        {hint && <p className="text-xs text-muted mt-1">{hint}</p>}
        {noteLabel && (
          <>
            <label className={`${label} mt-4`} htmlFor={id}>{noteLabel}{!required && <span className="font-normal text-muted"> (optional)</span>}</label>
            <textarea id={id} autoFocus rows={4} maxLength={2000} required={required} value={note} onChange={e => setNote(e.target.value)} className={input} />
          </>
        )}
        {error && <p className="mt-2 text-xs text-danger" role="alert">{error}</p>}
        <div className="flex justify-end gap-2 mt-4">
          <button type="button" className={secondaryButton} onClick={() => dialog.current.close()}>Cancel</button>
          <button type="submit" className={danger ? dangerButton : primaryButton} disabled={busy || (required && !note.trim())}>{busy ? 'One moment…' : confirmLabel}</button>
        </div>
      </form>
    </dialog>
  );
}

const ROLE_NAMES = { primary: 'Primary', secondary: 'Secondary', tertiary: 'Tertiary' };

// The blog's keywords, each with its role. `children(keyword)`: what to show below one.
export function KeywordList({ keywords, disabled, onChange, children }) {
  const update = (index, patch) => onChange(keywords.map((k, i) => {
    if (i === index) return { ...k, ...patch };
    // There's one primary keyword: choosing another makes the old one secondary.
    return patch.role === 'primary' && k.role === 'primary' ? { ...k, role: 'secondary' } : k;
  }));
  const add = () => onChange([...keywords, { keyword: '', role: keywords.some(k => k.role === 'primary') ? 'secondary' : 'primary' }]);
  return (
    <div>
      <ul className="space-y-3">
        {keywords.map((k, i) => (
          <li key={i}>
            <div className="flex items-center gap-2">
              <select aria-label={`Role of keyword ${i + 1}`} value={k.role} disabled={disabled} onChange={e => update(i, { role: e.target.value })} className={`${input} w-32! shrink-0`}>
                {KEYWORD_ROLES.map(role => <option key={role} value={role}>{ROLE_NAMES[role]}</option>)}
              </select>
              <input aria-label={`Keyword ${i + 1}`} value={k.keyword} maxLength={150} disabled={disabled} onChange={e => update(i, { keyword: e.target.value })} className={input} />
              {!disabled && (
                <button type="button" aria-label={`Remove keyword ${i + 1}`} className="p-1.5 text-muted hover:text-danger" onClick={() => onChange(keywords.filter((_, j) => j !== i))}>
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </div>
            {children?.(k)}
          </li>
        ))}
      </ul>
      {!keywords.length && <p className="text-xs text-muted">No keywords yet.</p>}
      {!disabled && <button type="button" className={`${link} mt-3 text-xs inline-flex items-center gap-1`} onClick={add}><Plus className="w-3.5 h-3.5" aria-hidden="true" />Add keyword</button>}
    </div>
  );
}
