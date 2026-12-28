import { useSyncExternalStore } from 'react';
import { parseRoute } from './phoneLogic.js';

// Which screen is showing, kept in the address after "#". Each step inside the app is numbered in the
// history, so the arrow at the top goes back when there's somewhere to go back to, and to the queue
// when the screen was opened from a link.
const listeners = new Set();
const depth = () => window.history.state?.phoneDepth || 0;

function subscribe(listener) {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  window.addEventListener('hashchange', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
    window.removeEventListener('hashchange', listener);
  };
}

export function go(path, { replace = false, keepScroll = false } = {}) {
  if (replace) window.history.replaceState({ phoneDepth: depth() }, '', `#${path}`);
  else window.history.pushState({ phoneDepth: depth() + 1 }, '', `#${path}`);
  listeners.forEach(listener => listener());
  if (!keepScroll) window.scrollTo(0, 0);
}

export function goBack(otherwise = '/pages') {
  if (depth() > 0) window.history.back();
  else go(otherwise, { replace: true });
}

export const usePhoneRoute = () => parseRoute(useSyncExternalStore(subscribe, () => window.location.hash));
