import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { useToast } from '../context/ToastContext';
import { avatarColour, initials } from '../phone/phoneLogic';
import { decideStyle, findStyleRules, getBlogStyle, getStyleProposal, setExampleLeftOut } from '../services/blogsClient';
import { timeAgo } from '../utils/notificationFormat';
import { useActivePolling } from '../utils/useActivePolling';
import { StyleVersions } from './StyleVersions';
import { counted, isChange } from './styleRules';
import { card, link, primaryButton, secondaryButton } from './styles';

// Only while Claude looks for the rules, which takes a minute or two.
const ASK_EVERY_MS = 5000;

function Wording({ name, look, children }) {
  return (
    <div className={`rounded-lg px-3.5 py-3 ${look.box}`}>
      <p className={`text-[11px] font-semibold ${look.name}`}>{name}</p>
      <p className="mt-1 text-sm text-navy wrap-break-word">{children}</p>
    </div>
  );
}
const BEFORE = { box: 'bg-danger-soft', name: 'text-danger' };
const AFTER = { box: 'bg-green-soft', name: 'text-green-success' };

// `rules`: the proposed ones that this example shows.
function Example({ example, rules, onOpen, onLeaveOut }) {
  const { blogId, title, part, before, after, leftOut, by, at } = example;
  const [busy, setBusy] = useState(false);
  const change = async () => {
    setBusy(true);
    await onLeaveOut(example, !leftOut);
    setBusy(false);
  };
  return (
    <li className={`${card} p-4`}>
      <div className="flex items-center gap-2.5 text-xs text-muted">
        <span className="w-7 h-7 shrink-0 rounded-full inline-flex items-center justify-center text-[10px] font-bold text-white" style={{ background: avatarColour(by) }} aria-hidden="true">{initials(by)}</span>
        <p className="flex-1 min-w-0">
          <strong className="text-navy">{by}&apos;s edit</strong> · <button type="button" className="text-left hover:text-navy hover:underline" onClick={() => onOpen(blogId)}>{title}</button>{part === 'faq' && ', in the FAQ'} · sent {timeAgo(at)}
        </p>
        {leftOut && <span className="shrink-0 font-semibold">Left out</span>}
        <button type="button" className={`${link} shrink-0`} disabled={busy} onClick={change}>{leftOut ? 'Use it again' : 'Leave out'}</button>
      </div>
      <div className={`mt-3 grid gap-2.5 sm:grid-cols-2 ${leftOut ? 'opacity-50' : ''}`}>
        <Wording name="Before" look={BEFORE}>{before}</Wording>
        <Wording name="After" look={AFTER}>{after}</Wording>
      </div>
      {!leftOut && rules.map(({ rule }) => (
        <p key={rule} className="mt-2.5 flex gap-1.5 text-xs font-semibold text-purple-review"><Sparkles className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" /><span><span className="sr-only">Shows the rule: </span>{rule}</span></p>
      ))}
    </li>
  );
}

function Examples({ style, onOpen, onLeaveOut }) {
  const { examples, counts, proposal, autoDrafts } = style;
  const found = proposal?.running ? null : proposal?.rules;
  const rulesOf = ({ id }) => (found || []).filter(rule => rule.examples.includes(id));
  const inAll = counts.examples + counts.leftOut;
  return (
    <section aria-labelledby="style-examples">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mb-3">
        <h2 id="style-examples" className="text-base font-bold text-navy">New examples</h2>
        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-border/60 text-navy">{counts.examples}</span>
        {counts.examples > 0 && <span className="text-xs text-muted">From {counted(counts.blogs, 'blog', 'blogs')} · fact fixes left out</span>}
      </div>
      {!autoDrafts && <p className="mb-3 rounded-lg border border-orange/30 bg-orange-soft px-3 py-2 text-xs text-navy">Content Studio&apos;s own drafts are switched off at the moment. Only edits to those count here, so no new blogs are added until they&apos;re on.</p>}
      {examples.length > 0 ? (
        <>
          <ul className="space-y-3">{examples.map(example => <Example key={example.id} example={example} rules={rulesOf(example)} onOpen={onOpen} onLeaveOut={onLeaveOut} />)}</ul>
          {inAll > examples.length && <p className="mt-3 text-xs text-muted">These are the newest {examples.length} of {inAll.toLocaleString('en-IN')}.</p>}
        </>
      ) : (
        <p className={`${card} p-6 text-sm text-muted`}>No new examples. They come by themselves: when a Senior changes the wording of a draft that Content Studio wrote and sends the blog to you, each change shows here, before and after.</p>
      )}
    </section>
  );
}

// What the Admin can do next: find the rules, or decide about the ones that were found.
function Actions({ style, busy, onFind, onDecide }) {
  const { proposal, inUse, counts, priceInr, autoDrafts } = style;
  if (proposal?.running) return <button type="button" className={primaryButton} disabled>Looking for the rules…</button>;
  if (proposal?.rules) {
    return (
      <>
        <button type="button" className={secondaryButton} disabled={busy} onClick={() => onDecide(proposal.id, 'keep', `Version ${inUse.number} stays. The examples are still here.`)}>Keep version {inUse.number}</button>
        {proposal.rules.some(isChange) && <button type="button" className={primaryButton} disabled={busy} onClick={() => onDecide(proposal.id, 'turn_on', `Version ${inUse.number + 1} is on. Content Studio follows it from the next text it writes.`)}>Turn on version {inUse.number + 1}</button>}
      </>
    );
  }
  if (!counts.examples || !autoDrafts) return null;
  return <button type="button" className={primaryButton} disabled={busy} onClick={onFind}>Find the rules (about ₹{Math.ceil(priceInr)})</button>;
}

function ProposalNotice({ style: { proposal, counts, priceInr, autoDrafts }, busy, onFind }) {
  if (!proposal) return null;
  const { running, problem, rules, outdated } = proposal;
  return (
    <div className="mb-5 space-y-2 text-xs empty:hidden">
      {running && <p role="status" className="rounded-lg border border-border bg-white px-3 py-2 text-navy">Claude is reading the examples and looks for the rules behind them. That takes a minute or two. You can leave this page.</p>}
      {problem && !running && <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-navy">{problem} Nothing changed, and you can try again.</p>}
      {rules && outdated && !running && (
        <p className="rounded-lg border border-orange/30 bg-orange-soft px-3 py-2 text-navy">
          You left out an example that these rules are based on.{' '}
          {counts.examples > 0 && autoDrafts && <button type="button" className={link} disabled={busy} onClick={onFind}>Find the rules again (about ₹{Math.ceil(priceInr)})</button>}
        </p>
      )}
    </div>
  );
}

// Blogs > Style learning, for the Admin. `onOpen(blogId)` opens a blog.
export function StyleTab({ onOpen }) {
  const [style, setStyle] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const setProposal = (proposal) => setStyle(now => ({ ...now, proposal }));
  useActivePolling(async () => {
    try { setProposal(await getStyleProposal()); } catch { /* asked again in a moment */ }
  }, ASK_EVERY_MS, { enabled: !!style?.proposal?.running, immediate: false });
  useEffect(() => {
    let cancelled = false;
    getBlogStyle().then(s => { if (!cancelled) setStyle(s); }, e => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, []);

  const leaveOut = async (example, leftOut) => {
    try {
      setStyle(await setExampleLeftOut(example.id, leftOut));
    } catch (e) {
      toast.error(e.message);
    }
  };
  const doing = async (what) => {
    setBusy(true);
    try {
      await what();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  const find = () => doing(async () => setProposal(await findStyleRules()));
  const decide = (id, decision, message) => doing(async () => {
    setStyle(await decideStyle(id, decision));
    toast.success(message);
  });
  return (
    <div className="max-w-6xl w-full mx-auto px-6 py-8">
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3 mb-5">
        <div className="flex-1 min-w-72">
          <h1 className="text-2xl font-bold text-navy">Style learning</h1>
          <p className="text-xs text-muted mt-1">What Seniors change in the wording of Content Studio&apos;s drafts shows how DegreeBaba writes. Only an Admin sees this, and nothing changes in how Content Studio writes until you turn on a new version.</p>
        </div>
        {style && <div className="flex flex-wrap gap-2"><Actions style={style} busy={busy} onFind={find} onDecide={decide} /></div>}
      </div>
      {style && <ProposalNotice style={style} busy={busy} onFind={find} />}
      {error ? <p className="text-sm text-danger" role="alert">{error}</p> : !style ? <p className="text-sm text-muted">Loading…</p> : (
        <div className="grid gap-6 items-start lg:grid-cols-[minmax(0,1fr)_20rem]">
          <Examples style={style} onOpen={onOpen} onLeaveOut={leaveOut} />
          <div className="space-y-4 text-xs text-muted">
            <StyleVersions style={style} onTakeBack={async (id, message) => { setStyle(await decideStyle(id, 'take_back')); toast.success(message); }} />
            <section className={`${card} p-5`} aria-labelledby="style-left-out">
              <h2 id="style-left-out" className="text-sm font-bold text-navy">Left out of learning</h2>
              <p className="mt-2"><strong className="text-navy">{counted(style.counts.factFixes, 'fact fix', 'fact fixes')}.</strong> A corrected figure, protected fact or keyword never counts as style.</p>
              {style.counts.leftOut > 0 && <p className="mt-2"><strong className="text-navy">{counted(style.counts.leftOut, 'example', 'examples')}</strong> that you left out.</p>}
              <p className="mt-2">Sentences that were only added, removed or moved, new links and tables don&apos;t count either.</p>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
