import { Loader2 } from 'lucide-react';

// Shown above the Saved Drafts table while a bulk action runs (moving, assigning, approving,
// publishing or deleting several drafts): what's happening, how far it's got, and that it can take a
// while - publishing goes one draft at a time to WordPress. `progress`: { label, done, total }.
export const BulkProgress = ({ progress }) => {
  if (!progress) return null;
  const { label, done = 0, total = 0 } = progress;
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div role="status" aria-live="polite" className="mb-4 rounded-lg border border-navy/15 bg-navy-soft px-4 py-3">
      <div className="flex items-center gap-2.5">
        <Loader2 className="w-4 h-4 text-navy animate-spin shrink-0" aria-hidden="true" />
        <span className="text-sm font-semibold text-navy">{label}…</span>
        {total > 0 && <span className="ml-auto text-xs font-bold text-navy tabular-nums">{done} of {total}</span>}
      </div>
      {total > 0 && (
        <div className="mt-2 h-1.5 rounded-full bg-white overflow-hidden">
          <div className="h-full bg-orange rounded-full transition-[width] duration-300" style={{ width: `${Math.max(pct, 3)}%` }} />
        </div>
      )}
      <p className="mt-1.5 text-[11px] text-muted">This can take a minute for many drafts - keep this tab open until it finishes.</p>
    </div>
  );
};
