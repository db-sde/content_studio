import { useEffect, useId, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { SCORE_PARTS, TOPIC_LIMITS, searchPriceUsd, siteName } from '../config/topics';
import { useToast } from '../context/ToastContext';
import { getTopicSettings, saveTopicSettings } from '../services/blogsClient';
import { timeAgo } from '../utils/notificationFormat';
import { card, input, label, primaryButton, secondaryButton } from './styles';

// A short list: what's on it, each with a button to take it off, and a field to add to it. `read` gives an entry the way it's stored, or ''.
function ListField({ name, hint, placeholder, entries, most, read, onChange }) {
  const [text, setText] = useState('');
  const id = useId();
  const entry = read(text);
  const add = () => {
    if (!entry) return;
    if (!entries.includes(entry)) onChange([...entries, entry]);
    setText('');
  };
  return (
    <div className="mt-5">
      <label className={label} htmlFor={id}>{name}</label>
      <p className="mb-2">{hint}</p>
      {entries.length > 0 && (
        <ul className="flex flex-wrap gap-2 mb-2">
          {entries.map(e => (
            <li key={e} className="inline-flex items-center gap-1.5 rounded-full bg-off border border-border pl-3 pr-1.5 py-1 font-semibold text-navy">
              {e}<button type="button" aria-label={`Remove ${e}`} className="p-0.5 text-muted hover:text-danger" onClick={() => onChange(entries.filter(other => other !== e))}><X className="w-3.5 h-3.5" aria-hidden="true" /></button>
            </li>
          ))}
        </ul>
      )}
      {entries.length < most && (
        <div className="flex gap-2">
          <input id={id} value={text} maxLength={100} placeholder={placeholder} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} className={input} />
          <button type="button" className={secondaryButton} disabled={!entry} onClick={add}><Plus className="w-3.5 h-3.5" aria-hidden="true" />Add</button>
        </div>
      )}
    </div>
  );
}

function NumberField({ name, hint, unit, value, min, max, onChange }) {
  const id = useId();
  return (
    <div>
      <label className={label} htmlFor={id}>{name}</label>
      <div className="flex items-center gap-2 text-sm text-navy">
        <input id={id} type="number" inputMode="numeric" min={min} max={max} step={1} required value={value} onChange={e => onChange(e.target.value)} className={`${input} w-20!`} />{unit}
      </div>
      {hint && <p className="mt-1">{hint}</p>}
    </div>
  );
}

const readSite = (text) => { const site = siteName(text); return site.startsWith('.') ? '' : site; };
const readWords = (text) => text.toLowerCase().replace(/\s+/g, ' ').trim();
const toLines = (list) => list.join('\n');
const fromLines = (text) => text.split(/[\n,]+/).map(line => line.trim()).filter(Boolean);
// The fields as they're typed: numbers are texts, and the long list is one text.
const asTyped = ({ competitors, seeds, otherSites, ignored, weights, threshold, topicsPerSearch, monthly }) => ({
  competitors, seeds, otherSites, monthly, ignored: toLines(ignored), threshold: String(threshold), topicsPerSearch: String(topicsPerSearch),
  weights: Object.fromEntries(Object.entries(weights).map(([key, weight]) => [key, String(weight)]))
});
const asStored = (typed) => ({
  ...typed, ignored: fromLines(typed.ignored), threshold: Number(typed.threshold), topicsPerSearch: Number(typed.topicsPerSearch),
  weights: Object.fromEntries(Object.entries(typed.weights).map(([key, weight]) => [key, Number(weight)]))
});

function Form({ settings, onSaved }) {
  const [typed, setTyped] = useState(() => asTyped(settings));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const toast = useToast();
  const id = useId();
  const set = (patch) => setTyped(now => ({ ...now, ...patch }));
  const changed = JSON.stringify(typed) !== JSON.stringify(asTyped(settings));
  const price = Math.round(searchPriceUsd(asStored(typed)) * settings.inrPerUsd);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const saved = await saveTopicSettings(asStored(typed));
      setTyped(asTyped(saved));
      onSaved(saved);
      toast.success('Settings saved.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  const check = (key, name, hint) => (
    <label className="flex items-start gap-2 text-sm text-navy">
      <input type="checkbox" checked={typed[key]} onChange={e => set({ [key]: e.target.checked })} className="mt-1 accent-orange" />
      <span>{name}<span className="block text-xs text-muted">{hint}</span></span>
    </label>
  );
  return (
    <form onSubmit={save} className={`${card} p-6 text-xs text-muted`}>
      <h2 className="text-base font-bold text-navy">Topics</h2>
      <p className="mt-1">Where Content Studio looks for new topics, and when a topic is worth writing.</p>
      {!settings.on && <p className="mt-3 rounded-lg border border-orange/30 bg-orange-soft px-3 py-2 text-navy">The search for topics isn&apos;t switched on yet, so nothing is searched or paid for. What you set here counts from the day it is.</p>}

      <fieldset disabled={saving}>
        <ListField
          name="Competitors" hint="Content Studio looks at what their blogs are found with on Google." placeholder="website.com" most={TOPIC_LIMITS.competitors}
          entries={typed.competitors} read={readSite} onChange={competitors => set({ competitors })}
        />
        <div className="mt-4">{check('otherSites', 'Count other websites that rank for a keyword, too', 'They join that topic\'s research without being added here.')}</div>
        <ListField
          name="Words to look for" hint="Content Studio also looks at what people search for around these." placeholder="online mba" most={TOPIC_LIMITS.seeds}
          entries={typed.seeds} read={readWords} onChange={seeds => set({ seeds })}
        />

        <div className="grid sm:grid-cols-2 gap-5 mt-5">
          <NumberField name="Worth writing from" unit="% on" value={typed.threshold} min={TOPIC_LIMITS.threshold[0]} max={TOPIC_LIMITS.threshold[1]} onChange={threshold => set({ threshold })} hint="How likely it has to be, as the decision model sees it." />
          <NumberField name="Topics in one search" unit="at most" value={typed.topicsPerSearch} min={1} max={TOPIC_LIMITS.topicsPerSearch} onChange={topicsPerSearch => set({ topicsPerSearch })} hint="Each one is looked into, which costs money." />
        </div>
        <div className="mt-5">{check('monthly', 'Repeat the search every month', 'At the start of each month, once somebody has started the first search.')}</div>

        <details className="mt-5 border-t border-border pt-4">
          <summary className="cursor-pointer font-semibold text-navy">How much each part counts in the score</summary>
          <div className="grid grid-cols-2 gap-4 mt-3">
            {SCORE_PARTS.map(({ key, name }) => <NumberField key={key} name={name} value={typed.weights[key]} min={0} max={100} onChange={weight => set({ weights: { ...typed.weights, [key]: weight } })} />)}
          </div>
        </details>
        <details className="mt-4 border-t border-border pt-4">
          <summary className="cursor-pointer font-semibold text-navy">Websites that never count as competitors ({fromLines(typed.ignored).length})</summary>
          <label className="sr-only" htmlFor={`${id}-ignored`}>Websites that never count, one on each line</label>
          <p className="my-2">One on each line. “.ac.in” stands for every website that ends like that. Universities&apos; own websites never count anyway.</p>
          <textarea id={`${id}-ignored`} rows={8} value={typed.ignored} onChange={e => set({ ignored: e.target.value })} className={input} />
        </details>
      </fieldset>

      <div className="mt-5 pt-4 border-t border-border space-y-1">
        <p>With these settings a search costs at most about <strong className="text-navy">₹{price.toLocaleString('en-IN')}</strong>.</p>
        {settings.updatedAt && <p>Last changed by {settings.updatedBy || 'someone'}, {timeAgo(settings.updatedAt)}.</p>}
      </div>
      {error && <p className="mt-4 text-danger" role="alert">{error}</p>}
      <button type="submit" className={`${primaryButton} mt-5`} disabled={!changed || saving}>{saving ? 'Saving…' : 'Save changes'}</button>
    </form>
  );
}

// Blogs > Settings: how topics are found and scored.
export function TopicSettings() {
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    getTopicSettings().then(s => { if (!cancelled) setSettings(s); }, e => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, []);
  if (error) return <p className="text-sm text-danger" role="alert">{error}</p>;
  return settings ? <Form settings={settings} onSaved={setSettings} /> : <p className="text-sm text-muted">Loading…</p>;
}
