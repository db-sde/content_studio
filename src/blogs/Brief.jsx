import { useEffect, useRef } from 'react';
import { isOwnPage, listOf } from '../config/blogs';
import { timeAgo } from '../utils/notificationFormat';
import { card, secondaryButton } from './styles';
import { lengthLine } from './topicRules';
import { WebSources } from './WebSources';

const heading = 'text-xs font-bold text-navy mb-2';

export function Tile({ name, children, orange }) {
  return (
    <div className={`rounded-lg p-3.5 ${orange ? 'bg-orange-soft' : 'bg-off'}`}>
      <dt className={`text-[11px] ${orange ? 'text-orange' : 'text-muted'}`}>{name}</dt>
      <dd className="mt-1 text-sm font-semibold text-navy">{children}</dd>
    </div>
  );
}

export function Results({ results }) {
  if (!results.length) return <p className="text-xs text-muted">Google found nothing for this.</p>;
  return (
    <ol className="space-y-2.5">
      {results.map(({ position, title, url, site }) => (
        <li key={url} className="flex gap-2.5 text-xs">
          <span className="w-5 shrink-0 text-right text-muted">{position}</span>
          <span className="min-w-0 wrap-break-word">
            <a className="font-semibold text-navy hover:text-orange" href={url} target="_blank" rel="noreferrer">{title}</a>
            <span className="block text-muted">{site}{isOwnPage(url) && ' · our own page'}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

function Outline({ sections }) {
  if (!sections.length) return null;
  return (
    <section>
      <h3 className={heading}>Outline of the draft</h3>
      <ol className="list-decimal pl-4 space-y-2 text-xs text-navy">
        {sections.map(section => (
          <li key={section.heading}><span className="font-semibold">{section.heading}</span><span className="block text-muted">{section.points.join(' · ')}</span></li>
        ))}
      </ol>
    </section>
  );
}

// What other websites say that our own pages don't.
function WebFacts({ web: { facts, read } }) {
  return (
    <section className="border-t border-border pt-5">
      <h3 className={heading}>Facts from other websites</h3>
      <p className="text-xs text-muted mb-3">
        {facts.length
          ? 'The draft uses our own facts first, and these for what our pages don\'t cover. Each is on an official website, or on at least two others.'
          : read ? 'Content Studio read the top pages, but found nothing there that is certain enough and that we don\'t have already.' : 'None of the top pages could be read.'}
      </p>
      <ul className="grid md:grid-cols-2 gap-x-6">
        {facts.map(({ about, says, sources }) => (
          <li key={`${about} ${says}`} className="border-t border-border py-2.5 text-xs">
            <p className="text-navy"><strong>{about}</strong> · {says}</p>
            <details className="mt-1 text-muted">
              <summary className="cursor-pointer">{listOf([...new Set(sources.map(source => source.site))])}</summary>
              <div className="mt-1.5"><WebSources sources={sources} /></div>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

// What Content Studio found out before it wrote a blog, and its plan (briefOf in server/blogDrafting/google.js): the pages at
// the top of Google, what they cover, what people ask, the outline, and what it took from other websites. Drafts from before 2027
// have no `web`.
function Brief({ brief: { google, web, mostCover, gap, sections } }) {
  if (!google) return <Outline sections={sections} />;
  const { searches: [first, ...others], questions, length } = google;
  return (
    <div className="space-y-6">
      <dl className="grid sm:grid-cols-3 gap-3">
        <Tile name="Typical length">
          {lengthLine(length)}
        </Tile>
        <Tile name="Most pages cover">{mostCover.join(', ') || (sections.length ? 'Nothing in common' : 'Comes with the outline')}</Tile>
        <Tile name="Gap we can fill" orange>{gap || (sections.length ? 'None found' : 'Comes with the outline')}</Tile>
      </dl>
      <div className="grid md:grid-cols-2 gap-6 items-start">
        {first && (
          <section>
            <h3 className={heading}>Top pages for “{first.keyword}”</h3>
            <Results results={first.results} />
            {others.map(({ keyword, results }) => (
              <details key={keyword} className="mt-3 border-t border-border pt-3">
                <summary className="cursor-pointer text-xs font-semibold text-navy">Top pages for “{keyword}”</summary>
                <div className="mt-3"><Results results={results} /></div>
              </details>
            ))}
          </section>
        )}
        <div className="space-y-6">
          <section>
            <h3 className={heading}>Questions people ask</h3>
            {questions.length
              ? <ul className="list-disc pl-4 space-y-1.5 text-xs text-navy">{questions.map(question => <li key={question}>{question}</li>)}</ul>
              : <p className="text-xs text-muted">Google shows none for these keywords.</p>}
          </section>
          <Outline sections={sections} />
        </div>
      </div>
      {web ? <WebFacts web={web} /> : sections.length > 0 && <p className="text-[11px] text-muted">The top pages are other websites. The draft takes no figure from them, only from our own pages.</p>}
    </div>
  );
}

const titleOf = ({ google }) => (google ? 'Google\'s top 10 and the outline' : 'Outline');
const lookedAt = ({ google }) => google && <span className="text-[11px] text-muted">Google India · looked {timeAgo(google.lookedAt)}</span>;

export function BriefCard({ brief }) {
  return (
    <section className={`${card} p-5 mt-6`}>
      <div className="flex flex-wrap items-baseline gap-x-2 mb-4"><h2 className="text-sm font-bold text-navy">{titleOf(brief)}</h2>{lookedAt(brief)}</div>
      <Brief brief={brief} />
    </section>
  );
}

export function BriefDialog({ brief, onClose }) {
  const dialog = useRef(null);
  useEffect(() => { if (!dialog.current.open) dialog.current.showModal(); }, []);
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="brief-title" className="m-auto w-[min(56rem,calc(100vw-2rem))] max-h-[calc(100dvh-2rem)] rounded-2xl border border-border shadow-2xl backdrop:bg-black/60 open:flex flex-col">
      <div className="px-6 pt-5 pb-4 flex flex-wrap items-baseline gap-x-2">
        <h2 id="brief-title" className="text-lg font-bold text-navy">{titleOf(brief)}</h2>{lookedAt(brief)}
      </div>
      <div className="px-6 pb-5 overflow-y-auto flex-1 min-h-0"><Brief brief={brief} /></div>
      <div className="flex justify-end px-6 py-4 border-t border-border">
        <button type="button" className={secondaryButton} onClick={() => dialog.current.close()}>Close</button>
      </div>
    </dialog>
  );
}
