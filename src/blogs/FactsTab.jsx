import { factName } from '../utils/knowledgeBaseFacts';
import { timeAgo } from '../utils/notificationFormat';
import { link, primaryButton, secondaryButton } from './styles';
import { WebSources } from './WebSources';

const PAGE_NAMES = {
  university: 'University page', course: 'Course page', specialization: 'Specialization page', category: 'Category page', blog: 'Blog'
};
const PART_NAMES = { title: 'title', faq: 'FAQ', seo_title: 'SEO title', meta_description: 'meta description', summary: 'summary' };
const STATUS = {
  matches: ['Matches', 'bg-green-soft text-green-success'],
  on_page: ['On our page', 'bg-green-soft text-green-success'],
  official: ['Official website', 'bg-green-soft text-green-success'],
  linked: ['Source linked', 'bg-green-soft text-green-success'],
  differs: ['Doesn\'t match', 'bg-danger-soft text-danger'],
  conflict: ['Our pages disagree', 'bg-orange-soft text-orange'],
  web: ['From the web', 'bg-orange-soft text-orange'],
  no_source: ['No source', 'bg-orange-soft text-orange'],
  skipped: ['Not compared', 'bg-orange-soft text-orange']
};
const dayOf = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

// The pages that have a fact, by name.
function Pages({ source: { pages, morePages } }) {
  return (
    <>
      {pages.map((page, i) => (
        <span key={i}>
          {i > 0 && ', '}
          {PAGE_NAMES[page.type] || 'Page'}: {page.url ? <a className={link} href={page.url} target="_blank" rel="noreferrer">{page.title}</a> : page.title}
          {page.checkedAt && ` (checked by ${page.checkedBy || 'a person'}, ${dayOf(page.checkedAt)})`}
        </span>
      ))}
      {morePages > 0 && ` and ${morePages} more`}
    </>
  );
}

const factLabel = (source) => factName(source, source.specialization);
const Sides = ({ sources }) => (
  <ul className="list-disc pl-4 space-y-0.5">
    {sources.map((source, i) => <li key={i}><strong>{source.value}</strong>{source.year ? ` (${source.year})` : ''} · <Pages source={source} /></li>)}
  </ul>
);

function Claim({ claim, onShow }) {
  const { words, status, reason, sources, web, part } = claim;
  const [name, colours] = STATUS[status];
  return (
    <li className="py-3 border-t border-border">
      <div className="flex items-start gap-2">
        <p className="flex-1 min-w-0 font-semibold text-navy wrap-break-word">{words}</p>
        <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${colours}`}>{name}</span>
      </div>
      <div className="mt-1 text-muted space-y-1">
        {status === 'differs' && reason && <p className="text-navy">{reason}</p>}
        {status === 'differs' && sources.map((source, i) => <p key={i}>{factLabel(source)}: <strong className="text-navy">{source.value}</strong> · <Pages source={source} /></p>)}
        {['matches', 'on_page'].includes(status) && sources.map((source, i) => <p key={i}><Pages source={source} /></p>)}
        {status === 'conflict' && <Sides sources={sources} />}
        {status === 'web' && <p className="text-navy">None of our pages says this, but other websites do. Check it there.</p>}
        {web && <WebSources sources={web} />}
        {status === 'no_source' && <p>{reason || 'None of our pages says this.'}</p>}
        {status === 'linked' && <p>None of our pages says this, but it links to a source.</p>}
        {status === 'skipped' && <p>Claude left this one out. Compare it yourself, or check again.</p>}
        {part === 'title' ? <p>In the title.</p> : (
          <button type="button" className={link} aria-label={`Show “${words}”`} onClick={() => onShow(claim)}>{part === 'body' ? 'Show in the text' : `Show in the ${PART_NAMES[part]}`}</button>
        )}
      </div>
    </li>
  );
}

// Every figure in the blog, the page it comes from and whether it's right. `claims`: the ones that are still in it.
// `again`: null while Content Studio's checks are switched off.
export function FactsTab({ factCheck: { check, running, outdated, again }, claims, disabled, onShow }) {
  const button = (words, look = secondaryButton) => again && !disabled && <button type="button" className={look} disabled={running} onClick={again}>{running ? 'Checking…' : words}</button>;
  const problem = check?.problem && !running && <p className="text-danger" role="alert">{check.problem}</p>;
  const waiting = running && <p role="status">Claude is comparing every figure with our own pages. This can take a minute or two. You can go on working.</p>;
  if (!check?.result) {
    return (
      <div className="text-xs text-muted space-y-3">
        {waiting || problem || <p><strong className="block text-navy mb-1">Not checked yet</strong>{again ? 'This compares every fee, date, rank and approval in the blog with our own pages.' : 'The fact check is switched off at the moment. Until it\'s on, check fees, dates and approvals yourself.'}</p>}
        {button('Check the facts', primaryButton)}
      </div>
    );
  }

  const { numbers, disagreed } = check.result;
  const look = claims.filter(c => c.look);
  const fine = claims.filter(c => !c.look);
  const gone = check.result.claims.length - claims.length;
  return (
    <div className="text-xs text-muted">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-3">
        <p className="flex-1 min-w-40">
          <strong className="text-sm text-navy">{claims.length} {claims.length === 1 ? 'fact or figure' : 'facts and figures'}</strong><br />
          {fine.length} fine · <span className={look.length ? 'font-semibold text-orange' : ''}>{look.length} to look at</span> · checked {timeAgo(check.checkedAt)}
        </p>
        {button('Check again')}
      </div>
      <div className="space-y-2 mb-3 empty:hidden">
        {waiting}
        {problem}
        {outdated && !running && (
          <p className="rounded-lg border border-orange/30 bg-orange-soft px-3 py-2 text-navy">
            The blog changed since this check, so newer figures aren&apos;t in it.{gone > 0 && ` ${gone} of the checked ones ${gone === 1 ? 'is' : 'are'} gone.`}
          </p>
        )}
      </div>
      {look.length > 0 && <ul>{look.map((claim, i) => <Claim key={i} claim={claim} onShow={onShow} />)}</ul>}
      {fine.length > 0 && (
        <details className="border-t border-border" open={!look.length}>
          <summary className="cursor-pointer py-3 font-semibold text-navy">{fine.length} fine</summary>
          <ul>{fine.map((claim, i) => <Claim key={i} claim={claim} onShow={onShow} />)}</ul>
        </details>
      )}
      {disagreed.length > 0 && (
        <details className="border-t border-border">
          <summary className="cursor-pointer py-3 font-semibold text-navy">Our own pages disagree on {disagreed.length} more {disagreed.length === 1 ? 'thing' : 'things'}, so a draft leaves {disagreed.length === 1 ? 'it' : 'them'} out</summary>
          <ul className="space-y-3 pb-3">
            {disagreed.map((sources, i) => <li key={i}><p className="font-semibold text-navy">{factName(sources[0])}</p><Sides sources={sources} /></li>)}
          </ul>
        </details>
      )}
      {numbers.length > 0 && <p className="border-t border-border py-3">Numbers that state no fact: {numbers.join(', ')}.</p>}
      <p className="rounded-lg bg-off px-3 py-2.5">If one of our own pages is wrong, correct it in Google Drive. Content Studio then reads its facts again by itself.</p>
    </div>
  );
}
