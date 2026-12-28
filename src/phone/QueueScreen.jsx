import { useState } from 'react';
import { ChevronRight, Info } from 'lucide-react';
import { Avatar, Badge, BottomNav, Loading, PhoneLink, Problem, Tabs, TypeBadge } from './parts.jsx';
import AccountButton from './AccountButton.jsx';
import { firstName, pathOfItem, timeAgo, toApprove, toPublish, typeChips } from './phoneLogic.js';

function QueueCard({ item, now }) {
  const approved = item.status === 'approved';
  return (
    <PhoneLink to={pathOfItem(item)} className="ph-card ph-queue-card">
      <span className="ph-row">
        <TypeBadge type={item.pageType} />
        <span className="ph-grow" />
        <span className="ph-small ph-muted">{timeAgo((approved && item.approvedAt) || item.sentAt, now)}</span>
      </span>
      <span className="ph-card-title">{item.title}</span>
      {item.university && <span className="ph-small ph-muted">{item.university}</span>}
      <span className="ph-row ph-gap-top">
        {approved ? (
          <Badge tone="g" dot>{item.approvedBy ? `Approved by ${firstName(item.approvedBy)}` : 'Approved'}</Badge>
        ) : (
          <>
            {item.sentBy && <Avatar name={item.sentBy} size={22} />}
            {item.missing > 0
              ? <Badge tone="r" dot>{item.missing} {item.missing === 1 ? 'field' : 'fields'} missing</Badge>
              : item.hasNote ? <Badge tone="a" dot>Note from {firstName(item.sentBy)}</Badge> : <Badge tone="g" dot>All fields filled</Badge>}
          </>
        )}
        {item.onWordPress && <Badge>Update</Badge>}
        <span className="ph-grow" />
        <ChevronRight size={18} className="ph-faint" aria-hidden="true" />
      </span>
    </PhoneLink>
  );
}

// Pages waiting for the Admin. `view` ({ tab, type }) is kept by PhoneApp, so coming back from a page
// finds the list as it was left.
export default function QueueScreen({ queue, error, onRetry, view, onView, onOpenFullSite }) {
  const [shown, setShown] = useState(30);
  const items = queue?.items || [];
  const approve = toApprove(items);
  const publish = toPublish(items);
  const inTab = view.tab === 'publish' ? publish : approve;
  const chips = typeChips(inTab);
  // The last page of a type may have gone since it was picked.
  const type = chips.some(c => c.id === view.type) ? view.type : 'all';
  const list = type === 'all' ? inTab : inTab.filter(i => i.pageType === type);

  return (
    <>
      <div className="ph-head">
        <div className="ph-row">
          <h1 className="ph-grow">Pages</h1>
          <AccountButton onOpenFullSite={onOpenFullSite} />
        </div>
        <p className="ph-muted ph-text">{queue ? (items.length ? `${items.length} waiting on you` : 'Nothing waiting on you') : ' '}</p>
        <Tabs label="Which pages" value={view.tab} onChange={(tab) => { setShown(30); onView({ tab, type: 'all' }); }}
          options={[{ id: 'approve', label: 'To approve', count: queue ? approve.length : undefined }, { id: 'publish', label: 'To publish', count: queue ? publish.length : undefined }]} />
        {chips.length > 2 && (
          <div className="ph-chips" role="group" aria-label="Page type">
            {chips.map(c => (
              <button key={c.id} type="button" className="ph-chip" aria-pressed={c.id === type} onClick={() => onView({ ...view, type: c.id })}>{c.label} {c.count}</button>
            ))}
          </div>
        )}
      </div>
      <main className="ph-body ph-above-nav">
        {error && <Problem error={error} onRetry={onRetry} />}
        {!queue && !error && <Loading />}
        {queue && !list.length && (
          <div className="ph-card ph-empty">
            <p className="ph-card-title">{view.tab === 'publish' ? 'Nothing to publish' : 'Nothing to approve'}</p>
            <p className="ph-text ph-muted">{view.tab === 'publish' ? 'Pages you approve wait here until they\'re published.' : 'Pages show up here when the Senior sends them to you.'}</p>
          </div>
        )}
        {list.slice(0, shown).map(item => <QueueCard key={item.id} item={item} now={queue.now} />)}
        {list.length > shown && <button type="button" className="ph-button ph-white" onClick={() => setShown(n => n + 30)}>Show more ({list.length - shown})</button>}
        {queue && (
          <div className="ph-notice ph-b">
            <Info size={16} aria-hidden="true" />
            <p>One page at a time on the phone. Bulk approve, bulk publish and delete stay on desktop.</p>
          </div>
        )}
      </main>
      <BottomNav current="queue" />
    </>
  );
}
