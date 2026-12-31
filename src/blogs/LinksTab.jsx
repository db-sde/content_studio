import { timeAgo } from '../utils/notificationFormat';
import { link as linkLook, primaryButton, secondaryButton } from './styles';

const PAGE_NAMES = { university: 'University page', course: 'Course page', specialization: 'Specialization page', category: 'Category page', blog: 'Blog' };
const small = 'px-3! py-1.5! text-xs!';

function Suggestion({ link, disabled, onShow, onAccept, onDrop }) {
  const { title, type, url, words, status, at, live } = link;
  return (
    <li className="py-3 border-t border-border">
      <div className="flex items-start gap-2">
        <p className="flex-1 min-w-0 wrap-break-word">
          <a className="font-semibold text-navy hover:text-orange" href={url} target="_blank" rel="noreferrer">{title}</a>
        </p>
        {status === 'accepted' && live && <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap bg-green-soft text-green-success">Accepted</span>}
        {!live && <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap bg-danger-soft text-danger">Not live any more</span>}
      </div>
      <div className="mt-1 text-muted space-y-1">
        <p>{PAGE_NAMES[type]}{live && ' · live on WordPress'}</p>
        {!live && <p className="text-navy">This page was taken off WordPress. Take the link out of the text.</p>}
        {at && <p>On <button type="button" className={linkLook} aria-label={`Show “${words}” in the text`} onClick={() => onShow(at)}>“{words}”</button></p>}
      </div>
      {status === 'open' && !disabled && (
        <div className="flex gap-2 mt-2">
          <button type="button" className={`${primaryButton} ${small}`} aria-label={`Accept the link to ${title}`} onClick={() => onAccept(link)}>Accept</button>
          <button type="button" className={`${secondaryButton} ${small}`} aria-label={`Drop the link to ${title}`} onClick={() => onDrop(link, true)}>Drop</button>
        </div>
      )}
    </li>
  );
}

// Links to our own pages that Content Studio suggests, each to accept or drop. `links`: how each one stands in the text
// as it is now (linksNow in suggestedLinks.js). `again`: null while Content Studio's checks are switched off.
export function LinksTab({ search: { check, running, again }, links, disabled, onShow, onAccept, onDrop }) {
  const button = (words, look = secondaryButton) => again && !disabled && <button type="button" className={look} disabled={running} onClick={again}>{running ? 'Looking…' : words}</button>;
  const problem = check?.problem && !running && <p className="text-danger" role="alert">{check.problem}</p>;
  const waiting = running && <p role="status">Content Studio is looking for pages that fit this blog. This can take a minute. You can go on working.</p>;
  const withStatus = (status) => links.filter(l => l.status === status);
  const [open, accepted, dropped, gone] = ['open', 'accepted', 'dropped', 'gone'].map(withStatus);
  const shown = [...open, ...accepted];

  if (!check?.result || !links.length) {
    const nothing = (title, text) => <p><strong className="block text-navy mb-1">{title}</strong>{text}</p>;
    return (
      <div className="text-xs text-muted space-y-3">
        {waiting || problem || (!check?.result
          ? nothing('Not looked for yet', again
            ? 'Content Studio suggests links to your own pages that are live on WordPress. You accept or drop each one.'
            : 'Suggested links are switched off at the moment. Until they\'re on, add links with the link button above the text.')
          : check.result.live
            ? nothing('No page fits', `None of your ${check.result.live.toLocaleString('en-IN')} live pages fits this blog well enough. Looked ${timeAgo(check.checkedAt)}.`)
            : nothing('Nothing to link to yet', `None of your pages is live on WordPress, and only live pages are suggested. Look again once some are published. Looked ${timeAgo(check.checkedAt)}.`))}
        {check?.result ? button('Look again') : button('Suggest links', primaryButton)}
      </div>
    );
  }
  return (
    <div className="text-xs text-muted">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-3">
        <p className="flex-1 min-w-40">
          <strong className="text-sm text-navy">{shown.length} suggested</strong><br />
          {accepted.length} accepted · <span className={open.length ? 'font-semibold text-orange' : ''}>{open.length} to decide</span>
        </p>
        {button('Suggest again')}
      </div>
      <div className="space-y-2 mb-3 empty:hidden">{waiting}{problem}</div>
      <ul>{shown.map(l => <Suggestion key={l.url} link={l} disabled={disabled} onShow={onShow} onAccept={onAccept} onDrop={onDrop} />)}</ul>
      {dropped.length > 0 && (
        <details className="border-t border-border">
          <summary className="cursor-pointer py-3 font-semibold text-navy">{dropped.length} dropped</summary>
          <ul className="space-y-2 pb-3">
            {dropped.map(l => (
              <li key={l.url} className="flex items-start gap-2">
                <span className="flex-1 min-w-0 wrap-break-word">{l.title}</span>
                {!disabled && <button type="button" className={linkLook} aria-label={`Bring back the link to ${l.title}`} onClick={() => onDrop(l, false)}>Bring back</button>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {gone.length > 0 && <p className="border-t border-border py-3">{gone.length} more {gone.length === 1 ? 'doesn\'t' : 'don\'t'} fit any more, because the text or the page changed.</p>}
      <p className="rounded-lg bg-off px-3 py-2.5">Only pages that are live on WordPress are suggested. Others are offered once they&apos;re live.</p>
    </div>
  );
}
