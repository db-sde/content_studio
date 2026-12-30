import { useState } from 'react';
import { useEditorState } from '@tiptap/react';
import { Bold, Italic, Link as LinkIcon, List, ListOrdered, Lock, Redo2, RefreshCw, Table, Undo2 } from 'lucide-react';
import { UNLOCK } from './blogExtensions';
import { LOCK_NAMES, lockedPartAt } from './lockedParts';
import { input, link, primaryButton, secondaryButton } from './styles';

function Tool({ name, active, onClick, disabled, children }) {
  return (
    <button
      type="button" title={name} aria-label={name} aria-pressed={active} disabled={disabled} onClick={onClick}
      className={`min-w-8 h-8 px-1.5 inline-flex items-center justify-center rounded-md text-xs font-bold disabled:opacity-40 ${active ? 'bg-navy text-white' : 'text-muted enabled:hover:bg-navy-soft enabled:hover:text-navy'}`}
    >
      {children}
    </button>
  );
}
const Divider = () => <span className="w-px h-5 bg-border mx-1.5" aria-hidden="true" />;

// The web address of the link at the cursor, or for the selected words.
function LinkBar({ editor, href, onClose }) {
  const [url, setUrl] = useState(href);
  const apply = (e) => {
    e.preventDefault();
    const to = url.trim();
    const chain = editor.chain().focus().extendMarkRange('link');
    if (to) chain.setLink({ href: /^([a-z]+:|\/)/i.test(to) ? to : `https://${to}` }).run();
    else chain.unsetLink().run();
    onClose();
  };
  return (
    <form onSubmit={apply} className="flex flex-wrap items-center gap-2 px-4 py-2.5 border-t border-border bg-off">
      <input autoFocus aria-label="Web address of the link" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://degreebaba.com/…" className={`${input} flex-1 min-w-48 w-auto!`} />
      <button type="submit" className={primaryButton}>{href && !url.trim() ? 'Remove link' : 'Set link'}</button>
      <button type="button" className={secondaryButton} onClick={onClose}>Cancel</button>
    </form>
  );
}

// Formatting, above the text. `onRewrite`: asks for a new text for the section the cursor is in.
export function EditorToolbar({ editor, keywords, onRewrite }) {
  const [linking, setLinking] = useState(false);
  const at = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      bullets: e.isActive('bulletList'),
      numbers: e.isActive('orderedList'),
      table: e.isActive('table'),
      href: e.getAttributes('link').href || '',
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
      canLink: !e.state.selection.empty || e.isActive('link'),
      canProtect: !e.state.selection.empty && e.state.selection.$from.sameParent(e.state.selection.$to) && !lockedPartAt(e.state)
    })
  });
  const run = (step) => () => step(editor.chain().focus()).run();

  const protect = () => {
    const { doc, selection } = editor.state;
    const selected = doc.textBetween(selection.from, selection.to, '\n', '\n');
    const from = selection.from + (selected.length - selected.trimStart().length);
    const to = selection.to - (selected.length - selected.trimEnd().length);
    if (to <= from) return;
    const words = selected.trim().toLowerCase();
    const kind = keywords.some(k => k.keyword.trim().toLowerCase() === words) ? 'keyword' : 'fact';
    editor.chain().focus().setMeta(UNLOCK, true).setTextSelection({ from, to }).setMark('locked', { kind }).run();
  };

  return (
    <div className="sticky top-0 z-10 bg-white border-b border-border rounded-t-xl">
      <div className="flex flex-wrap items-center gap-0.5 px-3 py-2" role="toolbar" aria-label="Formatting">
        <Tool name="Main heading (H2)" active={at.h2} onClick={run(c => c.toggleHeading({ level: 2 }))}>H2</Tool>
        <Tool name="Smaller heading (H3)" active={at.h3} onClick={run(c => c.toggleHeading({ level: 3 }))}>H3</Tool>
        <Tool name="Bold" active={at.bold} onClick={run(c => c.toggleBold())}><Bold className="w-4 h-4" /></Tool>
        <Tool name="Italic" active={at.italic} onClick={run(c => c.toggleItalic())}><Italic className="w-4 h-4" /></Tool>
        <Divider />
        <Tool name="Bullet list" active={at.bullets} onClick={run(c => c.toggleBulletList())}><List className="w-4 h-4" /></Tool>
        <Tool name="Numbered list" active={at.numbers} onClick={run(c => c.toggleOrderedList())}><ListOrdered className="w-4 h-4" /></Tool>
        <Tool name="Table" active={at.table} disabled={at.table} onClick={run(c => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }))}><Table className="w-4 h-4" /></Tool>
        <Tool name="Link" active={!!at.href} disabled={!at.canLink} onClick={() => setLinking(true)}><LinkIcon className="w-4 h-4" /></Tool>
        <Divider />
        <Tool name="Protect the selected words, so they stay word for word" disabled={!at.canProtect} onClick={protect}><Lock className="w-4 h-4" /></Tool>
        <Divider />
        <Tool name="Undo" disabled={!at.canUndo} onClick={run(c => c.undo())}><Undo2 className="w-4 h-4" /></Tool>
        <Tool name="Redo" disabled={!at.canRedo} onClick={run(c => c.redo())}><Redo2 className="w-4 h-4" /></Tool>
        <button type="button" title="Claude writes a new text for the section the cursor is in. You choose which one to keep." onClick={onRewrite} className="ml-auto h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md text-xs font-bold text-navy hover:bg-navy-soft">
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />Regenerate section
        </button>
      </div>
      {linking && <LinkBar editor={editor} href={at.href} onClose={() => setLinking(false)} />}
    </div>
  );
}

// What can be done where the cursor is, below the text (so that the text doesn't jump): a table's rows and columns,
// and unlocking a protected part. `blocked`: the protected parts that stopped the last change, if it was stopped.
export function CursorBar({ editor, blocked, onUnblock }) {
  const at = useEditorState({ editor, selector: ({ editor: e }) => ({ table: e.isActive('table'), locked: lockedPartAt(e.state) }) });
  const run = (step) => () => step(editor.chain().focus()).run();
  const unlock = (parts) => {
    const { state, view } = editor;
    const tr = state.tr.setMeta(UNLOCK, true);
    parts.forEach(part => tr.removeMark(part.from, part.to, state.schema.marks.locked));
    view.dispatch(tr);
    view.focus();
    onUnblock();
  };

  if (!blocked && !at.locked && !at.table) return null;
  const bar = 'flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 border-t border-border text-xs text-navy';
  return (
    <div className="sticky bottom-0 z-10 rounded-b-xl overflow-hidden">
      {at.table && (
        <div className={`${bar} bg-off`}>
          <span className="text-muted">Table:</span>
          <button type="button" className={link} onClick={run(c => c.addRowAfter())}>Add row</button>
          <button type="button" className={link} onClick={run(c => c.addColumnAfter())}>Add column</button>
          <button type="button" className={link} onClick={run(c => c.deleteRow())}>Delete row</button>
          <button type="button" className={link} onClick={run(c => c.deleteColumn())}>Delete column</button>
          <button type="button" className={link} onClick={run(c => c.deleteTable())}>Delete table</button>
        </div>
      )}
      {blocked ? (
        <div className={`${bar} bg-info-soft`} role="alert">
          <Lock className="w-3.5 h-3.5 text-info" aria-hidden="true" />
          <span className="flex-1 min-w-48">
            {blocked.length === 1
              ? <>Nothing was changed, because “{blocked[0].text}” is protected. Unlock it first, then try again.</>
              : <>Nothing was changed, because {blocked.length} protected parts are in there, like “{blocked[0].text}”. Unlock them first, then try again.</>}
          </span>
          <button type="button" className={link} onClick={() => unlock(blocked)}>Unlock</button>
          <button type="button" className={link} onClick={onUnblock}>Leave as it is</button>
        </div>
      ) : at.locked && (
        <div className={`${bar} bg-info-soft`}>
          <Lock className="w-3.5 h-3.5 text-info" aria-hidden="true" />
          <span className="flex-1 min-w-48">{LOCK_NAMES[at.locked.kind]}: “{at.locked.text}” stays word for word.</span>
          <button type="button" className={link} onClick={() => unlock([at.locked])}>Unlock to change it</button>
        </div>
      )}
    </div>
  );
}
