export type AnalyticsEnvironment = 'production' | 'preview' | 'development';

/** Plain env bag. Tests pass their own; the app uses the statically inlined defaults below. */
export type AnalyticsEnvInput = Readonly<Record<string, string | undefined>>;

let runtimeEnvironment: AnalyticsEnvironment | null = null;

/**
 * Next.js only inlines NEXT_PUBLIC_* values into the client bundle when the code
 * reads them as literal `process.env.NEXT_PUBLIC_X` member expressions. Reading
 * them through an alias (`input = process.env; input.NEXT_PUBLIC_X`) leaves the
 * browser with an empty process.env, so the key would never reach the client.
 * Every analytics env read therefore goes through this literal snapshot.
 */
export function publicAnalyticsEnv(): AnalyticsEnvInput {
  try {
    return {
      NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
      NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
      NEXT_PUBLIC_POSTHOG_DEBUG: process.env.NEXT_PUBLIC_POSTHOG_DEBUG,
      NEXT_PUBLIC_POSTHOG_ACTIVATION: process.env.NEXT_PUBLIC_POSTHOG_ACTIVATION,
      NEXT_PUBLIC_POSTHOG_PRIVACY_SIGNALS: process.env.NEXT_PUBLIC_POSTHOG_PRIVACY_SIGNALS,
      NEXT_PUBLIC_VERCEL_ENV: process.env.NEXT_PUBLIC_VERCEL_ENV,
      VERCEL_ENV: process.env.VERCEL_ENV,
    };
  } catch {
    return {};
  }
}

export function normalizeAnalyticsEnvironment(value: string | null | undefined): AnalyticsEnvironment {
  if (value === 'production' || value === 'preview' || value === 'development') return value;
  return 'development';
}

/** Server layouts pass VERCEL_ENV into the client. Process env is the fallback for tests. */
export function setRuntimeAnalyticsEnvironment(value: string | null | undefined): void {
  runtimeEnvironment = normalizeAnalyticsEnvironment(value);
}

export function resetRuntimeAnalyticsEnvironmentForTests(): void {
  runtimeEnvironment = null;
}

/**
 * Vercel sets VERCEL_ENV at build and runtime. The client bundle only inlines
 * NEXT_PUBLIC_* values, so next.config copies VERCEL_ENV onto
 * NEXT_PUBLIC_VERCEL_ENV at build time. No dashboard env change is required.
 */
export function analyticsEnvironment(input: AnalyticsEnvInput = publicAnalyticsEnv()): AnalyticsEnvironment {
  if (runtimeEnvironment) return runtimeEnvironment;
  const vercel = (input.NEXT_PUBLIC_VERCEL_ENV || input.VERCEL_ENV || '').trim().toLowerCase();
  if (vercel === 'production' || vercel === 'preview' || vercel === 'development') return vercel;
  return 'development';
}

/**
 * Production token. Only NEXT_PUBLIC_POSTHOG_KEY turns collection on.
 * NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN is ignored so an old name cannot enable it.
 */
export function posthogProjectToken(input: AnalyticsEnvInput = publicAnalyticsEnv()): string {
  return (input.NEXT_PUBLIC_POSTHOG_KEY || '').trim();
}

/** @deprecated Use posthogProjectToken. */
export function posthogKey(input: AnalyticsEnvInput = publicAnalyticsEnv()): string {
  return posthogProjectToken(input);
}

export function posthogHost(input: AnalyticsEnvInput = publicAnalyticsEnv()): string {
  return (input.NEXT_PUBLIC_POSTHOG_HOST || '').trim();
}

/**
 * Do Not Track and Global Privacy Control turn analytics off.
 * The privacy page states that policy. No operator flag is required.
 */
export function posthogHonorsPrivacySignals(): boolean {
  return true;
}

export type BrowserPrivacySignals = { gpc: boolean; dnt: string | null };

export function readBrowserPrivacySignals(): BrowserPrivacySignals {
  if (typeof navigator === 'undefined') return { gpc: false, dnt: null };
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean; doNotTrack?: string | null };
  const dnt = nav.doNotTrack;
  return {
    gpc: nav.globalPrivacyControl === true,
    dnt: dnt == null ? null : String(dnt),
  };
}

export function privacySignalBlocksPosthog(signal: BrowserPrivacySignals = readBrowserPrivacySignals()): boolean {
  if (!posthogHonorsPrivacySignals()) return false;
  return signal.gpc || signal.dnt === '1' || signal.dnt === 'yes';
}

/** Browser Do Not Track or Global Privacy Control opts out of product analytics. */
export function analyticsBrowserOptOut(): boolean {
  try {
    return privacySignalBlocksPosthog();
  } catch {
    return false;
  }
}

export type BrowserSignals = {
  webdriver?: boolean;
  userAgent?: string | null;
};

/**
 * Playwright sets navigator.webdriver. Headless Chrome and crawlers identify
 * themselves in the user agent. Same skip as Contractor #194 and Insurance #129.
 */
const AUTOMATED_BROWSER_UA =
  /bot|crawl|spider|slurp|headless|phantom|selenium|puppeteer|playwright|lighthouse|wget|curl\/|python-requests|go-http-client|bytespider|gptbot|claudebot|ahrefs|semrush|pingdom|facebookexternalhit/i;

export function isAutomatedBrowser(signals?: BrowserSignals): boolean {
  try {
    const webdriver =
      signals?.webdriver ?? (typeof navigator !== 'undefined' && navigator.webdriver === true);
    if (webdriver) return true;
    const userAgent =
      signals && 'userAgent' in signals
        ? signals.userAgent || ''
        : typeof navigator !== 'undefined'
          ? navigator.userAgent || ''
          : '';
    return AUTOMATED_BROWSER_UA.test(userAgent);
  } catch {
    return false;
  }
}

/** Admin screens are never collected, including after a client-side navigation. */
export function isPosthogAdminPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const path = pathname.split('?')[0]?.split('#')[0] || '/';
  return path === '/admin' || path.startsWith('/admin/');
}

/**
 * Auth and callback routes carry one-time codes.
 * Investor excludes the same paths Insurance and Lender exclude.
 */
export function isPosthogAuthPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const path = pathname.split('?')[0]?.split('#')[0] || '/';
  if (path === '/auth/callback' || path.startsWith('/auth/callback/')) return true;
  if (path === '/auth/confirm' || path.startsWith('/auth/confirm/')) return true;
  if (path === '/auth/network-handoff' || path.startsWith('/auth/network-handoff/')) return true;
  if (path.startsWith('/api/auth/')) return true;
  if (path.startsWith('/api/specialist-identity/')) return true;
  if (path === '/my-investor-trust-hub/handoff-error' || path.startsWith('/my-investor-trust-hub/handoff-error/')) {
    return true;
  }
  return false;
}

export function isPosthogExcludedPath(pathname: string | null | undefined): boolean {
  return isPosthogAdminPath(pathname) || isPosthogAuthPath(pathname);
}

function hostnameIsLocal(hostname: string): boolean {
  const host = hostname.replace(/^www\./, '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local');
}

/** Missing key or host, non-production, localhost, or an automated browser is a no-op. Never throws. */
export function shouldEnablePosthog(
  input: AnalyticsEnvInput = publicAnalyticsEnv(),
  signals?: BrowserSignals,
): boolean {
  try {
    if (analyticsEnvironment(input) !== 'production') return false;
    if (!posthogProjectToken(input) || !posthogHost(input)) return false;
    if (privacySignalBlocksPosthog()) return false;
    if (isAutomatedBrowser(signals)) return false;
    if (typeof window !== 'undefined') {
      if (hostnameIsLocal(window.location.hostname)) return false;
    }
    return true;
  } catch {
    return false;
  }
}
