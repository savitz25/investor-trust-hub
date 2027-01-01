import { NextResponse, type NextRequest } from 'next/server';
import { isHostLaunchIndexable } from '@ith/config';
import { normalizedPublishedStatePath } from '@/lib/published-state-path';
import { updateSession } from '@/lib/supabase/middleware';

/**
 * Gate B enforcement. HTML meta is not enough: the same deployment can be
 * reached via .vercel.app after SITE_INDEXING_ENABLED=true. Preview hosts
 * never receive an indexable robots header.
 */
export async function middleware(request: NextRequest) {
  const statePath = normalizedPublishedStatePath(request.nextUrl.pathname);
  if (statePath) {
    const url = request.nextUrl.clone();
    url.pathname = statePath;
    return NextResponse.redirect(url, 308);
  }
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  const response = await updateSession(request);
  if (!isHostLaunchIndexable(host)) {
    response.headers.set('X-Robots-Tag', 'noindex, follow');
  }
  return response;
}

export const config = {
  matcher: [
    // Keep /api/* on this matcher so updateSession can refresh existing sb-*
    // cookies. Exclude specialist-identity so consume/revoke never inherit
    // leftover Account A cookies from middleware refresh.
    '/((?!_next/static|_next/image|brand/|favicon.ico|icon.svg|icon.png|apple-icon.png|apple-touch-icon.png|opengraph-image|api/specialist-identity(?:/|$)).*)',
  ],
};
