import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, RotateCw } from 'lucide-react';
import * as api from '../services/knowledgeBaseClient';
import { groupFacts } from '../utils/knowledgeBaseFacts';
import { timeAgo } from '../utils/notificationFormat';
import { useActivePolling, LIST_POLL_INTERVAL_MS } from '../utils/useActivePolling';

// Admin only: what the knowledge base has read from the team's Google Docs, which docs it couldn't read, and
// which facts need a person to look at them. The docs themselves are only ever changed in Google Drive.

const PAGE_TYPES = [
  ['university', 'University'], ['course', 'Course'], ['specialization', 'Specialization'], ['blog', 'Blog'], ['category', 'Category']
];
const TYPE_NAMES = Object.fromEntries(PAGE_TYPES);
const FACTS_AT_ONCE = 100;
const POLL_WHILE_SYNCING_MS = 10 * 1000;

const card = 'bg-white border border-border rounded-xl shadow-soft';
const th = 'px-4 py-2.5 text-left text-[11px] font-semibold text-muted bg-off border-y border-border';
const td = 'px-4 py-3 text-xs text-navy align-top border-b border-border';
const link = 'font-semibold text-orange hover:underline';

const count = (n) => n.toLocaleString('en-IN');
const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
const dayOf = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

const STATUS = {
  conflict: ['Conflict', 'bg-danger-soft text-danger'],
  no_source: ['No source', 'bg-orange-soft text-orange'],
  matches: ['Matches source', 'bg-green-soft text-green-success']
};

function OpenPage({ page, onOpenDraft, onOpenBlog }) {
  if (page.driveFileId) {
    return <a className={link} href={`https://docs.google.com/document/d/${encodeURIComponent(page.driveFileId)}/edit`} target="_blank" rel="noreferrer">Open doc</a>;
  }
  if (page.blogId) return <button type="button" className={link} onClick={() => onOpenBlog(page.blogId)}>Open blog</button>;
  return <button type="button" className={link} onClick={() => onOpenDraft(page.draftId)}>Open page</button>;
}

function Figure({ label, value, children }) {
  return (
    <div className={`${card} px-5 py-4`}>
      <p className="text-[11px] font-semibold text-muted">{label}</p>
      <p className="text-2xl font-bold text-navy mt-1">{count(value)}</p>
      <p className="text-[11px] text-muted mt-1">{children}</p>
    </div>
  );
}

function PageTypes({ pageTypes }) {
  const byType = Object.fromEntries(pageTypes.map(t => [t.pageType, t]));
  return (
    <section className={`${card} overflow-hidden`}>
      <h2 className="px-5 py-4 text-sm font-bold text-navy">Docs by page type</h2>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr>
              <th className={th}>Page type</th>
              <th className={`${th} text-right`}>Docs</th>
              <th className={`${th} text-right`}>Indexed</th>
              <th className={`${th} text-right`}>Live on WordPress</th>
              <th className={th}>Last change</th>
            </tr>
          </thead>
          <tbody>
            {PAGE_TYPES.map(([type, name]) => {
              const row = byType[type] || { total: 0, indexed: 0, live: 0 };
              return (
                <tr key={type}>
                  <td className={`${td} font-semibold whitespace-nowrap`}>
                    {name}
                    {type === 'category' && <span className="ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-off text-muted">Reference only</span>}
                  </td>
                  <td className={`${td} text-right`}>{count(row.total)}</td>
                  <td className={`${td} text-right`}>{count(row.indexed)}</td>
                  <td className={`${td} text-right`}>{count(row.live)}</td>
                  <td className={td}>{row.lastChangedAt ? `${dayOf(row.lastChangedAt)} · ${row.lastTitle}` : '–'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function FactRow({ row, busy, onCheck, onOpenDraft }) {
  const [label, colours] = STATUS[row.status];
  return (
    <tr>
      <td className={`${td} font-semibold`}>{row.name}</td>
      <td className={td} colSpan={2}>
        <ul className="space-y-3">
          {row.facts.map(fact => (
            <li key={fact.id} className="grid grid-cols-2 gap-x-8">
              <div>
                <p className="font-medium">{fact.value}{fact.year ? ` (${fact.year})` : ''}</p>
                <p className="text-[11px] text-muted mt-0.5">“{fact.quote}”</p>
              </div>
              <div className="text-muted">
                <p>{fact.pageTitle}</p>
                <p className="mt-0.5 flex flex-wrap gap-x-3">
                  <OpenPage page={fact} onOpenDraft={onOpenDraft} />
                  {fact.checkedAt ? (
                    <span>
                      <Check className="inline w-3 h-3 text-green-success" aria-hidden="true" /> Checked {dayOf(fact.checkedAt)}{fact.checkedBy ? ` by ${fact.checkedBy}` : ''}{' '}
                      <button type="button" className={link} disabled={busy} onClick={() => onCheck(fact, false)}>Undo</button>
                    </span>
                  ) : fact.status !== 'no_source' && (
                    <button type="button" className={link} disabled={busy} onClick={() => onCheck(fact, true)}>Mark as checked</button>
                  )}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </td>
      <td className={td}><span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${colours}`}>{label}</span></td>
    </tr>
  );
}

function Facts({ totals, onChanged, onOpenDraft }) {
  const toLookAt = totals.conflicts + totals.noSource;
  const [view, setView] = useState('to-look-at');
  const [limit, setLimit] = useState(FACTS_AT_ONCE);
  const [facts, setFacts] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => api.listFacts({ view, limit }), [view, limit]);
  // Again whenever the totals say that something changed.
  const { total, checked, noSource, conflicts } = totals;
  useEffect(() => {
    let cancelled = false;
    load()
      .then(list => { if (!cancelled) { setFacts(list); setError(''); } })
      .catch(e => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [load, total, checked, noSource, conflicts]);

  const show = (next) => {
    if (next === view) return;
    setView(next);
    setLimit(FACTS_AT_ONCE);
    setFacts(null);
  };
  const check = async (fact, isChecked) => {
    setBusy(true);
    setError('');
    try {
      await api.setFactChecked(fact.id, isChecked);
      await onChanged();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const tab = (key, name, n) => (
    <button
      type="button"
      aria-pressed={view === key}
      onClick={() => show(key)}
      className={`px-3 py-1.5 rounded-full text-xs font-bold ${view === key ? 'bg-navy text-white' : 'bg-off text-muted hover:text-navy'}`}
    >
      {name} {count(n)}
    </button>
  );
  return (
    <section className={`${card} overflow-hidden`}>
      <div className="flex flex-wrap items-center gap-2 px-5 py-4">
        <h2 className="text-sm font-bold text-navy flex-1">Facts</h2>
        {tab('all', 'All', total)}
        {tab('to-look-at', 'To look at', toLookAt)}
      </div>
      {error && <p className="px-5 pb-4 text-xs text-danger" role="alert">{error}</p>}
      {!facts && !error && <p className="px-5 pb-5 text-xs text-muted">Loading…</p>}
      {facts?.length === 0 && <p className="px-5 pb-5 text-xs text-muted">{total ? 'Nothing to look at.' : 'No facts yet.'}</p>}
      {facts?.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] table-fixed">
            <thead>
              <tr><th className={`${th} w-[24%]`}>Fact</th><th className={th}>Value</th><th className={th}>Found in</th><th className={`${th} w-36`}>Status</th></tr>
            </thead>
            <tbody>
              {groupFacts(facts).map(row => <FactRow key={row.key} row={row} busy={busy} onCheck={check} onOpenDraft={onOpenDraft} />)}
            </tbody>
          </table>
        </div>
      )}
      {facts?.length >= limit && (
        <button type="button" className={`${link} block px-5 py-3 text-xs`} onClick={() => setLimit(limit + FACTS_AT_ONCE)}>Show more</button>
      )}
      <p className="px-5 py-4 text-[11px] text-muted">
        To fix a fact, correct it in its doc. The doc is read again within about 15 minutes, and its facts usually within an hour or two. If two pages differ and both are right, mark both as checked.
      </p>
    </section>
  );
}

function Problem({ title, reason, children }) {
  return (
    <li className="flex gap-2.5 py-3 border-t border-border">
      <AlertTriangle className="w-4 h-4 text-danger shrink-0 mt-0.5" aria-hidden="true" />
      <div className="text-xs min-w-0">
        <p className="font-semibold text-navy break-words">{title}</p>
        <p className="text-muted mt-0.5">{reason}</p>
        {children && <p className="mt-1">{children}</p>}
      </div>
    </li>
  );
}

function Problems({ problems, lockedFolders, leftOut, onOpenDraft, onOpenBlog }) {
  const total = problems.total + lockedFolders.length + leftOut.length;
  const notShown = problems.total - problems.pages.length;
  return (
    <section className={`${card} p-5`}>
      <h2 className="text-sm font-bold text-navy mb-3">
        Docs to fix {total > 0 && <span className="ml-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-danger-soft text-danger">{count(total)}</span>}
      </h2>
      {!total && <p className="text-xs text-muted">None. Every doc could be read.</p>}
      <ul>
        {lockedFolders.map(folder => (
          <Problem key={folder.id} title={`${TYPE_NAMES[folder.pageType] || folder.pageType} folder`} reason="Content Studio can't open this folder. Its owner needs to share it with Content Studio's Google login.">
            <a className={link} href={`https://drive.google.com/drive/folders/${encodeURIComponent(folder.id)}`} target="_blank" rel="noreferrer">Open folder</a>
          </Problem>
        ))}
        {problems.pages.map(page => <Problem key={page.id} title={page.title} reason={page.reason}><OpenPage page={page} onOpenDraft={onOpenDraft} onOpenBlog={onOpenBlog} /></Problem>)}
        {leftOut.map((row, i) => <Problem key={i} title={row.title || 'A row with no name'} reason={row.reason} />)}
      </ul>
      {notShown > 0 && <p className="pt-3 border-t border-border text-xs text-muted">And {count(notShown)} more.</p>}
    </section>
  );
}

export const KnowledgeBasePanel = ({ onOpenDraft, onOpenBlog }) => {
  const [kb, setKb] = useState(null);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      setKb(await api.getKnowledgeBase());
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, []);
  useActivePolling(refresh, kb?.syncing ? POLL_WHILE_SYNCING_MS : LIST_POLL_INTERVAL_MS, { immediate: !kb });

  const sync = async () => {
    setKb(now => ({ ...now, syncing: true }));
    try {
      setKb(await api.syncNow());
      setError('');
    } catch (e) {
      setError(e.message);
      refresh();
    }
  };

  const sum = (key) => kb.pageTypes.reduce((n, t) => n + t[key], 0);
  return (
    <div className="max-w-6xl w-full mx-auto px-6 py-8">
      <div className="flex flex-wrap items-end gap-4 mb-6">
        <div className="flex-1 min-w-64">
          <h1 className="text-2xl font-bold text-navy">Knowledge base</h1>
          <p className="text-sm text-muted mt-1">Built from your Google Drive docs. Every blog takes its facts and internal links from here.</p>
        </div>
        {kb?.configured && (
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted" role="status">
              {kb.syncing ? 'Syncing…' : kb.asked ? 'Sync asked for, usually starts within 15 minutes' : kb.lastSyncedAt ? `Last synced ${timeAgo(kb.lastSyncedAt)}` : 'Not synced yet'}
            </span>
            <button
              type="button"
              onClick={sync}
              disabled={kb.syncing || kb.asked}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border-strong bg-white text-xs font-bold text-navy hover:border-navy disabled:opacity-50"
            >
              <RotateCw className={`w-3.5 h-3.5 ${kb.syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
              Sync now
            </button>
          </div>
        )}
      </div>

      {error && <p className="mb-4 text-xs text-danger" role="alert">{error}</p>}
      {!kb && !error && <p className="text-sm text-muted">Loading…</p>}
      {kb && !kb.configured && (
        <div className={`${card} p-6 text-sm text-muted`}>
          The knowledge base isn&apos;t switched on yet. It starts once the server has the content sheet, the Google Drive folders and the Gemini key.
        </div>
      )}

      {kb?.configured && (
        <>
          {kb.problem && !kb.syncing && (
            <p className="mb-4 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-xs text-navy" role="alert">
              <strong>The last sync had a problem.</strong> {kb.problem}
            </p>
          )}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Figure label="Docs indexed" value={sum('indexed')}>of {plural(sum('total'), 'doc')}{sum('failed') > 0 && ` · ${count(sum('failed'))} failed`}</Figure>
            <Figure label="Facts extracted" value={kb.facts.total}>{count(kb.facts.checked)} checked by a person{kb.readingFacts && ' · still reading'}</Figure>
            <Figure label="Facts to look at" value={kb.facts.conflicts + kb.facts.noSource}>{plural(kb.facts.conflicts, 'conflict')}, {count(kb.facts.noSource)} with no source</Figure>
            <Figure label="Live on WordPress" value={sum('live')}>Internal links only go to these pages</Figure>
          </div>
          <div className="grid lg:grid-cols-[minmax(0,1fr)_320px] gap-6 mt-6 items-start">
            <div className="space-y-6 min-w-0">
              <PageTypes pageTypes={kb.pageTypes} />
              <Facts totals={kb.facts} onChanged={refresh} onOpenDraft={onOpenDraft} />
            </div>
            <div className="space-y-6 min-w-0">
              <Problems problems={kb.problems} lockedFolders={kb.lockedFolders} leftOut={kb.leftOut} onOpenDraft={onOpenDraft} onOpenBlog={onOpenBlog} />
              <section className={`${card} p-5`}>
                <h2 className="text-sm font-bold text-navy mb-2">How it stays up to date</h2>
                <p className="text-xs text-muted leading-relaxed">
                  Content Studio reads the docs in your content sheet and Drive folders. When a doc changes, only that doc is read again, usually within 15 minutes.
                  Pages that have no doc, like most University pages, are taken from Content Studio once they&apos;re approved. A page or blog you publish is added too, usually within 15 minutes.
                </p>
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
