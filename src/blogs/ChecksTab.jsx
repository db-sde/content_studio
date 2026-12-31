import { timeAgo } from '../utils/notificationFormat';
import { CopiesSection } from './CopiesSection';
import { Row } from './parts';
import { link, primaryButton, secondaryButton } from './styles';

const PAGE_NAMES = {
  university: 'University page', course: 'Course page', specialization: 'Specialization page', category: 'Category page', blog: 'Blog',
  unpublished: 'Automated blog, not published yet'
};
const nameOf = ({ faq, heading }) => (faq ? 'The FAQ' : heading || 'The introduction');
const Source = ({ source }) => (source.url ? <a className={link} href={source.url} target="_blank" rel="noreferrer">{source.title}</a> : <strong className="text-navy">{source.title}</strong>);

function Part({ part, onShow }) {
  const { percent, look, source, passages } = part;
  return (
    <li className="py-3 border-t border-border">
      <div className="flex items-start gap-2">
        <p className="flex-1 min-w-0 font-semibold text-navy wrap-break-word">{nameOf(part)}</p>
        <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${look ? 'bg-orange-soft text-orange' : 'bg-off text-muted'}`}>{percent}% the same</span>
      </div>
      <div className="mt-1 text-muted space-y-1">
        <p>{PAGE_NAMES[source.type]}: <Source source={source} /></p>
        <p className="line-clamp-4 wrap-break-word">“{passages[0].text}”{passages.length > 1 && ` and ${passages.length - 1} more`}</p>
        <button type="button" className={link} aria-label={`Show what repeats in: ${nameOf(part)}`} onClick={() => onShow(part)}>{part.faq ? 'Show the FAQ' : 'Show in the text'}</button>
      </div>
    </li>
  );
}

// The wording that's the same as on our own pages, the keywords, and the text that other websites have. `repeats`: what repeats.js says about the text as it is
// now. `missing`: the keywords that aren't in it, of all the `keywords`. `copying`: what CopiesSection shows.
export function ChecksTab({ overlap: { check, running, outdated, again }, repeats, copying, keywords, missing, disabled, onShow }) {
  const button = (words, look = secondaryButton) => !disabled && <button type="button" className={look} disabled={running} onClick={again}>{running ? 'Comparing…' : words}</button>;
  const problem = check?.problem && !running && <p className="text-danger" role="alert">{check.problem}</p>;
  const waiting = running && <p role="status">Content Studio is comparing the text with our own pages. You can go on working.</p>;
  const look = repeats.parts.filter(p => p.look);
  const small = repeats.parts.filter(p => !p.look);
  const [most] = [...repeats.parts].sort((a, b) => b.percent - a.percent);
  return (
    <div className="text-xs text-muted space-y-5">
      <section>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-3">
          <h3 className="flex-1 min-w-40 text-sm font-bold text-navy">Overlap with our own pages</h3>
          {check?.result && button('Run checks again')}
        </div>
        {!check?.result ? (
          <div className="space-y-3">
            {waiting || problem || <p>Not compared yet. This finds text that one of our pages, or another automated blog, already has word for word.</p>}
            {button('Compare with our pages', primaryButton)}
          </div>
        ) : (
          <>
            <div className="space-y-2 mb-3 empty:hidden">
              {waiting}
              {problem}
              {outdated && !running && <p className="rounded-lg border border-orange/30 bg-orange-soft px-3 py-2 text-navy">The blog changed since this check, so newer text isn&apos;t compared yet.</p>}
            </div>
            <dl className="space-y-1.5 mb-3">
              <Row name="Same wording">{repeats.percent}%</Row>
              {most && <Row name="Most similar part">{nameOf(most)}, {most.percent}%</Row>}
              {most && <Row name={most.source.type === 'unpublished' ? 'Closest blog' : 'Closest page'}><Source source={most.source} /></Row>}
              <Row name="To look at"><span className={look.length ? 'text-orange' : ''}>{look.length ? `${look.length} ${look.length === 1 ? 'part' : 'parts'}` : 'Nothing'}</span></Row>
            </dl>
            {look.length > 0 && <ul>{look.map((part, i) => <Part key={i} part={part} onShow={onShow} />)}</ul>}
            {small.length > 0 && (
              <details className="border-t border-border">
                <summary className="cursor-pointer py-3 font-semibold text-navy">{small.length} {small.length === 1 ? 'part' : 'parts'} with a few words the same, which is normal</summary>
                <ul>{small.map((part, i) => <Part key={i} part={part} onShow={onShow} />)}</ul>
              </details>
            )}
            <p className="border-t border-border pt-3">Tables aren&apos;t compared. Checked {timeAgo(check.checkedAt)}.</p>
          </>
        )}
      </section>
      <section className="border-t border-border pt-4">
        <h3 className="text-sm font-bold text-navy mb-2">Keywords</h3>
        {keywords.length ? <dl><Row name="In the text or the FAQ">{keywords.length - missing.length} of {keywords.length}</Row></dl> : <p>This blog has no keywords yet.</p>}
        {missing.length > 0 && <p className="mt-1.5 text-orange">Not there: {missing.map(k => `“${k.keyword.trim()}”`).join(', ')}.</p>}
      </section>
      <CopiesSection {...copying} disabled={disabled} onShow={onShow} />
    </div>
  );
}
