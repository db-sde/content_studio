import { useState } from 'react';
import { copyscapePrice } from '../config/blogs';
import { timeAgo } from '../utils/notificationFormat';
import { ruleLine } from './copies';
import { NoteDialog, Row } from './parts';
import { link, primaryButton, secondaryButton } from './styles';

const siteOf = (url) => new URL(url).hostname.replace(/^www\./, '');

function Match({ match, onShow }) {
  const { title, url, percent, passages, at } = match;
  return (
    <li className="py-3 border-t border-border">
      <div className="flex items-start gap-2">
        <p className="flex-1 min-w-0 wrap-break-word"><a className={link} href={url} target="_blank" rel="noreferrer">{title}</a><span className="block text-muted">{siteOf(url)}</span></p>
        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap bg-off text-muted">{percent}% of our text</span>
      </div>
      <div className="mt-1 text-muted space-y-1">
        {at ? (
          <>
            <p className="line-clamp-4 wrap-break-word">“{passages[0].text}”{passages.length > 1 && ` and ${passages.length - 1} more`}</p>
            <button type="button" className={link} aria-label={`Show in the text what is also on ${siteOf(url)}`} onClick={() => onShow(match)}>Show in the text</button>
          </>
        ) : <p>Copyscape doesn&apos;t say which words. Open the page to compare.</p>}
      </div>
    </li>
  );
}

// The text that other websites have, too. `copies`: the search itself (useCheck.js). `copied`: what copies.js says about the
// text as it is now, null when nobody looked yet. `copyscape`: how things stand with it (copyscapeStatus in
// server/ai/blogCopies.js). `words`: how long the text is, which sets the price. A person sees that before every search.
export function CopiesSection({ copies: { check, running, outdated, again }, copied, copyscape, words, disabled, onShow }) {
  const [asking, setAsking] = useState(false);
  const price = `₹${Math.ceil(copyscapePrice(words) * copyscape.inrPerUsd)}`;
  const button = (name, look) => !disabled && copyscape.ready && words > 0 && (
    <button type="button" className={look} disabled={running} onClick={() => setAsking(true)}>{running ? 'Searching…' : `${name} (about ${price})`}</button>
  );
  const notices = (
    <>
      {running && <p role="status">Copyscape is looking for this text on other websites. You can go on working.</p>}
      {check?.problem && !running && <p className="text-danger" role="alert">{check.problem}</p>}
    </>
  );
  return (
    <section className="border-t border-border pt-4">
      <h3 className="text-sm font-bold text-navy mb-2">Text from other websites</h3>
      {!copied ? (
        <div className="space-y-3">
          {!running && <p>{check?.result ? 'Copyscape didn\'t check this draft: only 1 in 5 is checked now, and it wasn\'t this one\'s turn.' : 'Not checked yet. Copyscape finds text that other websites already have.'}</p>}
          {notices}
          {button('Check with Copyscape', primaryButton)}
        </div>
      ) : (
        <>
          <div className="space-y-2 mb-3 empty:hidden">
            {notices}
            {outdated && !running && <p className="rounded-lg border border-orange/30 bg-orange-soft px-3 py-2 text-navy">The text changed since this check. What you rewrote is no longer counted, but newer text isn&apos;t checked yet.</p>}
          </div>
          <dl className="space-y-1.5 mb-3">
            <Row name="Copied text"><span className={copied.look ? 'text-orange' : ''}>{copied.percent}%</span></Row>
            <Row name="Marked above">{copyscape.limit}%</Row>
            {copied.matches[0] && <Row name="Closest match">{siteOf(copied.matches[0].url)}, {copied.matches[0].percent}%</Row>}
          </dl>
          {copied.matches.length > 0 && <ul className="mb-3">{copied.matches.map(match => <Match key={match.url} match={match} onShow={onShow} />)}</ul>}
          {button('Check again', secondaryButton)}
          <p className="mt-3">Checked {timeAgo(check.checkedAt)}. Our own website isn&apos;t counted.</p>
        </>
      )}
      <p className="mt-3">{copyscape.ready ? `New drafts are checked by themselves: ${ruleLine(copyscape)}` : 'Copyscape isn\'t connected to Content Studio yet, so nothing can be checked for now.'}</p>
      {asking && (
        <NoteDialog
          title="Check with Copyscape?" hint={`Copyscape searches the internet for this text. That costs about ${price}, which is added to the cost of this blog.`} confirmLabel="Check"
          onConfirm={async () => { setAsking(false); await again(); }} onClose={() => setAsking(false)}
        />
      )}
    </section>
  );
}
