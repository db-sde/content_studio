import { useEffect, useState } from 'react';
import { X, Search, Plus, Pencil, ChevronDown } from 'lucide-react';
import * as api from '../services/universitiesClient';
import { UNIVERSITY_MODE_LABELS, universityNameKey } from '../config/universities';

// Admin only: the shared university and program list every page picks its university from (see
// config/universities.js). Nothing is deleted here - an inactive university isn't offered any more,
// and the pages that already have it keep it. `onChange` hands App.jsx the new list.
const inputClass = 'w-full text-xs text-navy border border-border rounded-md px-2.5 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-navy/15 disabled:opacity-50';
const smallButton = 'inline-flex items-center gap-1 text-[11px] font-semibold text-navy hover:text-orange disabled:opacity-40';
const primaryButton = 'inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-navy text-white text-xs font-bold disabled:opacity-40';

// Shared by every form and button here: a busy flag and the error to show.
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e.message || 'Could not save');
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function Labelled({ label, hint, children }) {
  return (
    <label className="block">
      <span className="block text-[11px] font-semibold text-navy mb-1">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted mt-1">{hint}</span>}
    </label>
  );
}

const Tag = ({ children, muted }) => (
  <span className={`text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full ${muted ? 'bg-off text-muted' : 'bg-navy-soft text-navy'}`}>{children}</span>
);

function UniversityForm({ university, onSave, onCancel }) {
  const [officialName, setOfficialName] = useState(university?.officialName || '');
  const [shortName, setShortName] = useState(university?.shortName || '');
  const [aliases, setAliases] = useState((university?.aliases || []).join('\n'));
  const [mode, setMode] = useState(university?.mode || 'online');
  const { busy, error, run } = useAction();

  const submit = (e) => {
    e.preventDefault();
    run(() => onSave({ officialName, shortName, aliases: aliases.split('\n').map(a => a.trim()).filter(Boolean), mode }));
  };
  return (
    <form onSubmit={submit} className="rounded-xl border border-border bg-off/60 p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
      <Labelled label="Official name">
        <input className={inputClass} value={officialName} onChange={(e) => setOfficialName(e.target.value)} required autoFocus />
      </Labelled>
      <Labelled label="Name on pages" hint={university
        ? 'Used for pages picked from now on. Pages that already have this university keep the name they have.'
        : 'Goes into the WordPress title and university tag, e.g. "Amity University Online".'}
      >
        <input className={inputClass} value={shortName} onChange={(e) => setShortName(e.target.value)} required />
      </Labelled>
      <Labelled label="Other names" hint="One per line: short forms and spellings people type, e.g. LPU.">
        <textarea className={inputClass} rows={3} value={aliases} onChange={(e) => setAliases(e.target.value)} />
      </Labelled>
      <Labelled label="Mode">
        <select className={inputClass} value={mode} onChange={(e) => setMode(e.target.value)}>
          {Object.entries(UNIVERSITY_MODE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </Labelled>
      <div className="sm:col-span-2 flex items-center gap-3">
        <button type="submit" disabled={busy} className={primaryButton}>{busy ? 'Saving…' : university ? 'Save' : 'Add university'}</button>
        <button type="button" onClick={onCancel} className={smallButton}>Cancel</button>
        {error && <span className="text-xs text-danger" role="alert">{error}</span>}
      </div>
    </form>
  );
}

// One university's programs and specializations, loaded when its row is opened.
function Programs({ university }) {
  const [programs, setPrograms] = useState(null);
  const [program, setProgram] = useState('');
  const [specialization, setSpecialization] = useState('');
  const [mode, setMode] = useState(university.mode === 'distance' ? 'distance' : 'online');
  const { busy, error, run } = useAction();
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api.listPrograms(university.id)
      .then(list => { if (!cancelled) setPrograms(list); })
      .catch(e => { if (!cancelled) setLoadError(e.message); });
    return () => { cancelled = true; };
  }, [university.id]);

  const add = (e) => {
    e.preventDefault();
    run(async () => {
      await api.addProgram(university.id, { program, specialization, mode });
      setPrograms(await api.listPrograms(university.id));
      setSpecialization('');
    });
  };
  const setStatus = (p, status) => run(async () => {
    const updated = await api.updateProgram(university.id, p.id, { status });
    setPrograms(list => list.map(x => (x.id === updated.id ? updated : x)));
  });

  if (loadError) return <p className="text-xs text-danger">{loadError}</p>;
  if (!programs) return <p className="text-xs text-muted">Loading programs…</p>;

  const groups = new Map();
  for (const p of programs) {
    const key = `${p.program} · ${UNIVERSITY_MODE_LABELS[p.mode]}`;
    groups.set(key, [...(groups.get(key) || []), p]);
  }
  return (
    <div className="space-y-3">
      {!programs.length && <p className="text-xs text-muted">No programs yet.</p>}
      {[...groups.entries()].map(([name, list]) => (
        <div key={name}>
          <p className="text-xs font-bold text-navy mb-1">{name}</p>
          <div className="flex flex-wrap gap-1.5">
            {list.map(p => (
              <span key={p.id} className={`inline-flex items-center gap-1.5 text-[11px] border border-border rounded-full pl-2.5 pr-1.5 py-0.5 bg-white ${p.status === 'inactive' ? 'text-muted line-through' : 'text-navy'}`}>
                {p.specialization || 'The program itself'}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setStatus(p, p.status === 'active' ? 'inactive' : 'active')}
                  aria-label={`${p.status === 'active' ? 'Make inactive' : 'Make active'}: ${p.program} ${p.specialization || ''}`}
                  title={p.status === 'active' ? 'Make inactive' : 'Make active'}
                  className="text-muted hover:text-orange disabled:opacity-40"
                >
                  {p.status === 'active' ? <X className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                </button>
              </span>
            ))}
          </div>
        </div>
      ))}
      <form onSubmit={add} className="flex flex-wrap items-center gap-2">
        <input className={`${inputClass} sm:w-36`} value={program} onChange={(e) => setProgram(e.target.value)} placeholder="Program, e.g. MBA" aria-label="Program" required />
        <input className={`${inputClass} sm:w-56`} value={specialization} onChange={(e) => setSpecialization(e.target.value)} placeholder="Specialization (optional)" aria-label="Specialization, optional" />
        <select className={`${inputClass} sm:w-28`} value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Mode">
          <option value="online">Online</option>
          <option value="distance">Distance</option>
        </select>
        <button type="submit" disabled={busy} className={primaryButton}><Plus className="w-3.5 h-3.5" /> Add</button>
        {error && <span className="text-xs text-danger" role="alert">{error}</span>}
      </form>
    </div>
  );
}

function UniversityRow({ university, onUpdate }) {
  const [editing, setEditing] = useState(false);
  const [showPrograms, setShowPrograms] = useState(false);
  const { busy, error, run } = useAction();
  const isActive = university.status === 'active';

  if (editing) {
    return (
      <UniversityForm
        university={university}
        onCancel={() => setEditing(false)}
        onSave={async (changes) => { await onUpdate(university.id, changes); setEditing(false); }}
      />
    );
  }
  return (
    <div className={`rounded-xl border border-border px-4 py-3 ${isActive ? 'bg-white' : 'bg-off/60'}`}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-navy flex flex-wrap items-center gap-2">
            {university.shortName}
            <Tag>{UNIVERSITY_MODE_LABELS[university.mode]}</Tag>
            {!isActive && <Tag muted>Inactive</Tag>}
          </p>
          <p className="text-xs text-muted">{university.officialName}{university.modeNote ? ` · ${university.modeNote}` : ''}</p>
          {university.aliases.length > 0 && <p className="text-[11px] text-muted/80 mt-0.5">Also: {university.aliases.join(' · ')}</p>}
        </div>
        <div className="flex items-center gap-3 shrink-0 pt-0.5">
          <button type="button" onClick={() => setShowPrograms(v => !v)} aria-expanded={showPrograms} className={smallButton}>
            Programs <ChevronDown className={`w-3 h-3 transition-transform ${showPrograms ? 'rotate-180' : ''}`} />
          </button>
          <button type="button" onClick={() => setEditing(true)} className={smallButton}><Pencil className="w-3 h-3" /> Edit</button>
          <button type="button" disabled={busy} onClick={() => run(() => onUpdate(university.id, { status: isActive ? 'inactive' : 'active' }))} className={smallButton}>
            {isActive ? 'Make inactive' : 'Make active'}
          </button>
        </div>
      </div>
      {error && <p className="text-xs text-danger mt-2" role="alert">{error}</p>}
      {showPrograms && <div className="mt-3 pt-3 border-t border-border"><Programs university={university} /></div>}
    </div>
  );
}

const byName = (a, b) => a.shortName.localeCompare(b.shortName);

export function UniversitiesPanel({ universities, onChange, onClose }) {
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);

  // Inactive ones are listed too, so they can be found and made active again.
  const key = universityNameKey(query);
  const shown = universities.filter(u => !key || [u.shortName, u.officialName, ...u.aliases].some(name => universityNameKey(name).includes(key)));

  const add = async (fields) => {
    const university = await api.addUniversity(fields);
    onChange(list => [...list, university].sort(byName));
    setAdding(false);
  };
  const update = async (id, changes) => {
    const university = await api.updateUniversity(id, changes);
    onChange(list => list.map(u => (u.id === id ? university : u)).sort(byName));
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6">
      <div className="bg-white rounded-2xl max-w-4xl w-full h-[90vh] flex flex-col shadow-2xl border border-border">
        <div className="flex justify-between items-start gap-4 px-6 py-4 border-b border-border shrink-0">
          <div>
            <h3 className="text-lg font-extrabold text-navy uppercase tracking-wide">Universities</h3>
            <p className="text-xs text-muted mt-1 max-w-2xl">
              The list every page picks its university from. An inactive university isn&apos;t offered for new pages; pages that already have it keep it.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close Universities" className="p-1.5 text-muted hover:text-navy rounded hover:bg-off transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 px-6 py-3 border-b border-border shrink-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a university" aria-label="Find a university" className={`${inputClass} pl-7 sm:w-64`} />
          </div>
          <button type="button" disabled={adding} onClick={() => setAdding(true)} className={primaryButton}><Plus className="w-3.5 h-3.5" /> Add university</button>
          <p className="text-[11px] text-muted ml-auto">
            {universities.filter(u => u.status === 'active').length} active · {universities.filter(u => u.status !== 'active').length} inactive
          </p>
        </div>

        <div className="flex-1 overflow-y-auto styled-scrollbar px-6 py-4 space-y-2">
          {adding && <UniversityForm onSave={add} onCancel={() => setAdding(false)} />}
          {shown.map(u => <UniversityRow key={u.id} university={u} onUpdate={update} />)}
          {!shown.length && <p className="text-xs text-muted">No university matches.</p>}
        </div>
      </div>
    </div>
  );
}
