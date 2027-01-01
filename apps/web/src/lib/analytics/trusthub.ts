'use client';

import { analyticsEnvironment, isPosthogExcludedPath, shouldEnablePosthog } from './environment';
import { getPosthogBrowser, peekPosthogBrowser } from './posthog-browser';
import {
  analyticsDistinctId,
  boundedCapabilityState,
  boundedResultCount,
  boundedStateToken,
  sanitizeAnalyticsUrl,
  sanitizePathname,
  stripForbiddenProperties,
} from './privacy';
import {
  PROFILE_CLASSES,
  TRUSTHUB_HUB,
  TRUSTHUB_SURFACES,
  type TrustHubEventName,
  type TrustHubSurface,
} from './trusthub-events';

export type TrustHubCaptureOptions = {
  /** Use before a GET navigation. Does not sleep. */
  sendBeforeUnload?: boolean;
};

const SURFACES = new Set<string>(TRUSTHUB_SURFACES);
const CLASSES = new Set<string>(PROFILE_CLASSES);

export function prepareTrustProperties(
  extra?: Record<string, unknown>,
): Record<string, string | number | boolean> {
  const draft: Record<string, unknown> = {
    hub: TRUSTHUB_HUB,
    environment: analyticsEnvironment(),
  };
  if (extra) {
    if (typeof extra.surface === 'string' && SURFACES.has(extra.surface)) draft.surface = extra.surface;
    if (typeof extra.success === 'boolean') draft.success = extra.success;
    const state = boundedStateToken(extra.state);
    if (state) draft.state = state;
    const capability = boundedCapabilityState(extra.capability_state);
    if (capability) draft.capability_state = capability;
    const count = boundedResultCount(extra.result_count);
    if (count !== undefined) draft.result_count = count;
    if (typeof extra.profile_class === 'string' && CLASSES.has(extra.profile_class)) {
      draft.profile_class = extra.profile_class;
    }
    if (typeof extra.$pathname === 'string') draft.$pathname = sanitizePathname(extra.$pathname);
    if (typeof extra.$current_url === 'string') {
      const url = sanitizeAnalyticsUrl(extra.$current_url);
      if (url) draft.$current_url = url;
    }
  }
  return stripForbiddenProperties(draft);
}

export function captureTrustEvent(
  event: TrustHubEventName | string,
  properties?: Record<string, unknown>,
  options?: TrustHubCaptureOptions,
): void {
  try {
    if (!shouldEnablePosthog()) return;
    if (typeof window !== 'undefined' && isPosthogExcludedPath(window.location.pathname)) return;
    const payload = prepareTrustProperties(properties);
    void getPosthogBrowser()
      .then((posthog) => {
        if (!posthog) return;
        if (options?.sendBeforeUnload) {
          posthog.capture(event, payload, { send_instantly: true, transport: 'sendBeacon' });
          return;
        }
        posthog.capture(event, payload);
      })
      .catch(() => undefined);
  } catch {
    // Observability must never break a research flow.
  }
}

let lastPageviewKey = '';

/** In-memory pageview dedupe key: the full location without the hash. Never sent to PostHog. */
export function pageviewDedupeKey(pathname: string, href?: string): string {
  return (href || pathname || '/').split('#')[0] || '/';
}

export function captureSanitizedPageview(pathname: string, href?: string): void {
  try {
    if (isPosthogExcludedPath(pathname)) return;
    const path = sanitizePathname(pathname);
    const current = sanitizeAnalyticsUrl(href || pathname) || path;
    const dedupeKey = pageviewDedupeKey(pathname, href);
    if (lastPageviewKey === dedupeKey) return;
    lastPageviewKey = dedupeKey;
    captureTrustEvent('$pageview', {
      surface: 'app_router' satisfies TrustHubSurface,
      $pathname: path,
      $current_url: current,
    });
  } catch {
    // ignore
  }
}

export function resetPageviewDedupeForTests(): void {
  lastPageviewKey = '';
}

export type PosthogIdentityClient = {
  identify: (distinctId: string, properties?: Record<string, string>) => void;
  reset: () => void;
  _isIdentified?: () => boolean;
};

/**
 * Signed-in: identify the opaque account id and the hub only.
 * Signed-out: reset only when PostHog still has an identified person, so a
 * guest session is not rotated on every page load.
 */
export function syncPosthogIdentity(
  client: PosthogIdentityClient | null,
  distinctId: string | null | undefined,
): 'identified' | 'reset' | 'skipped' {
  if (!client) return 'skipped';
  const accountId = analyticsDistinctId(distinctId);
  if (accountId) {
    client.identify(accountId, { hub: TRUSTHUB_HUB });
    return 'identified';
  }
  if (client._isIdentified?.()) {
    client.reset();
    return 'reset';
  }
  return 'skipped';
}

export function identifyTrustHubUser(distinctId: string | null | undefined): void {
  try {
    if (!analyticsDistinctId(distinctId)) return;
    if (!shouldEnablePosthog()) return;
    if (typeof window !== 'undefined' && isPosthogExcludedPath(window.location.pathname)) return;
    void getPosthogBrowser()
      .then((posthog) => {
        syncPosthogIdentity(posthog, distinctId);
      })
      .catch(() => undefined);
  } catch {
    // ignore
  }
}

export function resetTrustHubUser(): void {
  try {
    if (typeof window !== 'undefined' && isPosthogExcludedPath(window.location.pathname)) {
      peekPosthogBrowser()?.reset();
      return;
    }
    void getPosthogBrowser()
      .then((posthog) => {
        posthog?.reset();
      })
      .catch(() => undefined);
  } catch {
    // ignore
  }
}
