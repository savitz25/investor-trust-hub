import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  analyticsBrowserOptOut,
  isAutomatedBrowser,
  isPosthogAdminPath,
  isPosthogAuthPath,
  posthogHost,
  posthogKey,
  posthogHonorsPrivacySignals,
  publicAnalyticsEnv,
  resetRuntimeAnalyticsEnvironmentForTests,
  shouldEnablePosthog,
} from '@/lib/analytics/environment';
import {
  analyticsDistinctId,
  isReplayEvent,
  maskReplayDomAttribute,
  REPLAY_MASK_TEXT_SELECTOR,
  isDisallowedCampaignPropertyKey,
  isSensitiveQueryKey,
  sanitizeAnalyticsRequestBody,
  sanitizeAnalyticsUrl,
  sanitizeCaptureResult,
  sanitizeHeatmapData,
  sanitizePathname,
  stripElementsChainUrls,
  stripElementsChainText,
  stripForbiddenProperties,
  stripHeatmapUrlKey,
  suppressExceptionCapture,
} from '@/lib/analytics/privacy';
import { POSTHOG_INIT_CONFIG } from '@/lib/analytics/posthog-browser';
import { TRUSTHUB_HUB } from '@/lib/analytics/trusthub-events';
import { pageviewDedupeKey, syncPosthogIdentity } from '@/lib/analytics/trusthub';

describe('analytics URL sanitizer', () => {
  it('strips every query param except safe utm_source, utm_medium, and utm_campaign', () => {
    const url = sanitizeAnalyticsUrl(
      'https://www.investortrusthub.com/ask?q=who%20should%20I%20hire&state=FL&page=2&utm_source=preview&identity=Secret%20Firm&raum=Under%20%2425M',
    );
    expect(url).toBe('https://www.investortrusthub.com/ask?utm_source=preview');
    expect(url).not.toContain('who');
    expect(url).not.toContain('Secret');
    expect(url).not.toContain('identity=');
    expect(url).not.toContain('q=');
    expect(url).not.toContain('state=');
    expect(url).not.toContain('page=');
    expect(url).not.toContain('raum=');
  });

  it('strips credential and phrase params from relative and absolute URLs', () => {
    const auth = sanitizeAnalyticsUrl('https://www.investortrusthub.com/firm/example?code=secret&email=person%40example.com&next=/my');
    expect(auth).toBeTruthy();
    expect(auth).not.toMatch(/secret|person@|code=|email=/);
    const phrase = sanitizeAnalyticsUrl('/firms?note=find+me+an+advisor&firmType=RIA');
    expect(phrase).toBe('https://www.investortrusthub.com/firms');
  });

  it('drops userinfo and hash fragments', () => {
    expect(sanitizeAnalyticsUrl('https://user:pass@www.investortrusthub.com/ask?q=hidden#section')).toBe(
      'https://www.investortrusthub.com/ask',
    );
  });

  it('does not throw on garbage and returns undefined', () => {
    expect(() => sanitizeAnalyticsUrl('http://[')).not.toThrow();
    expect(sanitizeAnalyticsUrl('http://[')).toBeUndefined();
    expect(sanitizeAnalyticsUrl('')).toBeUndefined();
    expect(sanitizeAnalyticsUrl(null)).toBeUndefined();
  });

  it('strips q from $current_url, $session_entry_url, $referrer, and $pathname before send', () => {
    const event = sanitizeCaptureResult({
      event: '$pageview',
      properties: {
        token: 'phc_test_token',
        distinct_id: 'anon-1',
        $current_url: 'https://www.investortrusthub.com/ask?q=secret+question&state=TX',
        $session_entry_url: 'https://www.investortrusthub.com/firms?q=Vanguard&page=3',
        $referrer: 'https://www.google.com/search?q=best+advisor+in+miami',
        $pathname: '/ask?q=secret+question',
        $title: 'Ask: secret question · InvestorTrustHub',
        query: 'secret question',
        email: 'person@example.com',
        hub: 'investor',
      },
    });
    expect(event?.properties?.token).toBe('phc_test_token');
    expect(event?.properties?.distinct_id).toBe('anon-1');
    expect(event?.properties?.$current_url).toBe('https://www.investortrusthub.com/ask');
    expect(event?.properties?.$session_entry_url).toBe('https://www.investortrusthub.com/firms');
    expect(event?.properties?.$referrer).toBe('https://www.google.com/search');
    expect(event?.properties?.$pathname).toBe('/ask');
    expect(event?.properties?.$title).toBe('Ask InvestorTrustHub');
    expect(event?.properties?.query).toBeUndefined();
    expect(event?.properties?.email).toBeUndefined();
    expect(event?.properties?.hub).toBe('investor');
    expect(JSON.stringify(event)).not.toContain('secret');
    expect(JSON.stringify(event)).not.toContain('Vanguard');
    expect(JSON.stringify(event)).not.toContain('advisor');
  });

  it('keeps a valid capture when there is nothing sensitive to remove', () => {
    const result = sanitizeCaptureResult({
      event: 'search_submitted',
      properties: { token: 'phc_test_token', hub: 'investor', surface: 'specialist_search' },
    });
    expect(result).not.toBeNull();
    expect(result?.event).toBe('search_submitted');
    expect(result?.properties?.token).toBe('phc_test_token');
  });

  it('sanitizes a pathname that is only a path', () => {
    expect(sanitizePathname('/firm/sec-crd-1')).toBe('/firm/sec-crd-1');
    expect(sanitizePathname('/firms?q=hello&state=CA')).toBe('/firms');
  });

  it('drops raw search text and email from explicit event properties', () => {
    expect(
      stripForbiddenProperties({
        hub: 'investor',
        query: 'Find CRD 123456',
        email: 'person@example.com',
        q: 'secret',
        result_count: 3,
        success: true,
      }),
    ).toEqual({ hub: 'investor', result_count: 3, success: true });
  });
});

const ENABLED = {
  NEXT_PUBLIC_POSTHOG_KEY: 'phc_test',
  NEXT_PUBLIC_POSTHOG_HOST: 'https://us.i.posthog.com',
  VERCEL_ENV: 'production',
} as const;
const HUMAN = {
  webdriver: false,
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
};

describe('PostHog enablement', () => {
  it('is a no-op without a key, including production', () => {
    resetRuntimeAnalyticsEnvironmentForTests();
    expect(shouldEnablePosthog({ VERCEL_ENV: 'production', NEXT_PUBLIC_POSTHOG_HOST: 'https://us.i.posthog.com' }, HUMAN)).toBe(false);
    expect(shouldEnablePosthog({ NEXT_PUBLIC_VERCEL_ENV: 'preview' }, HUMAN)).toBe(false);
    expect(() => shouldEnablePosthog({}, HUMAN)).not.toThrow();
  });

  it('stays off outside production even when a key and host are present', () => {
    resetRuntimeAnalyticsEnvironmentForTests();
    expect(shouldEnablePosthog({ ...ENABLED, VERCEL_ENV: 'development' }, HUMAN)).toBe(false);
    expect(shouldEnablePosthog({ NEXT_PUBLIC_POSTHOG_KEY: 'phc_test', NEXT_PUBLIC_POSTHOG_HOST: 'https://us.i.posthog.com' }, HUMAN)).toBe(false);
    expect(shouldEnablePosthog({ ...ENABLED, VERCEL_ENV: 'preview' }, HUMAN)).toBe(false);
  });

  it('does not send when the host is missing', () => {
    resetRuntimeAnalyticsEnvironmentForTests();
    expect(shouldEnablePosthog({ NEXT_PUBLIC_POSTHOG_KEY: 'phc_test', VERCEL_ENV: 'production' }, HUMAN)).toBe(false);
    expect(posthogHost({ NEXT_PUBLIC_POSTHOG_KEY: 'phc_test' })).toBe('');
  });

  it('turns on in production with a key and host and no activation latch', () => {
    resetRuntimeAnalyticsEnvironmentForTests();
    expect(shouldEnablePosthog(ENABLED, HUMAN)).toBe(true);
    expect(
      shouldEnablePosthog(
        { ...ENABLED, NEXT_PUBLIC_POSTHOG_ACTIVATION: 'enabled' },
        HUMAN,
      ),
    ).toBe(true);
    for (const activation of [' enabled', 'enabled ', '\tenabled\n', 'ENABLED', 'Enabled', 'true', '1', '']) {
      expect(
        shouldEnablePosthog({ ...ENABLED, NEXT_PUBLIC_POSTHOG_ACTIVATION: activation }, HUMAN),
        activation,
      ).toBe(true);
    }
  });

  it('ignores a legacy project token name', () => {
    resetRuntimeAnalyticsEnvironmentForTests();
    expect(
      shouldEnablePosthog(
        {
          NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: 'phc_legacy',
          NEXT_PUBLIC_POSTHOG_HOST: 'https://us.i.posthog.com',
          VERCEL_ENV: 'production',
        },
        HUMAN,
      ),
    ).toBe(false);
  });

  it('skips init and capture for webdriver and common bot user agents', () => {
    resetRuntimeAnalyticsEnvironmentForTests();
    expect(isAutomatedBrowser({ webdriver: true, userAgent: HUMAN.userAgent })).toBe(true);
    expect(shouldEnablePosthog(ENABLED, { webdriver: true, userAgent: HUMAN.userAgent })).toBe(false);
    for (const userAgent of [
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0.0.0 Safari/537.36',
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
      'Playwright/1.49.0',
      'curl/8.6.0',
    ]) {
      expect(isAutomatedBrowser({ webdriver: false, userAgent }), userAgent).toBe(true);
      expect(shouldEnablePosthog(ENABLED, { webdriver: false, userAgent }), userAgent).toBe(false);
    }
    expect(isAutomatedBrowser(HUMAN)).toBe(false);
    expect(() => isAutomatedBrowser({ webdriver: false, userAgent: '' })).not.toThrow();
  });
});

const ANALYTICS_DIR = path.resolve(__dirname, '../src/lib/analytics');
const WEB_ROOT = path.resolve(__dirname, '..');

describe('PostHog key is statically inlined for the browser (Vercel Agent P1)', () => {
  it('reads every NEXT_PUBLIC analytics value as a literal process.env member expression', () => {
    const source = readFileSync(path.join(ANALYTICS_DIR, 'environment.ts'), 'utf8');
    for (const name of [
      'NEXT_PUBLIC_POSTHOG_KEY',
      'NEXT_PUBLIC_POSTHOG_HOST',
      'NEXT_PUBLIC_POSTHOG_DEBUG',
      'NEXT_PUBLIC_POSTHOG_ACTIVATION',
      'NEXT_PUBLIC_POSTHOG_PRIVACY_SIGNALS',
      'NEXT_PUBLIC_VERCEL_ENV',
    ]) {
      expect(source).toContain(`${name}: process.env.${name}`);
    }
    expect(source).not.toMatch(/=\s*process\.env\s*[),]/);
  });

  it('uses the literal snapshot by default and still accepts an explicit env bag', () => {
    const before = process.env.NEXT_PUBLIC_POSTHOG_KEY;
    process.env.NEXT_PUBLIC_POSTHOG_KEY = ' phc_inline_test ';
    try {
      expect(publicAnalyticsEnv().NEXT_PUBLIC_POSTHOG_KEY).toBe(' phc_inline_test ');
      expect(posthogKey()).toBe('phc_inline_test');
    } finally {
      if (before === undefined) delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
      else process.env.NEXT_PUBLIC_POSTHOG_KEY = before;
    }
    expect(posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: 'phc_explicit' })).toBe('phc_explicit');
    expect(posthogKey({})).toBe('');
  });
});

describe('autocapture and replay privacy', () => {
  const RAW = 'is my advisor Bernie Madoff';

  it('drops element text and query-bearing attributes from autocapture', () => {
    const event = sanitizeCaptureResult({
      event: '$autocapture',
      properties: {
        token: 'phc_test_token',
        $current_url: `https://www.investortrusthub.com/ask?q=${encodeURIComponent(RAW)}&state=FL`,
        $el_text: RAW,
        $elements_chain: `button.chip:text="${RAW}"nth-child="1";a:attr__href="/ask?q=${encodeURIComponent(RAW)}"attr__title="${RAW}"nth-child="2"`,
        $elements: [
          { tag_name: 'button', $el_text: RAW, text: RAW, 'attr__aria-label': RAW, attr__class: 'chip' },
          { tag_name: 'a', attr__href: `/ask?q=${encodeURIComponent(RAW)}&state=FL`, href: `/ask?q=${encodeURIComponent(RAW)}` },
        ],
      },
    });
    expect(event?.properties?.$el_text).toBeUndefined();
    const serialized = JSON.stringify(event);
    expect(serialized).not.toMatch(/Madoff|Bernie|advisor/i);
    expect(String(event?.properties?.$elements_chain)).toMatch(/^button\.chip:nth-child="1"/);
  });

  it('strips chain text with escaped quotes', () => {
    expect(stripElementsChainText('a.x:attr__href="/f"text="a \\"b\\""nth-child="2";p:text="s"')).toBe('a.x:attr__href="/f"nth-child="2";p:');
  });

  it('custom search events carry no raw search text', () => {
    const event = sanitizeCaptureResult({
      event: 'search_results_returned',
      properties: { token: 'phc_test_token', hub: 'investor', surface: 'ask', result_count: 3, q: RAW, query: RAW, search: RAW },
    });
    expect(JSON.stringify(event)).not.toMatch(/Madoff/);
    expect(event?.properties?.result_count).toBe(3);
  });

  it('session recording stays on and replay text selector masks everything', () => {
    expect(isReplayEvent('$snapshot')).toBe(true);
    expect(isReplayEvent('$pageview')).toBe(false);
    expect(POSTHOG_INIT_CONFIG.disable_session_recording).toBe(false);
    expect(POSTHOG_INIT_CONFIG.autocapture).toBe(true);
    expect(POSTHOG_INIT_CONFIG.capture_pageview).toBe(false);
    expect(POSTHOG_INIT_CONFIG.capture_pageleave).toBe(true);
    expect(POSTHOG_INIT_CONFIG.person_profiles).toBe('identified_only');
    expect(POSTHOG_INIT_CONFIG.disable_surveys).toBe(true);
    expect(POSTHOG_INIT_CONFIG.session_recording.maskAllInputs).toBe(true);
    expect(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.password).toBe(true);
    expect(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.email).toBe(true);
    expect(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.text).toBe(true);
    expect(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.tel).toBe(true);
    expect(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.search).toBe(true);
    expect(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.number).toBe(true);
    expect(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.url).toBe(true);
    expect(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.textarea).toBe(true);
    expect(POSTHOG_INIT_CONFIG.session_recording.maskTextSelector).toBe('*');
    expect(REPLAY_MASK_TEXT_SELECTOR).toBe('*');
    expect(POSTHOG_INIT_CONFIG.capture_heatmaps).toBe(false);
    expect(POSTHOG_INIT_CONFIG.enable_heatmaps).toBe(false);
    expect(POSTHOG_INIT_CONFIG.save_campaign_params).toBe(false);
    expect(POSTHOG_INIT_CONFIG.custom_campaign_params).toEqual([]);
    const source = readFileSync(path.join(ANALYTICS_DIR, 'posthog-browser.ts'), 'utf8');
    expect(source).toMatch(/disable_session_recording:\s*false/);
    expect(source).toMatch(/maskTextSelector:\s*'\*'/);
    expect(source).toMatch(/maskAllInputs:\s*true/);
    expect(source).toMatch(/capture_heatmaps:\s*false/);
    expect(source).toMatch(/enable_heatmaps:\s*false/);
    expect(source).toMatch(/save_campaign_params:\s*false/);
    expect(source).toMatch(/custom_campaign_params:\s*\[\s*\]/);
    expect(source).not.toMatch(/capture_heatmaps\s*:\s*true/);
    expect(source).not.toMatch(/enable_heatmaps\s*:\s*true/);
    expect(source).toMatch(/installAnalyticsTransportGuard/);
    expect(source).toMatch(/sanitizeCaptureResult/);
    expect(source).toMatch(/isPosthogExcludedPath/);
    expect(source).toMatch(/input\[type="password"\]/);
    expect(source).not.toMatch(/isReplayEvent\(event\.event\)\) return null/);
  });

  it('sends no $exception events', () => {
    const dropped = suppressExceptionCapture({
      event: '$exception',
      properties: {
        $exception_list: [{ type: 'Error', value: 'who should I hire' }],
        $exception_message: 'who should I hire',
      },
    });
    expect(dropped).toBeNull();

    const pageview = suppressExceptionCapture({
      event: '$pageview',
      properties: { $pathname: '/privacy', $exception_list: [{ type: 'Error' }] },
    });
    expect(pageview?.event).toBe('$pageview');
    expect(pageview?.properties && '$exception_list' in pageview.properties).toBe(false);

    const source = readFileSync(path.join(ANALYTICS_DIR, 'posthog-browser.ts'), 'utf8');
    expect(source).toMatch(/capture_exceptions:\s*false/);
    expect(source).toMatch(/respect_dnt:\s*posthogHonorsPrivacySignals/);
  });

  it('opts out for Do Not Track or Global Privacy Control', () => {
    const previous = globalThis.navigator;
    try {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { doNotTrack: '1', cookieEnabled: true },
      });
      expect(analyticsBrowserOptOut()).toBe(true);
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { doNotTrack: '0', cookieEnabled: true, globalPrivacyControl: true },
      });
      expect(analyticsBrowserOptOut()).toBe(true);
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { doNotTrack: '0', cookieEnabled: true },
      });
      expect(analyticsBrowserOptOut()).toBe(false);
      expect(posthogHonorsPrivacySignals()).toBe(true);
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previous });
    }
  });

  it('drops email, search, and auth fields from identify, pageview, and custom events', () => {
    const secret = 'who should I hire';
    const email = 'person@example.com';
    const identify = sanitizeCaptureResult({
      event: '$identify',
      properties: {
        distinct_id: email,
        email,
        $email: email,
        password: 'hunter2-secret',
        access_token: 'auth-secret-value',
        otp: '998877',
        q: secret,
        search: secret,
        $ip: '203.0.113.10',
        $current_url: `https://www.investortrusthub.com/ask?q=${encodeURIComponent(secret)}&access_token=abc&email=${encodeURIComponent(email)}&state=FL`,
        $set: { email, name: 'Pat Example', search: secret },
      },
      $set: { email, password: 'hunter2-secret', search: secret },
    });
    const identifyJson = JSON.stringify(identify);
    expect(identifyJson.includes(email)).toBe(false);
    expect(identifyJson.includes(secret)).toBe(false);
    expect(identifyJson.includes('hunter2-secret')).toBe(false);
    expect(identifyJson.includes('auth-secret-value')).toBe(false);
    expect(identifyJson.includes('998877')).toBe(false);
    expect(identifyJson.includes('203.0.113.10')).toBe(false);
    expect(identify?.properties?.$geoip_disable).toBe(true);
    expect(identify?.properties?.$ip).toBeUndefined();
    expect(String(identify?.properties?.$current_url)).toBe('https://www.investortrusthub.com/ask');
    expect(String(identify?.properties?.$current_url).includes('q=')).toBe(false);
    expect(String(identify?.properties?.$current_url).includes('state=')).toBe(false);

    const pageview = sanitizeCaptureResult(
      suppressExceptionCapture({
        event: '$pageview',
        properties: {
          $current_url: `https://www.investortrusthub.com/search?q=${encodeURIComponent(secret)}&email=${encodeURIComponent(email)}&state=FL`,
          $exception_message: secret,
          $exception_list: [{ type: 'Error', value: secret }],
        },
      }),
    );
    const pageJson = JSON.stringify(pageview);
    expect(pageview?.event).toBe('$pageview');
    expect(pageJson.includes(secret)).toBe(false);
    expect(pageJson.includes(email)).toBe(false);
    expect(pageview?.properties?.$geoip_disable).toBe(true);

    const custom = sanitizeCaptureResult({
      event: 'search_submitted',
      properties: {
        surface: 'ask_form',
        success: true,
        stateCode: 'FL',
        query: secret,
        email,
        password: 'hunter2-secret',
      },
    });
    expect(custom?.properties?.surface).toBe('ask_form');
    expect(custom?.properties?.success).toBe(true);
    expect(custom?.properties?.stateCode).toBe('FL');
    const customJson = JSON.stringify(custom);
    expect(customJson.includes(secret)).toBe(false);
    expect(customJson.includes(email)).toBe(false);
    expect(customJson.includes('hunter2-secret')).toBe(false);
  });
});

describe('sdk privacy 002', () => {
  it('strips auth properties, adversarial urls, and private attributes', () => {
    const urls = [
      'https://qa.invalid/?state=qa%40example.invalid',
      'https://qa.invalid/?state=qa%2540example.invalid',
      'https://qa.invalid/?custom=%E0%A4%A',
      'https://qa.invalid/?custom=qa%40example.invalid',
      'https://qa.invalid/?auth_code=123456',
      'https://qa.invalid/?redirect_uri=https%3A%2F%2Ftarget.invalid%2F%3Fcode%3D123456',
      'https://qa.invalid/search/qa%40example.invalid',
    ];
    for (const input of urls) {
      const output = sanitizeAnalyticsUrl(input) || '';
      expect(decodeURIComponent(output)).not.toContain('qa@example');
      expect(decodeURIComponent(output)).not.toContain('123456');
    }
    const event = sanitizeCaptureResult({
      event: '$autocapture',
      properties: {
        code: '123456',
        auth_code: '654321',
        stateCode: 'FL',
        $elements_chain: 'button:attr__data-note="PRIVATE_NOTE"attr__id="safe"attr_id="safe"',
        $elements: [{ tag_name: 'button', 'attr__data-note': 'PRIVATE_NOTE', attr__id: 'safe', attr_id: 'safe' }],
      },
    });
    const json = JSON.stringify(event);
    expect(json).not.toContain('123456');
    expect(json).not.toContain('654321');
    expect(json).not.toContain('PRIVATE_');
    expect(event?.properties?.stateCode).toBe('FL');
    expect(event?.properties?.$geoip_disable).toBe(true);
  });
});

describe('sdk privacy 003', () => {
  it('strips encoded urls, fragments, and nested flag fields', () => {
    const urls = [
      'https://qa.invalid/search?%2571=eldercare-sensitive-query',
      'https://qa.invalid/search?redirect_uri=https%3A%2F%2Ftarget.invalid%2F%3FauthCode%3DAuthZ9x7',
      'https://qa.invalid/search?%2570assword=PwdZ9x7',
      'https://qa.invalid/search?searchTerm=eldercare-sensitive-query',
      'https://qa.invalid/search#access_token=AuthZ9x7',
    ];
    for (const input of urls) {
      const output = sanitizeAnalyticsUrl(input) || '';
      expect(output).not.toMatch(/eldercare-sensitive-query|AuthZ9x7|PwdZ9x7/);
    }
    expect(sanitizeAnalyticsUrl('https://qa.invalid/auth/callback?code=ab&state=FL') || '').toBe(
      'https://qa.invalid/auth/callback',
    );
    const body = sanitizeAnalyticsRequestBody(
      JSON.stringify({
        token: 'phc_test',
        distinct_id: 'visitor',
        person_properties: {
          query: 'eldercare-sensitive-query',
          question: 'family-sensitive-question',
          search: 'treatment-sensitive-search',
          token: 'AuthZ9x7',
          password: 'PwdZ9x7',
          email: 'alex@example.invalid',
          $lib: 'web',
        },
      }),
    );
    expect(body).toBeTruthy();
    expect(body).toContain('phc_test');
    expect(body).toContain('"$lib":"web"');
    expect(body).not.toMatch(
      /eldercare-sensitive-query|family-sensitive-question|treatment-sensitive-search|AuthZ9x7|PwdZ9x7|alex@/,
    );
  });
});

describe('live PostHog privacy', () => {
  it('heatmaps stay off and a queried current url is stripped before send', () => {
    const source = readFileSync(path.join(ANALYTICS_DIR, 'posthog-browser.ts'), 'utf8');
    expect(source).toMatch(/capture_heatmaps:\s*false/);
    expect(source).toMatch(/enable_heatmaps:\s*false/);
    const marker = 'zebraquokkaplum';
    const heatmap = sanitizeCaptureResult({
      event: '$heatmap',
      properties: {
        distinct_id: '11111111-1111-4111-8111-111111111111',
        $current_url: `https://www.investortrusthub.com/?code=${marker}&email=${marker}@example.test#states`,
      },
    });
    const body = JSON.stringify(heatmap);
    expect(body.includes(marker)).toBe(false);
    expect(body.includes('code=')).toBe(false);
    expect(body.includes('email=')).toBe(false);
  });

  it('heatmap data keys drop query strings, hashes, emails, and codes before send', () => {
    const marker = 'zebraquokkaplum';
    const event = sanitizeCaptureResult({
      event: '$$heatmap',
      properties: {
        distinct_id: '11111111-1111-4111-8111-111111111111',
        $current_url: `https://www.investortrusthub.com/ask?q=${marker}&code=${marker}&email=${marker}@example.test#results`,
        $heatmap_data: {
          [`https://www.investortrusthub.com/ask?q=${marker}&state=FL#results`]: [{ x: 12, y: 40, type: 'click' }],
          [`https://www.investortrusthub.com/?code=${marker}&email=${marker}@example.test#states`]: [{ x: 8, y: 16, type: 'click' }],
          [`/ask?q=${marker}#top`]: [{ x: 1, y: 2, type: 'mousemove' }],
        },
      },
    });
    expect(event).toBeTruthy();
    const data = event?.properties?.$heatmap_data as Record<string, unknown>;
    expect(Object.keys(data).sort()).toEqual(
      ['/ask', 'https://www.investortrusthub.com/', 'https://www.investortrusthub.com/ask'].sort(),
    );
    const body = JSON.stringify(event);
    expect(body.includes(marker)).toBe(false);
    expect(body.includes('q=')).toBe(false);
    expect(body.includes('code=')).toBe(false);
    expect(body.includes('email=')).toBe(false);
    expect(body.includes('#results')).toBe(false);
    expect(stripHeatmapUrlKey(`https://www.investortrusthub.com/ask?q=${marker}#x`)).toBe(
      'https://www.investortrusthub.com/ask',
    );

    const dropped = sanitizeCaptureResult({
      event: '$$heatmap',
      properties: {
        distinct_id: '11111111-1111-4111-8111-111111111111',
        $heatmap_data: 'not-an-object',
      },
    });
    expect(dropped).toBeNull();

    const properties: Record<string, unknown> = {
      $heatmap_data: {
        [`https://www.investortrusthub.com/ask?q=${marker}`]: [{ x: 1, y: 1 }],
      },
    };
    sanitizeHeatmapData(properties);
    expect(Object.keys(properties.$heatmap_data as Record<string, unknown>)).toEqual([
      'https://www.investortrusthub.com/ask',
    ]);
  });

  it('replay events are kept and masked', () => {
    const firmName = 'Vanguard Personal Advisor';
    const note = 'PRIVATE_PORTFOLIO_NOTE';
    const event = sanitizeCaptureResult({
      event: '$snapshot',
      properties: {
        distinct_id: '11111111-1111-4111-8111-111111111111',
        $pathname: '/my-investor-trust-hub',
        $current_url: 'https://www.investortrusthub.com/my-investor-trust-hub',
        $snapshot_data: {
          type: 2,
          data: {
            node: {
              type: 2,
              id: 1,
              tagName: 'div',
              attributes: { 'aria-label': `Saved ${firmName}`, title: note },
              childNodes: [
                { type: 3, id: 2, textContent: firmName },
                { type: 3, id: 3, textContent: note },
              ],
            },
          },
        },
      },
    });
    const body = JSON.stringify(event);
    expect(event?.event).toBe('$snapshot');
    expect(body.includes(firmName)).toBe(false);
    expect(body.includes(note)).toBe(false);
    expect(body.includes('aria-label')).toBe(true);
  });

  it('uncompressed snapshots strip saved firm hrefs', () => {
    const marker = 'zebraquokkaplum';
    const event = sanitizeCaptureResult({
      event: '$snapshot',
      properties: {
        distinct_id: '11111111-1111-4111-8111-111111111111',
        $snapshot_data: {
          type: 2,
          data: {
            node: {
              type: 2,
              tagName: 'ul',
              attributes: { 'data-saved-firm': '' },
              childNodes: [
                {
                  type: 2,
                  tagName: 'a',
                  attributes: {
                    href: `https://www.investortrusthub.com/firm/quokkafirm?q=${marker}`,
                    'data-searched-name': marker,
                  },
                  childNodes: [{ type: 3, textContent: marker }],
                },
              ],
            },
          },
        },
      },
    });
    const body = JSON.stringify(event);
    expect(body.includes(marker)).toBe(false);
    expect(body.includes('quokkafirm')).toBe(false);
    expect(body).toMatch(/\/firm\/\[masked\]/);
  });

  it('transport guard keeps posthog-js distinct_id and token inside event properties', () => {
    const distinctId = '11111111-1111-4111-8111-111111111111';
    const token = 'phc_test_project';
    const body = sanitizeAnalyticsRequestBody(
      JSON.stringify({
        api_key: token,
        batch: [
          {
            event: '$pageview',
            properties: {
              distinct_id: distinctId,
              token,
              api_key: token,
              $device_id: '22222222-2222-4222-8222-222222222222',
              $session_id: '33333333-3333-4333-8333-333333333333',
              $window_id: '44444444-4444-4444-8444-444444444444',
              $insert_id: '55555555-5555-4555-8555-555555555555',
              $lib: 'web',
              $lib_version: '1.447.7',
              $time: 1767193445000,
              $sent_at: '2026-12-31T15:04:05.000Z',
              $current_url: 'https://www.investortrusthub.com/ask?q=who+should+I+hire&code=abc123&state=FL',
              $pathname: '/ask',
              email: 'person@example.com',
              q: 'raw investor search',
              note: 'PRIVATE_PLAN_NOTE',
              $set: { token: 'AuthZ9x7', email: 'nested@example.com', distinct_id: distinctId },
            },
          },
        ],
      }),
    );
    expect(body).toBeTruthy();
    const parsed = JSON.parse(body!) as { batch: Array<{ properties: Record<string, unknown> }> };
    const properties = parsed.batch[0]?.properties;
    expect(properties?.distinct_id).toBe(distinctId);
    expect(properties?.token).toBe(token);
    expect(properties?.api_key).toBe(token);
    expect(properties?.$lib).toBe('web');
    expect(properties?.$session_id).toBe('33333333-3333-4333-8333-333333333333');
    expect(properties?.email).toBeUndefined();
    expect(properties?.q).toBeUndefined();
    expect(properties?.note).toBeUndefined();
    expect(JSON.stringify(properties?.$set).includes('AuthZ9x7')).toBe(false);
    expect(JSON.stringify(properties?.$set).includes(distinctId)).toBe(false);
    expect(/person@example\.com|nested@example\.com|PRIVATE_|who\+should|abc123|AuthZ9x7|raw investor/.test(body!)).toBe(
      false,
    );
  });

  it('replay transport leaves snapshot batches unchanged', () => {
    const packed = 'snapshot-bytes?keep%ZZ%this-and-$85,000';
    const raw = JSON.stringify({
      api_key: 'phc_test_project',
      batch: [
        {
          event: '$snapshot',
          properties: {
            distinct_id: '11111111-1111-4111-8111-111111111111',
            $snapshot_data: [{ cv: '2024-10', data: packed }],
          },
        },
      ],
    });
    expect(sanitizeAnalyticsRequestBody(raw)).toBe(raw);
  });

  it('hub super property is investor and identify uses an opaque id only', () => {
    expect(TRUSTHUB_HUB).toBe('investor');
    const accountId = '11111111-1111-4111-8111-111111111111';
    const calls: string[] = [];
    let identified = false;
    const client = {
      identify(id: string, props?: Record<string, string>) {
        identified = true;
        calls.push(`identify:${id}:${JSON.stringify(props)}`);
      },
      reset() {
        identified = false;
        calls.push('reset');
      },
      _isIdentified() {
        return identified;
      },
    };
    expect(syncPosthogIdentity(client, accountId)).toBe('identified');
    expect(calls).toEqual([`identify:${accountId}:${JSON.stringify({ hub: 'investor' })}`]);
    expect(syncPosthogIdentity(client, null)).toBe('reset');
    expect(syncPosthogIdentity(client, null)).toBe('skipped');
    expect(syncPosthogIdentity(client, 'person@example.com')).toBe('skipped');
    expect(analyticsDistinctId('person@example.com')).toBeNull();
    expect(analyticsDistinctId(accountId)).toBe(accountId);
  });

  it('admin and auth callback paths are excluded', () => {
    expect(isPosthogAdminPath('/admin')).toBe(true);
    expect(isPosthogAdminPath('/admin/login')).toBe(true);
    expect(isPosthogAdminPath('/administrator')).toBe(false);
    expect(isPosthogAuthPath('/auth/callback')).toBe(true);
    expect(isPosthogAuthPath('/auth/confirm')).toBe(true);
    expect(isPosthogAuthPath('/auth/network-handoff')).toBe(true);
    expect(isPosthogAuthPath('/api/auth/magic-link')).toBe(true);
    expect(isPosthogAuthPath('/api/specialist-identity/consume')).toBe(true);
    expect(isPosthogAuthPath('/api/specialist-identity/begin')).toBe(true);
    expect(isPosthogAuthPath('/api/specialist-identity/arrive')).toBe(true);
    expect(isPosthogAuthPath('/my-investor-trust-hub/handoff-error')).toBe(true);
    expect(isPosthogAuthPath('/my-investor-trust-hub')).toBe(false);
    expect(
      sanitizeAnalyticsUrl(
        'https://www.investortrusthub.com/api/specialist-identity/begin?return=ask&nonce=secret-nonce',
      ),
    ).toBe('https://www.investortrusthub.com/api/specialist-identity/begin');
    expect(isSensitiveQueryKey('nonce')).toBe(true);
    const source = readFileSync(path.join(WEB_ROOT, 'src/app/api/analytics/identity/route.ts'), 'utf8');
    expect(source).toMatch(/Cache-Control': 'no-store'/);
    expect(source).toMatch(/analyticsDistinctId/);
    expect(source).toMatch(/createClient\(/);
    expect(source).toMatch(/getUser\(/);
    expect(source).toMatch(/distinctId: null/);
    const privacy = readFileSync(path.join(WEB_ROOT, 'src/app/privacy/page.tsx'), 'utf8');
    expect(privacy).toMatch(/session recording/i);
    expect(privacy).toMatch(/opaque account identifier/);
    expect(privacy).toMatch(/Do Not Track and Global Privacy\s+Control turn analytics off/);
    expect(privacy.includes('A project key alone does not start tracking')).toBe(false);
    expect(privacy).toMatch(/January 1, 2027/);
  });

  it('q-only navigations get a new pageview dedupe key', () => {
    const a = 'https://www.investortrusthub.com/ask?q=first+question&state=FL';
    const b = 'https://www.investortrusthub.com/ask?q=second+question&state=FL';
    expect(sanitizeAnalyticsUrl(a)).toBe(sanitizeAnalyticsUrl(b));
    expect(pageviewDedupeKey('/ask', a)).not.toBe(pageviewDedupeKey('/ask', b));
    expect(pageviewDedupeKey('/ask', a)).toBe(pageviewDedupeKey('/ask', `${a}#results`));
  });

  it('personal investor displays are masked and save labels stay generic', () => {
    const read = (rel: string) => readFileSync(path.join(WEB_ROOT, rel), 'utf8');
    const hub = read('src/app/my-investor-trust-hub/page.tsx');
    const hq = read('src/components/my-investor/guest-investor-hq.tsx');
    const saved = read('src/components/my-investor/saved-firms.tsx');
    const save = read('src/components/my-investor/save-firm-button.tsx');
    const account = read('src/components/my-investor/account-controls.tsx');
    const compare = read('src/app/compare/page.tsx');
    expect(hub).toMatch(/data-ph-mask/);
    expect(hq).toMatch(/Saved firms[\s\S]{0,2500}data-ph-mask/);
    expect(saved).toMatch(/data-ph-mask/);
    expect(saved).toMatch(/data-saved-firm/);
    expect(saved).toMatch(/aria-label="Saved firm"/);
    expect(saved).not.toMatch(/aria-label=\{`♥ Saved \$\{row\.name\}`\}/);
    expect(save).toMatch(/data-ph-mask/);
    expect(save).toMatch(/aria-label=\{saved \? 'Saved firm' : 'Save firm'\}/);
    expect(account).toMatch(/data-ph-mask/);
    expect(compare).toMatch(/data-ph-mask/);
    expect(hub).toMatch(/Saved professionals/);
    expect(hub).toMatch(/Saved portfolio snapshots/);
    expect(hub).toMatch(/scenarios/);
  });

  it('recorder strips url queries before compression', () => {
    const mask = POSTHOG_INIT_CONFIG.session_recording.maskAttributeFn;
    const marker = 'zebraquokkaplum';
    expect(mask('href', `https://www.investortrusthub.com/ask?q=${marker}#results`)).toBe(
      'https://www.investortrusthub.com/ask',
    );
    expect(maskReplayDomAttribute('href', '/firm/quokkafirm', {
      closest(selector: string) {
        return selector === '[data-saved-firm]' ? {} : null;
      },
    })).toBe('/firm/[masked]');
  });

  it('keeps only utm_source, utm_medium, and utm_campaign across page, person, chain, and transport', () => {
    const dirty =
      '/advisers?state=FL&firmtype=ria&raum=5m&page=2&utm_source=n&utm_medium=e&utm_campaign=c&utm_term=x&gclid=abc#x';
    const absolute = `https://www.investortrusthub.com${dirty}`;
    expect(sanitizeAnalyticsUrl(absolute)).toBe(
      'https://www.investortrusthub.com/advisers?utm_source=n&utm_medium=e&utm_campaign=c',
    );
    expect(sanitizePathname(dirty)).toBe('/advisers');
    expect(sanitizeAnalyticsUrl('https://www.investortrusthub.com/advisers?utm_source=has space')).toBe(
      'https://www.investortrusthub.com/advisers',
    );
    expect(sanitizeAnalyticsUrl('https://www.investortrusthub.com/advisers?utm_medium=a@b')).toBe(
      'https://www.investortrusthub.com/advisers',
    );
    expect(sanitizeAnalyticsUrl(`https://www.investortrusthub.com/advisers?utm_campaign=${'x'.repeat(81)}`)).toBe(
      'https://www.investortrusthub.com/advisers',
    );
    expect(sanitizeAnalyticsUrl('https://www.investortrusthub.com/advisers?utm_source=%E0%A4%A')).toBe(
      'https://www.investortrusthub.com/advisers',
    );
    expect(POSTHOG_INIT_CONFIG.save_campaign_params).toBe(false);

    const event = sanitizeCaptureResult({
      event: '$pageview',
      properties: {
        token: 'phc_test_token',
        distinct_id: 'anon-1',
        $current_url: absolute,
        $referrer: absolute,
        $initial_current_url: absolute,
        $session_entry_url: absolute,
        $entry_current_url: absolute,
        $initial_referrer: absolute,
        $session_entry_referrer: absolute,
        $prev_pageview_url: absolute,
        $pathname: dirty,
        $prev_pageview_pathname: dirty,
        $initial_pathname: dirty,
        $session_entry_pathname: dirty,
        $elements_chain: `a:attr__href="${dirty}"nth-child="1"`,
        $set: {
          $current_url: absolute,
          $pathname: dirty,
          $initial_current_url: absolute,
        },
        $set_once: {
          $session_entry_url: absolute,
          $session_entry_pathname: dirty,
        },
      },
      $set: { $current_url: absolute, $pathname: dirty },
      $set_once: { $initial_referrer: absolute, $initial_pathname: dirty },
    });
    const cleanUrl = 'https://www.investortrusthub.com/advisers?utm_source=n&utm_medium=e&utm_campaign=c';
    expect(event?.properties?.$current_url).toBe(cleanUrl);
    expect(event?.properties?.$referrer).toBe(cleanUrl);
    expect(event?.properties?.$initial_current_url).toBe(cleanUrl);
    expect(event?.properties?.$session_entry_url).toBe(cleanUrl);
    expect(event?.properties?.$entry_current_url).toBe(cleanUrl);
    expect(event?.properties?.$initial_referrer).toBe(cleanUrl);
    expect(event?.properties?.$session_entry_referrer).toBe(cleanUrl);
    expect(event?.properties?.$prev_pageview_url).toBe(cleanUrl);
    expect(event?.properties?.$pathname).toBe('/advisers');
    expect(event?.properties?.$prev_pageview_pathname).toBe('/advisers');
    expect(event?.properties?.$initial_pathname).toBe('/advisers');
    expect(event?.properties?.$session_entry_pathname).toBe('/advisers');
    expect(String(event?.properties?.$elements_chain)).toBe('a:attr__href="/advisers"nth-child="1"');
    expect(stripElementsChainUrls(`a:attr__href="${dirty}"`)).toBe('a:attr__href="/advisers"');
    const set = event?.properties?.$set as Record<string, unknown>;
    const once = event?.properties?.$set_once as Record<string, unknown>;
    expect(set.$current_url).toBe(cleanUrl);
    expect(set.$pathname).toBe('/advisers');
    expect(once.$session_entry_url).toBe(cleanUrl);
    expect(once.$session_entry_pathname).toBe('/advisers');
    expect(event?.$set?.$current_url).toBe(cleanUrl);
    expect(event?.$set?.$pathname).toBe('/advisers');
    expect(event?.$set_once?.$initial_referrer).toBe(cleanUrl);
    expect(event?.$set_once?.$initial_pathname).toBe('/advisers');
    const extracted = sanitizeCaptureResult({
      event: '$identify',
      properties: {
        token: 'phc_test_token',
        utm_source: 'n',
        utm_medium: 'e',
        utm_campaign: 'c',
        utm_term: 'MARK_term',
        utm_content: 'MARK_content',
        gclid: 'MARK_gclid',
        fbclid: 'MARK_fbclid',
        msclkid: 'MARK_msclkid',
        gad_source: 'MARK_gad',
        ph_keyword: 'MARK_search',
        $search_engine: 'google',
        $session_entry_utm_term: 'MARK_term',
        $session_entry_gclid: 'MARK_gclid',
        $session_entry_ph_keyword: 'MARK_search',
        $set: { utm_source: 'n', utm_term: 'MARK_term', gclid: 'MARK_gclid' },
        $set_once: {
          utm_campaign: 'c',
          $initial_utm_term: 'MARK_term',
          $initial_fbclid: 'MARK_fbclid',
          $initial_ph_keyword: 'MARK_search',
          initial_msclkid: 'MARK_msclkid',
        },
      },
      $set: { utm_medium: 'e', mc_cid: 'MARK_mc' },
      $set_once: { $initial_utm_source: 'n', twclid: 'MARK_tw' },
    });
    expect(extracted?.properties?.utm_source).toBe('n');
    expect(extracted?.properties?.utm_medium).toBe('e');
    expect(extracted?.properties?.utm_campaign).toBe('c');
    expect(extracted?.properties?.utm_term).toBeUndefined();
    expect(extracted?.properties?.gclid).toBeUndefined();
    expect(extracted?.properties?.ph_keyword).toBeUndefined();
    expect(extracted?.properties?.$session_entry_utm_term).toBeUndefined();
    expect((extracted?.properties?.$set as Record<string, unknown>).utm_source).toBe('n');
    expect((extracted?.properties?.$set as Record<string, unknown>).utm_term).toBeUndefined();
    expect((extracted?.properties?.$set_once as Record<string, unknown>).$initial_utm_term).toBeUndefined();
    expect(extracted?.$set?.utm_medium).toBe('e');
    expect(extracted?.$set?.mc_cid).toBeUndefined();
    expect(extracted?.$set_once?.$initial_utm_source).toBeUndefined();
    expect(isDisallowedCampaignPropertyKey('$initial_utm_source')).toBe(true);
    expect(isDisallowedCampaignPropertyKey('utm_source')).toBe(false);
    const extractedJson = JSON.stringify(extracted);
    expect(extractedJson).not.toMatch(/MARK_|utm_term|utm_content|gclid|fbclid|msclkid|ph_keyword|\$search_engine/);
    const eventJson = JSON.stringify(event);
    expect(eventJson).not.toMatch(/state=FL|firmtype=ria|raum=5m|page=2|utm_term=x|gclid=abc|#x/);

    const body = sanitizeAnalyticsRequestBody(
      JSON.stringify({
        api_key: 'phc_test_project',
        batch: [
          {
            event: '$pageview',
            properties: {
              distinct_id: '11111111-1111-4111-8111-111111111111',
              token: 'phc_test_project',
              $current_url: absolute,
              $pathname: dirty,
              $elements_chain: `a:attr__href="${dirty}"nth-child="1"`,
              $set: { $current_url: absolute, $pathname: dirty },
              $set_once: { $session_entry_url: absolute },
            },
          },
        ],
      }),
    );
    expect(body).toBeTruthy();
    expect(body).toContain('utm_source=n');
    expect(body).toContain('utm_medium=e');
    expect(body).toContain('utm_campaign=c');
    expect(body).not.toMatch(/state=FL|firmtype=ria|raum=5m|page=2|utm_term=x|gclid=abc/);
    expect(body).toContain('attr__href=\\"/advisers\\"');
    const parsed = JSON.parse(body!) as {
      batch: Array<{ properties: Record<string, unknown> }>;
    };
    expect(parsed.batch[0]?.properties.$pathname).toBe('/advisers');
    expect(parsed.batch[0]?.properties.$elements_chain).toBe('a:attr__href="/advisers"nth-child="1"');
  });
});

describe('identity route', () => {
  it('returns null when signed out or the session cannot be read', async () => {
    vi.resetModules();
    vi.doMock('@/lib/supabase/server', () => ({
      createClient: async () => ({
        auth: {
          getUser: async () => ({ data: { user: null } }),
        },
      }),
    }));
    const { GET } = await import('@/app/api/analytics/identity/route');
    const response = await GET();
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({ distinctId: null });
  });
});
