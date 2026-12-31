import { useState } from 'react';
import { Undo2 } from 'lucide-react';
import { Avatar, Problem, Sheet } from './parts.jsx';
import { addQuickNote } from './phoneLogic.js';

// Sends a page or a blog back. `about`: which one. `targets`: whom it can go to (sendBackTargets). `onSend(target, note)` may
// fail: the reason is shown. `draft` ({ to, note }) is kept by the preview, so closing the sheet to look something up
// doesn't lose what was typed. `shownOn`: "the draft", where the note can be read later.
export default function SendBackSheet({ about, shownOn, targets, quickNotes, needsNote = false, draft, onDraft, onSend, onClose }) {
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState(null);
  const target = targets.find(t => t.id === draft.to);
  const note = draft.note.trim();

  const send = async () => {
    setSending(true);
    setProblem(null);
    try {
      await onSend(target, note);
    } catch (e) {
      setProblem(e);
      setSending(false);
    }
  };

  return (
    <Sheet label="Send back for changes" onClose={() => { if (!sending) onClose(); }}>
      <h2 className="ph-sheet-title">Send back for changes</h2>
      <p className="ph-text ph-muted">{about}</p>

      <fieldset className="ph-fieldset" disabled={sending}>
        <legend className="ph-label">Send to</legend>
        {targets.map(t => (
          <label key={t.id} className="ph-choice">
            {targets.length > 1 && <input type="radio" name="send-back-to" checked={t.id === draft.to} onChange={() => onDraft({ ...draft, to: t.id })} />}
            <Avatar name={t.name} size={32} />
            <span><span className="ph-strong ph-block">{t.name}</span><span className="ph-small ph-muted">{t.detail}</span></span>
          </label>
        ))}
      </fieldset>

      <label className="ph-label ph-block ph-gap-top" htmlFor="send-back-note">What needs fixing</label>
      <textarea id="send-back-note" className="ph-input" rows={3} maxLength={2000} value={draft.note} disabled={sending} required={needsNote}
        placeholder="Say what to change, and where" onChange={(e) => onDraft({ ...draft, note: e.target.value })} />
      <div className="ph-chips">
        {quickNotes.map(text => <button key={text} type="button" className="ph-chip" disabled={sending} onClick={() => onDraft({ ...draft, note: addQuickNote(draft.note, text) })}>{text}</button>)}
      </div>

      {problem && <Problem error={problem} />}
      <button type="button" className="ph-button ph-navy ph-wide ph-gap-top" disabled={sending || (needsNote && !note)} onClick={send}>
        <Undo2 size={18} aria-hidden="true" />{sending ? 'Sending back…' : `Send back to ${target.button}`}
      </button>
      <p className="ph-small ph-muted ph-centred">{needsNote && !note ? 'Write what needs fixing first.' : `Your note shows on ${shownOn} and in Activity.`}</p>
    </Sheet>
  );
}
