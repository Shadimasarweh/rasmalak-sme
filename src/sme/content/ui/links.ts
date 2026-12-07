import { safeNextPath } from '@/lib/routes';

/**
 * Deep links between alerts, lessons and calculators (W3b-03, LRN-04). Each link carries where it
 * came from and the exact path (with its filters) to return to; only paths inside the app are
 * accepted as a return, so a crafted link cannot send anyone elsewhere.
 */
const FROM = /^(action|lesson|view):[A-Za-z0-9_-]{1,64}$|^home$|^plan$/;

export type LinkOrigin = { kind: 'action' | 'lesson' | 'view'; id: string } | { kind: 'home' | 'plan' };

export function parseFrom(raw: string | null): LinkOrigin | null {
  if (!raw || !FROM.test(raw)) return null;
  if (raw === 'home' || raw === 'plan') return { kind: raw };
  const [kind, id] = raw.split(':') as ['action' | 'lesson' | 'view', string];
  return { kind, id };
}

export function safeReturnPath(raw: string | null): string | null {
  return safeNextPath(raw);
}

/** The current path with its query and hash, to come back to exactly this view. */
export function currentPath(hash?: string): string {
  if (typeof window === 'undefined') return '/sme/dashboard';
  return `${window.location.pathname}${window.location.search}${hash ? `#${hash}` : window.location.hash}`;
}

function withContext(path: string, from: string, returnTo: string | null): string {
  const q = new URLSearchParams({ from });
  const back = safeReturnPath(returnTo);
  if (back) q.set('return', back);
  return `${path}?${q.toString()}`;
}

export function lessonHref(slug: string, from: string, returnTo: string | null): string {
  return withContext(`/sme/learn/${encodeURIComponent(slug)}`, from, returnTo);
}

export function toolHref(code: string, from: string, returnTo: string | null): string {
  return withContext(`/sme/tools/${encodeURIComponent(code)}`, from, returnTo);
}
