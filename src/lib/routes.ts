export const HOME_ROUTE = '/sme/dashboard';
export const ORG_SETUP_ROUTE = '/sme/setup';
export const INVITE_ROUTE_PREFIX = '/sme/invite/';

// Routes under /sme that a signed-in user without an organization must still reach.
export function isOrgOptionalRoute(pathname: string): boolean {
  return pathname === ORG_SETUP_ROUTE || pathname.startsWith(INVITE_ROUTE_PREFIX);
}

const LEGACY_PREFIX = '/crm/';

// Only same-site app paths are accepted, so a crafted link cannot bounce a user to another site.
// Links made before the rename to Rasmalak SME (6 Dec 2026) still say /crm/; they map to /sme/.
export function safeNextPath(raw: string | null | undefined): string | null {
  const path = raw?.startsWith(LEGACY_PREFIX) ? `/sme/${raw.slice(LEGACY_PREFIX.length)}` : raw;
  if (!path || !path.startsWith('/sme/')) return null;
  if (path.startsWith('//') || path.includes('\\') || path.includes('://')) return null;
  return path;
}

export function nextPathFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  return safeNextPath(new URLSearchParams(window.location.search).get('next'));
}

export function withNext(path: string, next: string): string {
  return `${path}?next=${encodeURIComponent(next)}`;
}
