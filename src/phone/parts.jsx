import { useEffect, useRef } from 'react';
import { ChevronLeft, CircleAlert, House, Activity as ActivityIcon, LoaderCircle } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { avatarColour, initials, pageTypeOf } from './phoneLogic.js';
import { go, goBack } from './usePhoneRoute.js';

// The pieces every phone screen is built from. Looks are in phone.css.

export function Badge({ tone = 'n', dot = false, children }) {
  return <span className={`ph-badge ph-${tone}`}>{dot && <span className="ph-dot" />}{children}</span>;
}

export function TypeBadge({ type }) {
  const { label, tone } = pageTypeOf(type);
  return <Badge tone={tone}>{label}</Badge>;
}

export function Avatar({ name, size = 28 }) {
  return (
    <span className="ph-avatar" aria-hidden="true" style={{ width: size, height: size, fontSize: Math.round(size * 0.38), background: avatarColour(name) }}>
      {initials(name)}
    </span>
  );
}

// A link to another phone screen. A real link, so it can be long-pressed or opened in a new tab.
export function PhoneLink({ to, replace = false, className, children }) {
  const onClick = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    go(to, { replace });
  };
  return <a href={`#${to}`} onClick={onClick} className={className}>{children}</a>;
}

export function TopBar({ title, children }) {
  return (
    <header className="ph-topbar">
      <button type="button" className="ph-icon-button" aria-label="Back" onClick={() => goBack()}><ChevronLeft size={22} /></button>
      <h1 className="ph-topbar-title">{title}</h1>
      {children}
    </header>
  );
}

// options: [{ id, label, count? }]
export function Tabs({ label, options, value, onChange }) {
  return (
    <div className="ph-tabs" role="group" aria-label={label}>
      {options.map(o => (
        <button key={o.id} type="button" className="ph-tab" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>
          {o.label}{o.count !== undefined && <span className="ph-count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

const NAV = [
  { to: '/pages', name: 'queue', label: 'Pages', Icon: House },
  { to: '/activity', name: 'activity', label: 'Activity', Icon: ActivityIcon }
];
export function BottomNav({ current }) {
  return (
    <nav className="ph-nav" aria-label="Main">
      {NAV.map(({ to, name, label, Icon }) => (
        <a key={name} href={`#${to}`} aria-current={name === current ? 'page' : undefined}
          onClick={(e) => { e.preventDefault(); if (name !== current) go(to, { replace: true }); }}>
          <Icon size={22} aria-hidden="true" />{label}
        </a>
      ))}
    </nav>
  );
}

export function Loading({ children = 'Loading…' }) {
  return <p className="ph-loading" role="status"><LoaderCircle size={18} className="ph-spin" aria-hidden="true" />{children}</p>;
}

// What went wrong, with the way on: try again, or sign in when the session has run out.
export function Problem({ error, onRetry, retryLabel = 'Try again' }) {
  const { refreshCurrentUser } = useAuth();
  const signedOut = error?.status === 401;
  const act = signedOut ? refreshCurrentUser : onRetry;
  return (
    <div className="ph-notice ph-r" role="alert">
      <CircleAlert size={18} aria-hidden="true" />
      <div className="ph-grow">
        <p>{signedOut ? 'You\'ve been signed out.' : error?.message || String(error)}</p>
        {act && <button type="button" className="ph-notice-button" onClick={act}>{signedOut ? 'Sign in' : retryLabel}</button>}
      </div>
    </div>
  );
}

// A panel from the bottom of the screen. The browser's own dialog: it keeps the keyboard and screen
// readers inside, and closes on Escape.
export function Sheet({ label, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className="ph-sheet" aria-label={label}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ph-sheet-body">
        <span className="ph-sheet-grip" aria-hidden="true" />
        {children}
      </div>
    </dialog>
  );
}
