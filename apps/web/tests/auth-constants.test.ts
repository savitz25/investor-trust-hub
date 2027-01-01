import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { investorAuthErrorUrl, resolveSiteOrigin, sanitizePostLoginPath } from '@/lib/my-investor/auth-constants';
import { parseSavedFirms } from '@/lib/my-investor/types';
import { replaceStateFromRemote, setMyInvestorStorageIdentity, listSavedFirms } from '@/lib/my-investor/storage';
import { handleInvestorAuthIdentity } from '@/lib/my-investor/account-tab';
import { markIdentityCheckFinished } from '@/lib/my-investor/plan-owner';
import { FIRM_A, FIRM_B, installAccountMemory } from './account-memory';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';

describe('auth path sanitizer', () => {
  it('rejects a normalized path that starts with //', () => {
    expect(sanitizePostLoginPath('/..//evil.com')).toBe('/my-investor-trust-hub');
    expect(sanitizePostLoginPath('/firms/..//evil.com')).toBe('/my-investor-trust-hub');
    expect(sanitizePostLoginPath('//evil.com')).toBe('/my-investor-trust-hub');
    expect(sanitizePostLoginPath('/my-investor-trust-hub')).toBe('/my-investor-trust-hub');
  });

  it('keeps a failed preview callback on the preview origin', () => {
    const request = new Request('https://investor-trust-hub-kwbyk8f3v-savitz25-s-projects.vercel.app/auth/callback', {
      headers: {
        host: 'investor-trust-hub-kwbyk8f3v-savitz25-s-projects.vercel.app',
        'x-forwarded-host': 'investor-trust-hub-kwbyk8f3v-savitz25-s-projects.vercel.app',
        'x-forwarded-proto': 'https',
      },
    });
    expect(resolveSiteOrigin(request)).toBe(
      'https://investor-trust-hub-kwbyk8f3v-savitz25-s-projects.vercel.app',
    );
    expect(investorAuthErrorUrl('/my-investor-trust-hub', resolveSiteOrigin(request))).toBe(
      'https://investor-trust-hub-kwbyk8f3v-savitz25-s-projects.vercel.app/my-investor-trust-hub?auth=error',
    );
  });
});

describe('saved-firm compatibility', () => {
  beforeEach(() => {
    installAccountMemory();
  });

  it('keeps existing saved firm entries readable', () => {
    expect(parseSavedFirms(JSON.stringify([{
      slug: FIRM_A.slug, name: FIRM_A.name, crd: FIRM_A.crd, kind: FIRM_A.kind,
      profilePath: `/firm/${FIRM_A.slug}`, savedAt: '2026-01-01T00:00:00.000Z',
    }]))).toEqual([{
      slug: FIRM_A.slug, name: FIRM_A.name, crd: FIRM_A.crd, kind: FIRM_A.kind,
      profilePath: `/firm/${FIRM_A.slug}`, savedAt: '2026-01-01T00:00:00.000Z',
    }]);
  });

  it('validates saved firm entries restored from the cloud', () => {
    localStorage.clear();
    sessionStorage.clear();
    setMyInvestorStorageIdentity(null);
    markIdentityCheckFinished();
    handleInvestorAuthIdentity(ACCOUNT_A);
    expect(
      replaceStateFromRemote({
        version: 1,
        savedFirms: [
          {
            slug: FIRM_A.slug, name: FIRM_A.name, crd: FIRM_A.crd, kind: FIRM_A.kind,
            profilePath: `/firm/${FIRM_A.slug}`, savedAt: '2026-01-01T00:00:00.000Z',
          },
          { slug: 12 } as never,
          { slug: '', name: 'Nope', crd: null, kind: 'official_firm', profilePath: '/firm/', savedAt: '2026-01-01T00:00:00.000Z' },
          {
            slug: FIRM_B.slug, name: FIRM_B.name, crd: FIRM_B.crd, kind: FIRM_B.kind,
            profilePath: `/firm/${FIRM_B.slug}`, savedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        updatedAt: '2026-06-01T00:00:00.000Z',
      }, '2026-06-01T00:00:00.000Z', ACCOUNT_A),
    ).toBe(true);
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_A.slug, FIRM_B.slug]);
  });
});
