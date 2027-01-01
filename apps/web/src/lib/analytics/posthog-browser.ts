'use client';

import type { PostHog } from 'posthog-js';
import {
  analyticsEnvironment,
  isPosthogExcludedPath,
  posthogHonorsPrivacySignals,
  posthogHost,
  posthogProjectToken,
  shouldEnablePosthog,
} from './environment';
import { createPosthogClientGate } from './posthog-gate';
import { installAnalyticsTransportGuard, maskReplayDomAttribute, sanitizeCaptureResult } from './privacy';
import { TRUSTHUB_HUB } from './trusthub-events';

/**
 * Live collection matching Move, Insurance, and Lender. No consent popup and no survey popup.
 * Page views are sent by PosthogPageviews on App Router pathname changes,
 * so capture_pageview stays false and URLs are sanitized once.
 * Session recording stays on. maskTextSelector, maskTextFn, and maskInputFn
 * run inside rrweb before snapshot compression. maskAttributeFn masks
 * value-bearing attributes, private data attributes, and inline widths in
 * that same pass, and keeps only the origin and path of URL attributes.
 * Password, file, hidden, and payment-style inputs are blocked.
 */
function maskReplayText(text: string): string {
  return '*'.repeat(text.length);
}

export const POSTHOG_INIT_CONFIG = {
  person_profiles: 'identified_only',
  capture_pageview: false,
  capture_pageleave: true,
  capture_exceptions: false,
  persistence: 'localStorage+cookie',
  autocapture: true,
  disable_session_recording: false,
  disable_surveys: true,
  // Remote project config can turn heatmaps on. Keep both the current and
  // deprecated option names false so $$heatmap never records full URLs.
  capture_heatmaps: false,
  enable_heatmaps: false,
  save_campaign_params: false,
  custom_campaign_params: [],
  session_recording: {
    maskAllInputs: true,
    maskInputOptions: {
      password: true,
      email: true,
      text: true,
      tel: true,
      search: true,
      number: true,
      url: true,
      textarea: true,
    },
    maskTextSelector: '*',
    maskTextFn: maskReplayText,
    maskInputFn: maskReplayText,
    maskAttributeFn: (name: string, value: string, element?: Element) => maskReplayDomAttribute(name, value, element),
    blockSelector:
      'input[type="password"], input[type="file"], input[type="hidden"], input[autocomplete="cc-number"], input[autocomplete="cc-csc"], input[autocomplete="cc-exp"], input[name*="card"], input[name*="cvv"], input[name*="cvc"]',
  },
} as const;

async function loadPosthog(): Promise<PostHog | null> {
  const token = posthogProjectToken();
  if (!token) return null;
  installAnalyticsTransportGuard();
  const posthog = (await import('posthog-js')).default;
  posthog.init(token, {
    ...POSTHOG_INIT_CONFIG,
    custom_campaign_params: [],
    api_host: posthogHost(),
    respect_dnt: posthogHonorsPrivacySignals(),
    before_send: (event) => {
      if (typeof window !== 'undefined' && isPosthogExcludedPath(window.location.pathname)) return null;
      return sanitizeCaptureResult(event);
    },
    loaded: (instance) => {
      instance.register({
        hub: TRUSTHUB_HUB,
        environment: analyticsEnvironment(),
      });
      if (isPosthogExcludedPath(window.location.pathname)) instance.stopSessionRecording();
    },
  });
  return posthog;
}

const gate = createPosthogClientGate<PostHog>(loadPosthog);

/** Already loaded client, if any. Does not initialize PostHog. */
export function peekPosthogBrowser(): PostHog | null {
  if (typeof window === 'undefined') return null;
  return gate.peek();
}

export async function getPosthogBrowser(): Promise<PostHog | null> {
  try {
    if (typeof window === 'undefined') return null;
    if (!shouldEnablePosthog()) return null;
    if (isPosthogExcludedPath(window.location.pathname)) return null;
    return await gate.get();
  } catch {
    return null;
  }
}
