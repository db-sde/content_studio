import { useState } from 'react';
import { NoteDialog } from './parts';
import { counted, isChange, newestFirst } from './styleRules';
import { card, link } from './styles';

const dayOf = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

const STATES = {
  new: ['New', 'bg-green-soft text-green-success'],
  changed: ['Changed', 'bg-info-soft text-info'],
  same: ['Same', 'bg-off text-muted']
};

function Changes({ rules, number }) {
  return (
    <>
      <h3 className="text-sm font-bold text-navy">What changes in version {number}</h3>
      <ul className="mt-1">
        {newestFirst(rules).map(({ rule, state, was, examples }) => (
          <li key={rule} className="py-2.5 border-b border-border last:border-0 last:pb-0">
            <div className="flex items-start gap-2">
              <p className="flex-1 min-w-0 text-navy wrap-break-word">{rule}</p>
              <span className={`shrink-0 text-[11px] font-semibold px-2 py-0.5 rounded-full ${STATES[state][1]}`}>{STATES[state][0]}</span>
            </div>
            {was && <p className="mt-1 wrap-break-word">Until now: {was}</p>}
            {state !== 'same' && <p className="mt-1">From {counted(examples.length, 'example', 'examples')}</p>}
          </li>
        ))}
      </ul>
    </>
  );
}

// The style in use and the proposed one, next to each other, with the rules for blogs. `onTakeBack(id, message)` goes back to
// the rules before the newest change; it may fail.
export function StyleVersions({ style: { inUse, proposal, lastTurnedOn }, onTakeBack }) {
  const [asking, setAsking] = useState(false);
  const found = proposal?.rules && !proposal.running ? proposal : null;
  const proposed = found?.rules.some(isChange) ? found : null;
  return (
    <section className={`${card} p-5 space-y-4`} aria-label="Versions of the writing style">
      <div className="grid grid-cols-2 gap-3">
        <div className={proposed ? '' : 'col-span-2'}>
          <h2>{proposed ? 'In use' : 'Writing style in use'}</h2>
          <p className="mt-1 text-lg font-bold text-navy">Version {inUse.number}</p>
          {inUse.since && <p>Since {dayOf(inUse.since)}</p>}
        </div>
        {proposed && (
          <div className="rounded-lg bg-orange-soft px-3 py-2 -my-2">
            <h2 className="font-semibold text-orange">Proposed</h2>
            <p className="mt-1 text-lg font-bold text-navy">Version {inUse.number + 1}</p>
            <p>{counted(proposed.examples, 'new example', 'new examples')}</p>
          </div>
        )}
      </div>
      {found && !proposed && <p className="rounded-lg border border-border bg-off px-3 py-2 text-navy">Claude found no new rule in {counted(found.examples, 'example', 'examples')}, so there&apos;s nothing to turn on.</p>}
      <div className="border-t border-border pt-4">
        {proposed ? <Changes rules={proposed.rules} number={inUse.number + 1} /> : (
          <>
            <h3 className="text-sm font-bold text-navy">Rules for blogs</h3>
            {inUse.rules.length ? (
              <ul className="mt-1">{inUse.rules.map(rule => <li key={rule} className="py-2.5 border-b border-border last:border-0 last:pb-0 text-navy wrap-break-word">{rule}</li>)}</ul>
            ) : <p className="mt-2">None yet. Blogs follow the same style as the pages.</p>}
            {inUse.rules.length > 0 && <p className="mt-3">They count for blogs only. The pages don&apos;t follow them.</p>}
          </>
        )}
      </div>
      {!proposal?.rules && !proposal?.running && lastTurnedOn && (
        <div>
          <button type="button" className={link} onClick={() => setAsking(true)}>Go back to the rules before version {lastTurnedOn.number}</button>
          {asking && (
            <NoteDialog
              title={`Go back to the rules before version ${lastTurnedOn.number}?`}
              hint={`The rules for blogs become the ones before it, as version ${inUse.number + 1}. The examples behind version ${lastTurnedOn.number} are new ones again. Blogs that are written already don't change.`}
              confirmLabel="Go back" onClose={() => setAsking(false)}
              onConfirm={async () => { await onTakeBack(lastTurnedOn.id, `Version ${inUse.number + 1} is on, with the rules from before version ${lastTurnedOn.number}.`); setAsking(false); }}
            />
          )}
        </div>
      )}
    </section>
  );
}
