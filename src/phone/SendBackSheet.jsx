import { useState } from 'react';
import { Undo2 } from 'lucide-react';
import { revertToIntern, revertToSenior } from '../services/draftsClient.js';
import { Avatar, Problem, Sheet } from './parts.jsx';
import { QUICK_NOTES, addQuickNote, pageTypeOf, sendBackTargets } from './phoneLogic.js';

// `draft` ({ to, note }) is kept by the preview, so closing the sheet to look something up on the page
// doesn't lose what was typed.
export default function SendBackSheet({ page, reviewer, writer, draft, onDraft, onClose, onSent }) {
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState(null);
  const targets = sendBackTargets({ reviewer, writer });
  const target = targets.find(t => t.id === draft.to);

  const send = async () => {
    setSending(true);
    setProblem(null);
    try {
      await (target.id === 'senior' ? revertToSenior : revertToIntern)(page.id, draft.note.trim());
      onSent(target.button);
    } catch (e) {
      setProblem(e);
      setSending(false);
    }
  };

  return (
    <Sheet label="Send back for changes" onClose={() => { if (!sending) onClose(); }}>
      <h2 className="ph-sheet-title">Send back for changes</h2>
      <p className="ph-text ph-muted">{page.title} · {pageTypeOf(page.pageType).noun}</p>

      <fieldset className="ph-fieldset" disabled={sending}>
        <legend className="ph-label">Send to</legend>
        {targets.map(t => (
          <label key={t.id} className="ph-choice">
            <input type="radio" name="send-back-to" checked={t.id === draft.to} onChange={() => onDraft({ ...draft, to: t.id })} />
            <Avatar name={t.name} size={32} />
            <span><span className="ph-strong ph-block">{t.name}</span><span className="ph-small ph-muted">{t.detail}</span></span>
          </label>
        ))}
      </fieldset>

      <label className="ph-label ph-block ph-gap-top" htmlFor="send-back-note">What needs fixing</label>
      <textarea id="send-back-note" className="ph-input" rows={3} maxLength={2000} value={draft.note} disabled={sending}
        placeholder="Say what to change, and where" onChange={(e) => onDraft({ ...draft, note: e.target.value })} />
      <div className="ph-chips">
        {QUICK_NOTES.map(text => <button key={text} type="button" className="ph-chip" disabled={sending} onClick={() => onDraft({ ...draft, note: addQuickNote(draft.note, text) })}>{text}</button>)}
      </div>

      {problem && <Problem error={problem} />}
      <button type="button" className="ph-button ph-navy ph-wide ph-gap-top" disabled={sending} onClick={send}>
        <Undo2 size={18} aria-hidden="true" />{sending ? 'Sending back…' : `Send back to ${target.button}`}
      </button>
      <p className="ph-small ph-muted ph-centred">Your note shows on the draft and in Activity.</p>
    </Sheet>
  );
}
