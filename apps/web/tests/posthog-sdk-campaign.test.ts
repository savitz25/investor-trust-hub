import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { JSDOM, VirtualConsole } from 'jsdom';

const PAGE =
  'https://www.investortrusthub.com/advisers?utm_source=n&utm_medium=e&utm_campaign=c&utm_term=MARK_term&utm_content=MARK_content&gclid=MARK_gclid&fbclid=MARK_fbclid&msclkid=MARK_msclkid';
const REFERRER = 'https://www.google.com/search?q=MARK_search';
const DISALLOWED =
  /MARK_|utm_term|utm_content|gclid|fbclid|msclkid|gad_source|ph_keyword|\$search_engine|\$initial_utm_|\$session_entry_utm_|\$session_entry_gclid|\$session_entry_fbclid/;

type Captured = { url: string; body: string };

function decodeBody(raw: Uint8Array | string): string {
  let bytes = typeof raw === 'string' ? new TextEncoder().encode(raw) : raw;
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    bytes = gunzipSync(bytes);
  }
  const text = new TextDecoder().decode(bytes);
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return text;
  }
}

describe('real posthog-js campaign stripping', () => {
  it('drops SDK campaign, click-id, and referrer keyword properties from captured payloads', async () => {
    const dom = new JSDOM('<!doctype html><html><body><a id="probe-link" href="/advisers">next</a></body></html>', {
      url: PAGE,
      referrer: REFERRER,
      pretendToBeVisual: true,
      virtualConsole: new VirtualConsole(),
    });
    const win = dom.window;
    const captured: Captured[] = [];

    const record = async (url: string, body: unknown) => {
      let bytes = new Uint8Array();
      if (typeof body === 'string') bytes = new TextEncoder().encode(body);
      else if (body instanceof Uint8Array) bytes = body;
      else if (body instanceof ArrayBuffer) bytes = new Uint8Array(body);
      else if (body && typeof body === 'object' && 'arrayBuffer' in body && typeof body.arrayBuffer === 'function') {
        bytes = new Uint8Array(await body.arrayBuffer());
      }
      captured.push({ url, body: decodeBody(bytes) });
    };

    win.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      await record(url, init?.body ?? null);
      return new Response(JSON.stringify({ status: 1, featureFlags: {}, flags: {}, sessionRecording: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof win.fetch;
    win.navigator.sendBeacon = ((url: string | URL, data?: BodyInit | null) => {
      void record(String(url), data ?? null);
      return true;
    }) as typeof win.navigator.sendBeacon;

    Object.defineProperty(win.navigator, 'webdriver', { configurable: true, value: false });
    Object.defineProperty(win.navigator, 'userAgent', {
      configurable: true,
      value:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });

    const previous = {
      window: globalThis.window,
      document: globalThis.document,
      navigator: globalThis.navigator,
      location: globalThis.location,
      fetch: globalThis.fetch,
      XMLHttpRequest: globalThis.XMLHttpRequest,
    };
    for (const [key, value] of Object.entries({
      window: win,
      document: win.document,
      navigator: win.navigator,
      location: win.location,
      fetch: win.fetch,
      XMLHttpRequest: win.XMLHttpRequest,
      self: win,
    })) {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }

    vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_local_review_dummy');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://collector.example.test');
    vi.stubEnv('NEXT_PUBLIC_VERCEL_ENV', 'production');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.resetModules();

    try {
      const { installAnalyticsTransportGuard } = await import('@/lib/analytics/privacy');
      installAnalyticsTransportGuard();
      Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: win.fetch });
      Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, writable: true, value: win.XMLHttpRequest });
      const { getPosthogBrowser, POSTHOG_INIT_CONFIG } = await import('@/lib/analytics/posthog-browser');
      expect(POSTHOG_INIT_CONFIG.save_campaign_params).toBe(false);
      expect(POSTHOG_INIT_CONFIG.custom_campaign_params).toEqual([]);
      expect(POSTHOG_INIT_CONFIG.capture_heatmaps).toBe(false);
      expect(POSTHOG_INIT_CONFIG.enable_heatmaps).toBe(false);

      const client = await getPosthogBrowser();
      expect(client).toBeTruthy();
      expect(client?.config.save_campaign_params).toBe(false);
      expect(client?.config.custom_campaign_params).toEqual([]);

      const link = win.document.getElementById('probe-link');
      link?.setAttribute('href', PAGE);
      client?.capture('$pageview');
      link?.addEventListener('click', (event) => event.preventDefault());
      link?.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, view: win }));
      client?.capture('$autocapture', {
        $event_type: 'click',
        $elements_chain: `a:attr__href="${PAGE}"nth-child="1"`,
      });
      client?.capture('custom_campaign_probe', { surface: 'probe' });
      client?.identify('11111111-1111-4111-8111-111111111111', { hub: 'investor' });
      client?.capture('$pageleave', {}, { send_instantly: true, transport: 'sendBeacon' });
      await new Promise((resolve) => setTimeout(resolve, 3500));

      const serialized = JSON.stringify(captured);
      expect(captured.length).toBeGreaterThan(0);
      expect(serialized).not.toMatch(DISALLOWED);
      expect(serialized).toContain('utm_source');
      expect(serialized).toContain('utm_medium');
      expect(serialized).toContain('utm_campaign');

      const eventBodies = captured
        .map((item) => item.body)
        .filter(
          (body) =>
            body.includes('$pageview') ||
            body.includes('$autocapture') ||
            body.includes('custom_campaign_probe') ||
            body.includes('$identify') ||
            body.includes('$pageleave'),
        );
      expect(serialized).toContain('$pageview');
      expect(serialized).toContain('$autocapture');
      expect(serialized).toContain('custom_campaign_probe');
      expect(serialized).toContain('$identify');
      for (const body of eventBodies) {
        expect(body).not.toMatch(DISALLOWED);
      }

      console.log(
        JSON.stringify({
          requests: captured.length,
          events: eventBodies.length,
          leaks: DISALLOWED.test(serialized),
          kept: {
            utm_source: serialized.includes('utm_source'),
            utm_medium: serialized.includes('utm_medium'),
            utm_campaign: serialized.includes('utm_campaign'),
          },
          sample: eventBodies[0]?.slice(0, 500) ?? null,
        }),
      );
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
      }
      vi.unstubAllEnvs();
      vi.resetModules();
      dom.window.close();
    }
  });
});
