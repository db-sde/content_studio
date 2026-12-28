import { useState } from 'react';
import { Check, CircleAlert, Globe, TriangleAlert } from 'lucide-react';
import { publishToWordPress } from '../services/draftsClient.js';
import { getPublishCheck, getReviewPage } from '../services/reviewClient.js';
import { Badge, Loading, PhoneLink, Problem, TopBar, TypeBadge } from './parts.jsx';
import { clockTime, dayLabel, firstName, publishPlan, safeUrl, shownUrl, wentLive } from './phoneLogic.js';
import { useLoad } from './useLoad.js';
import { go } from './usePhoneRoute.js';

function Line({ tone = 'g', title, detail }) {
  const Icon = tone === 'g' ? Check : tone === 'a' ? TriangleAlert : CircleAlert;
  return (
    <li>
      <span className={`ph-round ph-round-small ph-${tone}`}><Icon size={15} aria-hidden="true" /></span>
      <div className="ph-grow"><p className="ph-strong">{title}</p>{detail && <p className="ph-small ph-muted">{detail}</p>}</div>
    </li>
  );
}

function Address({ check }) {
  const href = safeUrl(check.url);
  return (
    <div className="ph-card ph-padded">
      <h2 className="ph-label">{check.mode === 'new' ? 'Goes live at' : 'Page address'}</h2>
      <p className="ph-address">{check.url ? (check.mode === 'new' || !href ? shownUrl(check.url) : <a href={href} target="_blank" rel="noopener noreferrer">{shownUrl(check.url)}</a>) : 'WordPress sets the address when it\'s published'}</p>
      {check.mode === 'new' && check.url && <p className="ph-small ph-muted">Expected address. WordPress sets the final one.</p>}
      <div className="ph-row ph-gap-top"><span className="ph-grow">Site</span>{check.site.staging ? <Badge tone="a">Staging · not production</Badge> : <Badge tone="r">Live site</Badge>}</div>
      {!check.site.staging && <p className="ph-small ph-muted ph-right">{check.site.host}</p>}
    </div>
  );
}

// `onPublished({ id, title, url, staging, updated, result })`: `result` is what WordPress did with it
// (null when that answer was lost on the way).
export default function PublishScreen({ id, onPublished }) {
  const page = useLoad(getReviewPage, id);
  const check = useLoad(getPublishCheck, id);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState(null);
  // No answer came back and the page isn't up (yet): look again before offering to publish twice.
  const [unsure, setUnsure] = useState(false);

  const { data } = page;
  const approved = data?.page.status === 'approved';
  const plan = check.data && publishPlan(check.data);
  const ready = approved && plan?.canPublish && !check.loading && !check.error && !page.loading && !page.error;

  const finish = (url, result) => {
    onPublished({ id, title: data.page.title, url, staging: check.data.site.staging, updated: check.data.mode === 'update', result });
    go(`/published/${id}`, { replace: true });
  };

  // After a publish that ended in an error or without an answer: did the page go up all the same?
  const lookAgain = async (stillUnsure) => {
    setSending(true);
    const now = await getReviewPage(id).catch(() => null);
    if (wentLive(data.published, now?.published)) return finish(now.published.url, null);
    setUnsure(stillUnsure || !now);
    setSending(false);
    page.reload();
    check.reload();
  };

  const publish = async () => {
    setSending(true);
    setProblem(null);
    try {
      const result = await publishToWordPress(id);
      finish(result.draft.wordpress_url, result);
    } catch (e) {
      setProblem(e);
      // Our server answered with a reason: it's over. No answer: WordPress may still be working on it.
      await lookAgain(!e.status);
    }
  };

  return (
    <>
      <TopBar title="Publish page" />
      <main className="ph-body ph-above-bar ph-tall-bar">
        {page.error && <Problem error={page.error} onRetry={page.reload} />}
        {!data && page.loading && <Loading />}
        {data && (
          <div className="ph-card ph-padded">
            <div className="ph-row"><TypeBadge type={data.page.pageType} /><span className="ph-grow" />{approved && <Badge tone="g" dot>Approved</Badge>}</div>
            <h2 className="ph-publish-title">{data.page.title}</h2>
            {data.page.university && <p className="ph-small ph-muted">{data.page.university}</p>}
            <ul className="ph-lines">
              <Line tone={data.page.missing.length ? 'r' : 'g'} title={`${data.page.filled} required fields ready`} detail={data.page.missing.length ? `Still to fill: ${data.page.missing.join(', ')}` : 'All mandatory fields filled'} />
              {plan && <Line tone={plan.canPublish ? 'g' : 'a'} title={plan.title} detail={plan.detail} />}
              {approved && data.approval && <Line title={`Approved by ${data.approval.byMe ? 'you' : firstName(data.approval.by)}`} detail={`${dayLabel(data.approval.at, page.at)}, ${clockTime(data.approval.at)}`} />}
            </ul>
            <PhoneLink to={`/pages/${id}`} className="ph-text-link">Look at the page again</PhoneLink>
          </div>
        )}
        {approved && check.loading && <Loading>Checking WordPress…</Loading>}
        {approved && check.error && !check.loading && <Problem error={check.error} onRetry={check.reload} retryLabel="Check again" />}
        {data && !approved && !page.loading && <div className="ph-notice ph-a"><TriangleAlert size={18} aria-hidden="true" /><p>This page isn't approved any more, so it can't be published. Open it to see where it is.</p></div>}
        {approved && check.data && <Address check={check.data} />}
        {approved && check.data?.mode === 'update' && check.data.changes.length > 0 && (
          <div className="ph-card ph-padded">
            <h2 className="ph-label">These will change on the page</h2>
            <ul className="ph-bullets">{check.data.changes.map(label => <li key={label}>{label}</li>)}</ul>
            <p className="ph-small ph-muted">Anything typed into WordPress directly for this page is replaced.</p>
          </div>
        )}
        {approved && check.data?.mode === 'taken' && (
          <div className="ph-notice ph-a">
            <TriangleAlert size={18} aria-hidden="true" />
            <p>"{check.data.taken.title}" is already at this address on WordPress{check.data.taken.status === 'publish' ? '' : ' (not published)'}. Publishing would make a second page, so it's turned off here. Sort it out on the desktop first.</p>
          </div>
        )}
      </main>
      <div className="ph-bar">
        {problem && <Problem error={problem} />}
        {unsure && !sending && <p className="ph-small ph-muted ph-centred">The page isn't on WordPress yet, but it may still be going up. Wait a minute, then check before publishing again.</p>}
        {unsure
          ? <button type="button" className="ph-button ph-navy ph-wide" disabled={sending} onClick={() => { setProblem(null); lookAgain(false); }}>{sending ? 'Checking…' : 'Check again'}</button>
          : <button type="button" className="ph-button ph-orange ph-wide" disabled={!ready || sending} onClick={publish}><Globe size={18} aria-hidden="true" />{sending ? `${plan?.busy || 'Publishing'}… keep this open` : plan?.button || 'Publish'}</button>}
        <button type="button" className="ph-button ph-plain ph-wide" disabled={sending} onClick={() => go('/pages', { replace: true })}>{!approved && data ? 'Back to the queue' : data?.published ? 'Not now' : 'Later, keep in To publish'}</button>
      </div>
    </>
  );
}
