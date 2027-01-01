import { useEffect, useId, useState } from 'react';
import { COPYSCAPE_RULES, copyscapePrice } from '../config/blogs';
import { useToast } from '../context/ToastContext';
import { getBlogSettings, saveBlogSettings } from '../services/blogsClient';
import { timeAgo } from '../utils/notificationFormat';
import { RULE_NAMES, ruleLine } from './copies';
import { card, input, primaryButton } from './styles';
import { TopicSettings } from './TopicSettings';

const EXAMPLE_WORDS = 1500;

function Copyscape({ settings, onSaved }) {
  const { copyscape, updatedAt, updatedBy } = settings;
  const [rule, setRule] = useState(copyscape.rule);
  const [limit, setLimit] = useState(String(copyscape.limit));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const toast = useToast();
  const id = useId();
  const changed = rule !== copyscape.rule || limit !== String(copyscape.limit);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const saved = await saveBlogSettings({ copyscape: { rule, limit: Number(limit) } });
      setLimit(String(saved.copyscape.limit));
      onSaved(saved);
      toast.success('Settings saved.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <form onSubmit={save} className={`${card} p-6 text-xs text-muted`}>
      <h2 className="text-base font-bold text-navy">Copied text (Copyscape)</h2>
      <p className="mt-1">Copyscape finds text that other websites already have. A blog of {EXAMPLE_WORDS.toLocaleString('en-IN')} words costs about ₹{Math.ceil(copyscapePrice(EXAMPLE_WORDS) * copyscape.inrPerUsd)} to check.</p>
      {!copyscape.ready && <p className="mt-3 rounded-lg border border-orange/30 bg-orange-soft px-3 py-2 text-navy">Copyscape isn&apos;t connected to Content Studio yet, so nothing is checked or paid for now. What you set here counts from the day it is.</p>}

      <fieldset className="mt-5" disabled={saving}>
        <legend className="text-xs font-semibold text-navy mb-2">Which new drafts are checked?</legend>
        <div className="space-y-2">
          {COPYSCAPE_RULES.map(key => (
            <label key={key} className="flex items-start gap-2 text-sm text-navy">
              <input type="radio" name={`${id}-rule`} value={key} checked={rule === key} onChange={() => setRule(key)} className="mt-1 accent-orange" />
              {RULE_NAMES[key]}
            </label>
          ))}
        </div>
      </fieldset>
      <p className="mt-3">Whatever you choose, anyone who edits a blog can have it checked with the button in its Checks tab.</p>

      <div className="mt-5">
        <label className="block text-xs font-semibold text-navy mb-1.5" htmlFor={`${id}-limit`}>Mark a blog for the Senior above</label>
        <div className="flex items-center gap-2 text-sm text-navy">
          <input id={`${id}-limit`} type="number" inputMode="numeric" min={1} max={99} step={1} required disabled={saving} value={limit} onChange={e => setLimit(e.target.value)} className={`${input} w-20!`} />% copied text
        </div>
      </div>

      <div className="mt-5 pt-4 border-t border-border space-y-1">
        <p>Now: {ruleLine(copyscape)}</p>
        <p>{copyscape.checked ? `${copyscape.checked} ${copyscape.checked === 1 ? 'draft' : 'drafts'} checked so far, ${copyscape.over} above ${copyscape.limit}%.` : 'No draft has been checked so far.'}</p>
        {updatedAt && <p>Last changed by {updatedBy || 'someone'}, {timeAgo(updatedAt)}.</p>}
      </div>
      {error && <p className="mt-4 text-danger" role="alert">{error}</p>}
      <button type="submit" className={`${primaryButton} mt-5`} disabled={!changed || saving}>{saving ? 'Saving…' : 'Save changes'}</button>
    </form>
  );
}

// Blogs > Settings, for the Admin.
export function SettingsTab() {
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    getBlogSettings().then(s => { if (!cancelled) setSettings(s); }, e => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, []);
  return (
    <div className="max-w-6xl w-full mx-auto px-6 py-8">
      <h1 className="text-2xl font-bold text-navy">Settings</h1>
      <p className="text-xs text-muted mt-1 mb-5">For the automated blogs. Only an Admin sees and changes these.</p>
      <div className="max-w-2xl space-y-6">
        <TopicSettings />
        {error ? <p className="text-sm text-danger" role="alert">{error}</p> : settings ? <Copyscape settings={settings} onSaved={setSettings} /> : <p className="text-sm text-muted">Loading…</p>}
      </div>
    </div>
  );
}
