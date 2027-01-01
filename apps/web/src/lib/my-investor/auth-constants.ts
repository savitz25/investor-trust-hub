import { MY_INVESTOR_PATH } from '@/lib/my-investor/types';

export const AUTH_CALLBACK_PATH = '/auth/callback';
export const AUTH_CONFIRM_PATH = '/auth/confirm';
export const HUB_CANONICAL_ORIGIN = 'https://www.investortrusthub.com';
const HUB_HOST_FRAGMENT = 'investortrusthub.com';

function requestHostOrigin(request: Request): string | null {
  const hostRaw = ((request.headers.get('x-forwarded-host') || request.headers.get('host') || '')
    .split(',')[0] ?? '')
    .trim()
    .toLowerCase();
  if (!hostRaw) return null;
  const hostname = hostRaw.replace(/:\d+$/, '');
  const previewOrLocal =
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname.endsWith('.vercel.app');
  if (!previewOrLocal) return null;
  const proto = ((request.headers.get('x-forwarded-proto') || (hostname === 'localhost' || hostname === '127.0.0.1' ? 'http' : 'https'))
    .split(',')[0] ?? 'https')
    .trim();
  return `${proto}://${hostRaw}`.replace(/\/$/, '');
}

export function resolveSiteOrigin(request?: Request | null): string {
  if (request) {
    const requestOrigin = requestHostOrigin(request);
    if (requestOrigin) return requestOrigin;
  }

  const env = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/$/, '');
  if (env) {
    try {
      if (new URL(env).hostname.toLowerCase().includes(HUB_HOST_FRAGMENT)) {
        if (env.includes('investortrusthub.com') && !env.includes('localhost')) {
          return HUB_CANONICAL_ORIGIN;
        }
        return env;
      }
    } catch {
      /* ignore */
    }
  }

  if (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test') {
    return env || 'http://localhost:3000';
  }

  return HUB_CANONICAL_ORIGIN;
}

export function sanitizePostLoginPath(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//')) {
    return MY_INVESTOR_PATH;
  }
  if (next.startsWith('/auth/')) return MY_INVESTOR_PATH;
  try {
    const parsed = new URL(next, HUB_CANONICAL_ORIGIN);
    if (parsed.origin !== new URL(HUB_CANONICAL_ORIGIN).origin) {
      return MY_INVESTOR_PATH;
    }
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}` || MY_INVESTOR_PATH;
    if (parsed.pathname.startsWith('//') || path.startsWith('//')) return MY_INVESTOR_PATH;
    return path;
  } catch {
    return MY_INVESTOR_PATH;
  }
}

export function investorAuthSuccessUrl(next?: string | null, origin?: string): string {
  const path = sanitizePostLoginPath(next);
  const url = new URL(path, origin || HUB_CANONICAL_ORIGIN);
  url.searchParams.set('auth', 'success');
  return url.toString();
}

export function investorAuthErrorUrl(next?: string | null, origin?: string): string {
  const path = sanitizePostLoginPath(next);
  const url = new URL(path, origin || HUB_CANONICAL_ORIGIN);
  url.searchParams.set('auth', 'error');
  return url.toString();
}

export function authCallbackUrl(nextPath: string, origin?: string): string {
  const base = (origin || HUB_CANONICAL_ORIGIN).replace(/\/$/, '');
  const next = sanitizePostLoginPath(nextPath);
  return `${base}${AUTH_CALLBACK_PATH}?next=${encodeURIComponent(next)}&hub=investor`;
}
