import type { NextConfig } from 'next';
import { SECURITY_HEADERS, parseCanonicalHost, parseIndexableHosts } from '@ith/config';

function hostRedirects() {
  const canonical = parseCanonicalHost();
  if (!canonical) {
    return [];
  }
  return parseIndexableHosts()
    .filter((host) => host !== canonical)
    .map((host) => ({
      source: '/:path*',
      has: [{ type: 'host' as const, value: host }],
      destination: `https://${canonical}/:path*`,
      permanent: true,
    }));
}

function securityHeaders() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  let supabaseOrigin = '';
  if (supabaseUrl) {
    try {
      supabaseOrigin = new URL(supabaseUrl).origin;
    } catch {
      supabaseOrigin = '';
    }
  }
  const posthogHost = process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim();
  let posthogOrigin = '';
  if (posthogHost) {
    try {
      posthogOrigin = new URL(posthogHost).origin;
    } catch {
      posthogOrigin = '';
    }
  }
  const posthogAssetsOrigin = posthogOrigin.includes('://us.i.posthog.com')
    ? 'https://us-assets.i.posthog.com'
    : posthogOrigin.includes('://eu.i.posthog.com')
      ? 'https://eu-assets.i.posthog.com'
      : '';
  const connect = ["'self'", supabaseOrigin, posthogOrigin, posthogAssetsOrigin].filter(Boolean).join(' ');
  const scripts = ["'self'", "'unsafe-inline'", posthogOrigin, posthogAssetsOrigin].filter(Boolean).join(' ');
  return SECURITY_HEADERS.map((header) => {
    if (header.key !== 'Content-Security-Policy') return header;
    return {
      ...header,
      value: header.value
        .replace("connect-src 'self'", `connect-src ${connect}`)
        .replace("script-src 'self' 'unsafe-inline'", `script-src ${scripts}`),
    };
  });
}

const nextConfig: NextConfig = {
  // VERCEL_ENV is a system variable. Copy it so the browser can set the
  // analytics `environment` super property without a dashboard env change.
  env: {
    NEXT_PUBLIC_VERCEL_ENV: process.env.VERCEL_ENV || process.env.NEXT_PUBLIC_VERCEL_ENV || '',
  },
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ['pg'],
  transpilePackages: ['@ith/domain', '@ith/config', '@ith/ui'],
  // Block HTML until generateMetadata resolves so crawlers and QA see one
  // document title instead of streamed layout fallbacks.
  htmlLimitedBots: /./,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders(),
      },
      {
        // Ask mint puts the raw nonce on the begin redirect. Do not send it as a referrer.
        source: '/api/specialist-identity/:path*',
        headers: [
          { key: 'Cache-Control', value: 'no-store' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
    ];
  },
  async redirects() {
    return hostRedirects();
  },
};

export default nextConfig;
