import { useEffect, useRef, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import { runBulkInChunks } from '../utils/bulkInChunks';
import { useToast } from '../context/ToastContext';

const KEEP = '';
const UNASSIGN = 'none';
const MOVE_STATUSES = ['intern_editing', 'senior_review', 'admin_review', 'approved'];
// A Senior moves drafts in bulk the ways they can one by one - Intern Editing -> Senior Review ->
// Admin Review, or back to Intern Editing - never to Approved (the server checks each draft).
const SENIOR_MOVE_STATUSES = ['intern_editing', 'senior_review', 'admin_review'];
const SENIOR_MOVES_HINT = 'Seniors can send drafts on (Intern Editing → Senior Review → Admin Review) or back to Intern Editing from Senior Review. Other moves are an Admin\'s.';

// What a bulk action did, as one toast: "12 updated, 1 failed - first: ...".
function report(toast, verb, { done, unchanged, failed }) {
  let msg = `${done.length} ${verb}`;
  if (unchanged.length) msg += `, ${unchanged.length} already that way`;
  if (failed.length) msg += `, ${failed.length} failed - first: ${failed[0].error}`;
  (done.length || !failed.length ? toast.success : toast.error)(msg, failed.length ? 20000 : undefined);
}

const listOf = (drafts, titleOf) => {
  const names = drafts.slice(0, 5).map(titleOf).join(', ');
  return drafts.length > 5 ? `${names} and ${drafts.length - 5} more` : names;
};

// The bar above the Saved Drafts table while drafts are ticked (Senior and Admin). Acts only on
// `selected` - ticked drafts still shown under the current search and filters; ticked ones a filter
// has since hidden are left out and counted in `hiddenCount`, so nothing off screen is touched.
//   - Move to a status and/or hand to an intern in one go - e.g. Intern Editing with a particular
//     intern. An Admin can move to any status; a Senior the moves they can make one by one.
//   - Approve / Publish (Admin; `onApprove` / `onPublish`, the existing one-by-one actions).
//   - Delete the selected drafts.
// `busy`: a bulk action is running (the parent shows its progress); `track(label, total, work)` runs
// `work(onProgress)` under the parent's progress banner.
export const BulkActionsBar = ({ role, selected, hiddenCount, titleOf, statusLabels, loadInterns, onConfirm, onDone, onClear, onApprove, onPublish, busy, track }) => {
  const isAdmin = role === 'admin';
  const toast = useToast();
  const [status, setStatus] = useState(KEEP);
  const [intern, setIntern] = useState(KEEP);
  const [interns, setInterns] = useState([]);

  // Loaded once when the bar appears (the parent passes a new function every render).
  const loadInternsRef = useRef(loadInterns);
  useEffect(() => {
    loadInternsRef.current().then(setInterns).catch(() => setInterns([]));
  }, []);

  const ids = selected.map(d => d.id);
  const disabled = busy || !ids.length;
  const internName = interns.find(i => String(i.id) === intern)?.name;

  const run = async (payload, verb, label) => {
    try {
      report(toast, verb, await track(label, ids.length, (onProgress) => runBulkInChunks(ids, payload, onProgress)));
      setStatus(KEEP);
      setIntern(KEEP);
      onDone();
    } catch (e) {
      toast.error(e.message || `Couldn't ${verb === 'deleted' ? 'delete' : 'update'} the drafts`);
    }
  };

  const applyMove = () => {
    if (status === KEEP && intern === KEEP) return;
    const payload = { action: 'move' };
    const parts = [];
    if (status !== KEEP) { payload.targetStatus = status; parts.push(`move them to ${statusLabels[status]}`); }
    if (intern === UNASSIGN) { payload.assignTo = null; parts.push('clear their intern (each goes back to its creator)'); }
    else if (intern !== KEEP) { payload.assignTo = Number(intern); parts.push(`assign them to ${internName}`); }
    onConfirm({
      title: `Update ${ids.length} draft${ids.length === 1 ? '' : 's'}?`,
      message: `This will ${parts.join(' and ')}: ${listOf(selected, titleOf)}.${payload.assignTo ? ' The intern is notified.' : ''}${!isAdmin && payload.targetStatus ? ' Any draft a Senior can\'t move that way stays as it is, and the result says why.' : ''}`,
      confirmLabel: 'Apply',
      onConfirm: () => run(payload, 'updated', `Updating ${ids.length} draft${ids.length === 1 ? '' : 's'}`)
    });
  };

  const deleteSelected = () => onConfirm({
    title: `Delete ${ids.length} selected draft${ids.length === 1 ? '' : 's'}?`,
    message: `${listOf(selected, titleOf)}. Only these are deleted, nothing else in the list. This can't be undone.`,
    confirmLabel: `Delete ${ids.length}`,
    danger: true,
    onConfirm: () => run({ action: 'delete' }, 'deleted', `Deleting ${ids.length} draft${ids.length === 1 ? '' : 's'}`)
  });

  const selectClass = 'text-xs border border-border rounded-md bg-white text-navy px-2 py-1 focus:outline-none focus:ring-2 focus:ring-navy/15 disabled:opacity-50';

  return (
    <div className="flex flex-wrap items-center gap-2 bg-navy-soft px-3 py-2 rounded-lg mb-4">
      <span className="text-xs font-bold text-navy">
        {ids.length} selected
        {hiddenCount > 0 && <span className="font-normal text-muted"> (+{hiddenCount} hidden by filters, left out)</span>}
      </span>

      <span className="w-px h-5 bg-border mx-1" />

      <select
        value={status}
        onChange={(e) => { setStatus(e.target.value); if (e.target.value === 'approved') setIntern(KEEP); }}
        disabled={disabled}
        className={selectClass}
        aria-label="Move to status"
        title={isAdmin ? undefined : SENIOR_MOVES_HINT}
      >
        <option value={KEEP}>Status: keep as is</option>
        {(isAdmin ? MOVE_STATUSES : SENIOR_MOVE_STATUSES).map(s => <option key={s} value={s}>Move to {statusLabels[s]}</option>)}
      </select>
      {/* Approved drafts have no intern: choosing Approved puts this back to "keep". */}
      <select value={intern} onChange={(e) => setIntern(e.target.value)} disabled={disabled || status === 'approved'} className={selectClass} aria-label="Assign to intern">
        <option value={KEEP}>Intern: keep as is</option>
        {interns.map(i => <option key={i.id} value={String(i.id)}>Assign to {i.name}</option>)}
        <option value={UNASSIGN}>Clear intern</option>
      </select>
      <button
        type="button"
        onClick={applyMove}
        disabled={disabled || (status === KEEP && intern === KEEP)}
        className="text-xs bg-navy text-white hover:bg-navy/90 disabled:opacity-50 font-semibold px-3 py-1 rounded transition-all"
      >
        Apply
      </button>

      {isAdmin && (
        <>
          <span className="w-px h-5 bg-border mx-1" />
          <button type="button" onClick={onApprove} disabled={disabled} className="text-xs bg-green-success text-white hover:brightness-110 disabled:opacity-50 font-semibold px-3 py-1 rounded transition-all">
            Approve
          </button>
          <button type="button" onClick={onPublish} disabled={disabled} className="text-xs bg-orange text-white hover:bg-orange-hover disabled:opacity-50 font-semibold px-3 py-1 rounded transition-all">
            Publish
          </button>
        </>
      )}

      <span className="ml-auto flex items-center gap-2">
        <button type="button" onClick={deleteSelected} disabled={disabled} className="flex items-center gap-1 text-xs text-danger hover:text-danger-hover disabled:opacity-50 font-semibold px-1">
          <Trash2 className="w-3.5 h-3.5" /> Delete selected
        </button>
        <button type="button" onClick={onClear} disabled={busy} className="flex items-center gap-1 text-xs text-muted hover:text-navy font-semibold px-1" title="Clear selection">
          <X className="w-3.5 h-3.5" /> Clear
        </button>
      </span>
    </div>
  );
};
