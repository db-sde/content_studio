import { useId, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { isOwnPage } from '../config/blogs';
import { VERDICTS, isSure } from '../config/topics';
import { useToast } from '../context/ToastContext';
import { addCompetitor } from '../services/blogsClient';
import { timeAgo } from '../utils/notificationFormat';
import { NEXT_RUN } from './boardRules';
import { Results, Tile } from './Brief';
import { angleText, decisionOf, lengthLine, pageLine, searchesLine, stepLines } from './topicRules';
import { card, link, primaryButton } from './styles';

// What Content Studio found out about a topic (server/blogTopics/steps.js), as cards on its page.

// How far it is, while it's being looked into or can't go on.
export function TopicChecking({ research, threshold, here, busy, onTryAgain }) {
  const { running, problem, stopped } = research;
  const lines = stepLines(research, threshold);
  const done = lines.filter(step => step.state === 'done').length;
  return (
    <section className={`${card} p-6 mb-6`} aria-label="Checks of this topic">
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <h2 className="text-sm font-bold text-navy">{running ? 'Checking the topic' : 'The checks aren\'t finished'}</h2>
        <span className="text-[11px] text-muted" role="status">{done} of {lines.length}</span>
      </div>
      <ol className="space-y-3">
        {lines.map(({ key, name, state, line }) => (
          <li key={key} className="flex gap-3 text-xs">
            <span className={`w-5 h-5 shrink-0 rounded-full inline-flex items-center justify-center ${state === 'done' ? 'bg-green-soft text-green-success' : state === 'now' ? 'bg-orange-soft text-orange' : 'bg-off border border-border'}`} aria-hidden="true">
              {state === 'done' && <Check className="w-3 h-3" />}{state === 'now' && <Loader2 className="w-3 h-3 animate-spin" />}
            </span>
            <span className="min-w-0"><span className={`block font-semibold ${state === 'later' ? 'text-muted' : 'text-navy'}`}>{name}</span>{line && <span className="block text-muted mt-0.5">{line}{state === 'now' && '…'}</span>}</span>
          </li>
        ))}
      </ol>
      {running && <p className="mt-5 text-xs text-muted">This takes a minute or two. You don&apos;t have to wait here: the topic is in the list of topic suggestions.</p>}
      {!running && problem && <p className="mt-5 text-xs text-danger" role="alert">{problem}{!stopped && ' It\'s tried again by itself.'}</p>}
      {!running && !problem && <p className="mt-5 text-xs text-muted">Content Studio goes on {NEXT_RUN}.</p>}
      {!running && (problem || here) && <button type="button" className={`${primaryButton} mt-4`} disabled={busy} onClick={onTryAgain}>{busy ? 'One moment…' : problem ? 'Try again' : 'Go on now'}</button>}
    </section>
  );
}

const CardTitle = ({ title, children }) => <div className="flex flex-wrap items-baseline gap-x-2 mb-3"><h2 className="text-sm font-bold text-navy">{title}</h2>{children && <span className="text-[11px] text-muted">{children}</span>}</div>;

const BOX = { worth: 'bg-green-soft text-green-success', unsure: 'bg-orange-soft text-orange', skip: 'bg-off text-muted' };
export function DecisionCard({ steps: { decision, pages, angles }, threshold }) {
  const { verdict } = decisionOf({ ...decision, taken: pages.taken }, threshold);
  const same = pages.closest.find(page => page.same);
  return (
    <section className={`${card} p-5`}>
      <CardTitle title="Decision" />
      <div className={`rounded-lg px-4 py-3 flex items-baseline gap-2 ${BOX[verdict]}`}>
        <span className="text-2xl font-bold">{Math.round(decision.probability * 100)}%</span><span className="text-xs font-semibold">likely worth writing</span>
      </div>
      <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
        <div className="flex gap-1"><dt>We say:</dt><dd className="font-semibold text-navy">{VERDICTS[verdict]}</dd></div>
        <div className="flex gap-1"><dt>Score:</dt><dd className="font-semibold text-navy">{pages.score}</dd></div>
        <div className="flex gap-1"><dt>Confidence:</dt><dd className="font-semibold text-navy">{isSure(decision.confidence) ? 'high' : 'low'}</dd></div>
      </dl>
      {same && <p className="mt-3 text-xs text-navy">We already have a page with this main keyword: “{same.title}”. A new blog would compete with it.</p>}
      {angles.reason && <p className="mt-3 text-xs text-navy">{angles.reason}</p>}
      {!isSure(decision.confidence) && <p className="mt-3 rounded-lg border border-orange/30 bg-orange-soft px-3 py-2 text-xs text-navy">The decision model isn&apos;t sure about this one. Take a closer look before you approve it.</p>}
    </section>
  );
}

const DOC = (id) => `https://docs.google.com/document/d/${id}/edit`;
export function ClosestPages({ pages: { closest } }) {
  return (
    <section className={`${card} p-5`}>
      <CardTitle title="Closest pages we have" />
      {closest.length === 0 && <p className="text-xs text-muted">None of our pages is close to this topic.</p>}
      <ul className="space-y-3">
        {closest.map(page => {
          const href = (page.live && page.url) || (page.driveFileId && DOC(page.driveFileId));
          return (
            <li key={page.id} className="flex items-start gap-3 text-xs">
              <span className="flex-1 min-w-0 wrap-break-word">
                {href ? <a className="font-semibold text-navy hover:text-orange" href={href} target="_blank" rel="noreferrer">{page.title}</a> : <span className="font-semibold text-navy">{page.title}</span>}
                <span className="block text-muted mt-0.5">{pageLine(page)} · {page.keyword}</span>
              </span>
              <span className={`font-semibold whitespace-nowrap ${page.same ? 'text-danger' : 'text-navy'}`}>{page.same ? 'Same keyword' : `${page.overlap}%`}</span>
            </li>
          );
        })}
      </ul>
      {closest.length > 0 && <p className="mt-4 text-[11px] text-muted">How many telling words the two main keywords share; half as much when they&apos;re about different programs or universities. It&apos;s a hint only: two different questions can share most of their words.</p>}
    </section>
  );
}

// `onAdd`: for the Admin, who may put a website on the list of competitors.
export function CompetitorsCard({ google: { competitors }, named, mayAdd }) {
  const [known, setKnown] = useState(named);
  const toast = useToast();
  const add = (site) => addCompetitor(site).then(() => { setKnown(now => [...now, site]); toast.success(`${site} is one of our competitors from the next search on.`); }, e => toast.error(e.message));
  const missing = named.filter(site => !competitors.some(c => c.site === site));
  return (
    <section className={`${card} p-5`}>
      <CardTitle title="Competitors ranking">{competitors.length}</CardTitle>
      <ul className="space-y-3">
        {competitors.map(({ site, position, url }) => (
          <li key={site} className="flex items-start gap-3 text-xs">
            <span className="flex-1 min-w-0 wrap-break-word">
              {url ? <a className="font-semibold text-navy hover:text-orange" href={url} target="_blank" rel="noreferrer">{site}</a> : <span className="font-semibold text-navy">{site}</span>}
              {!known.includes(site) && <span className="block text-muted mt-0.5">Found for this keyword{mayAdd && <> · <button type="button" className={link} onClick={() => add(site)}>Add to competitors</button></>}</span>}
            </span>
            {position && <span className="text-muted whitespace-nowrap">Position {position}</span>}
          </li>
        ))}
      </ul>
      {!competitors.length && <p className="text-xs text-muted">None of them ranks for it.</p>}
      {competitors.length > 0 && missing.length > 0 && <p className="mt-4 text-[11px] text-muted">{missing.join(' and ')} {missing.length === 1 ? 'doesn\'t' : 'don\'t'} rank for it.</p>}
    </section>
  );
}

export function GoogleCard({ steps: { google, angles }, keyword }) {
  return (
    <section className={`${card} p-5`}>
      <CardTitle title="Google's top 10">Google India · looked {timeAgo(google.lookedAt)}</CardTitle>
      <dl className="grid sm:grid-cols-3 gap-3 mb-5">
        <Tile name="Typical length">{lengthLine(google.length)}</Tile>
        <Tile name="Most pages cover">{angles.mostCover.join(', ') || '–'}</Tile>
        <Tile name="Gap we can fill" orange>{angles.gap || '–'}</Tile>
      </dl>
      <details>
        <summary className="cursor-pointer text-xs font-semibold text-navy">Top pages for “{keyword}”{google.results.some(({ url }) => isOwnPage(url)) && ', one of them ours'}</summary>
        <div className="mt-3"><Results results={google.results} /></div>
      </details>
      {google.questions.length > 0 && (
        <details className="mt-3 border-t border-border pt-3">
          <summary className="cursor-pointer text-xs font-semibold text-navy">Questions people ask ({google.questions.length})</summary>
          <ul className="mt-3 list-disc pl-4 space-y-1.5 text-xs text-navy">{google.questions.map(question => <li key={question}>{question}</li>)}</ul>
        </details>
      )}
    </section>
  );
}

// Claude's angles, to pick one. `angle`: the blog's angle as it is now, which the Senior may have changed after that.
export function AnglePicker({ angles, angle, disabled, onPick }) {
  const id = useId();
  return (
    <fieldset disabled={disabled} className="space-y-3">
      <legend className="sr-only">Pick an angle</legend>
      {angles.map((option) => {
        const text = angleText(option);
        const picked = angle === text;
        return (
          <label key={text} className={`flex gap-3 rounded-lg border p-4 text-xs ${disabled ? '' : 'cursor-pointer'} ${picked ? 'border-orange bg-orange-soft' : 'border-border hover:border-border-strong'}`}>
            <input type="radio" name={id} checked={picked} onChange={() => onPick(text)} className="mt-0.5 accent-orange" />
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-navy">{option.title}</span>
              <span className="block mt-1 text-navy">{option.description}</span>
              {option.why && <span className="block mt-1.5 text-muted">{option.why}</span>}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

// Below a keyword: its numbers, when it was part of the checks.
export function KeywordNumbers({ keyword, keywords }) {
  const known = [keywords.primary, ...keywords.others].find(k => k.keyword === keyword.trim().toLowerCase());
  return known ? <p className="mt-1 pl-34 text-[11px] text-muted">{searchesLine(known)}</p> : null;
}
