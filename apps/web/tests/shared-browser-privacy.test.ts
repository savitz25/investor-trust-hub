import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { saveFirm, listSavedFirms, removeSavedFirm, isFirmSaved } from '@/lib/my-investor/storage';
import { deviceFirstProfileSave, deviceFirstProfileUnsave } from '@/lib/my-investor/parent-adapter';
import {
  handleInvestorAuthIdentity,
  rememberReleasedAccount,
  applyServerAccountPlanRelease,
  releasedAccountMatchesActive,
} from '@/lib/my-investor/account-tab';
import { workspaceEligibleForCloud } from '@/lib/my-investor/account-upload';
import {
  ACCOUNT_OVERFLOW_KEY,
  accountSavedFirmsKey,
  accountStorageKey,
  activeAccountPartition,
  clearAccountPartition,
} from '@/lib/my-investor/device-partition';
import { SAVED_FIRMS_GUEST_KEY, SAVED_FIRMS_OWNER_KEY } from '@/lib/my-investor/types';
import { markIdentityCheckFinished, markIdentityCheckPending } from '@/lib/my-investor/plan-owner';
import { clearPendingWrites, queuePendingSavedFirms } from '@/lib/my-investor/pending-writes';
import { registerMyInvestorCloudPush, setMyInvestorStorageIdentity } from '@/lib/my-investor/storage';
import { FIRM_A, FIRM_B, FIRM_C, installAccountMemory } from './account-memory';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';

function reset() {
  installAccountMemory();
  localStorage.clear();
  sessionStorage.clear();
  clearPendingWrites();
  setMyInvestorStorageIdentity(null);
  markIdentityCheckFinished();
}

beforeEach(reset);

describe('shared-browser privacy', () => {
  it('sign-out hides account research and keeps guest research', () => {
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_A);
    handleInvestorAuthIdentity(ACCOUNT_A);
    expect(listSavedFirms().map((row) => row.slug)).toContain(FIRM_A.slug);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY)).toBeNull();
    saveFirm(FIRM_B);
    handleInvestorAuthIdentity(null);
    expect(listSavedFirms()).toEqual([]);
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A))).toContain(FIRM_B.slug);
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A))).toContain(FIRM_A.slug);
  });

  it('account B on the same browser sees none of account A', () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    handleInvestorAuthIdentity(null);
    handleInvestorAuthIdentity(ACCOUNT_B);
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_A.slug);
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_B)) ?? '').not.toContain(FIRM_A.slug);
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A))).toContain(FIRM_A.slug);
  });

  it('guest research claimed by A is not imported by B', () => {
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_A);
    handleInvestorAuthIdentity(ACCOUNT_A);
    expect(listSavedFirms().map((row) => row.slug)).toContain(FIRM_A.slug);
    handleInvestorAuthIdentity(null);
    handleInvestorAuthIdentity(ACCOUNT_B);
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_A.slug);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY)).toBeNull();
  });

  it('unlabelled older research stays on the device and is not uploaded', () => {
    const pushed: string[] = [];
    registerMyInvestorCloudPush((_userId, state) => {
      pushed.push(JSON.stringify(state));
    });
    localStorage.setItem(SAVED_FIRMS_GUEST_KEY, JSON.stringify([{
      slug: FIRM_A.slug, name: FIRM_A.name, crd: FIRM_A.crd, kind: FIRM_A.kind,
      profilePath: `/firm/${FIRM_A.slug}`, savedAt: '2026-01-01T00:00:00.000Z',
    }]));
    handleInvestorAuthIdentity(ACCOUNT_B);
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_A.slug);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY)).toContain(FIRM_A.slug);
    expect(workspaceEligibleForCloud(undefined, ACCOUNT_B)).toBe(false);
    expect(pushed.some((body) => body.includes(FIRM_A.slug))).toBe(false);
    registerMyInvestorCloudPush(null);
  });

  it('claim writes the account copy before removing the guest key', () => {
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_A);
    const writes: string[] = [];
    const originalSet = localStorage.setItem.bind(localStorage);
    const originalRemove = localStorage.removeItem.bind(localStorage);
    localStorage.setItem = (key: string, value: string) => {
      writes.push(`set:${key}`);
      return originalSet(key, value);
    };
    localStorage.removeItem = (key: string) => {
      writes.push(`remove:${key}`);
      return originalRemove(key);
    };
    handleInvestorAuthIdentity(ACCOUNT_A);
    const accountWrite = writes.findIndex(
      (entry) =>
        entry === `set:${accountSavedFirmsKey(ACCOUNT_A)}` ||
        entry === `set:${accountStorageKey(ACCOUNT_A)}`,
    );
    const guestRemove = writes.findIndex((entry) => entry === `remove:${SAVED_FIRMS_GUEST_KEY}`);
    expect(accountWrite).toBeGreaterThanOrEqual(0);
    expect(guestRemove).toBeGreaterThanOrEqual(0);
    expect(accountWrite).toBeLessThan(guestRemove);
  });

  it('overflow stays on the account key', () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    for (let i = 0; i < 200; i += 1) {
      saveFirm({
        slug: `firm-${String(i).padStart(3, '0')}`,
        name: `Firm ${i}`,
        crd: String(100000 + i),
        kind: 'official_firm',
      });
    }
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_A);
    handleInvestorAuthIdentity(ACCOUNT_A);
    const overflowKey = `${ACCOUNT_OVERFLOW_KEY}:user:${ACCOUNT_A}`;
    expect(localStorage.getItem(overflowKey)).toContain(FIRM_A.slug);
    expect(localStorage.getItem(ACCOUNT_OVERFLOW_KEY)).toBeNull();
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '').toBe('');
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A)) ?? '').not.toContain(FIRM_A.slug);
  });

  it('email is rejected as a partition id', () => {
    expect(() => accountStorageKey('person@example.com')).toThrow(/partition_rejected/);
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    handleInvestorAuthIdentity('person@example.com');
    expect(activeAccountPartition()).toBeNull();
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_A.slug);
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A))).toContain(FIRM_A.slug);
  });

  it('release cookie hides the account partition in the other tab', () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    rememberReleasedAccount(ACCOUNT_A);
    let cleared = false;
    expect(
      applyServerAccountPlanRelease('ith-account-plan-release=1', () => {
        cleared = true;
      }),
    ).toBe(true);
    expect(cleared).toBe(true);
    expect(releasedAccountMatchesActive()).toBe(true);
    handleInvestorAuthIdentity(null);
    expect(activeAccountPartition()).toBeNull();
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_A.slug);
    expect(
      applyServerAccountPlanRelease('', () => {
        cleared = false;
      }),
    ).toBe(false);
  });

  it('delete clears only that account partition', () => {
    localStorage.setItem(SAVED_FIRMS_GUEST_KEY, JSON.stringify([{
      slug: FIRM_C.slug, name: FIRM_C.name, crd: FIRM_C.crd, kind: FIRM_C.kind,
      profilePath: `/firm/${FIRM_C.slug}`, savedAt: '2026-01-01T00:00:00.000Z',
    }]));
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    handleInvestorAuthIdentity(ACCOUNT_B);
    saveFirm(FIRM_B);
    clearAccountPartition(localStorage, ACCOUNT_A);
    handleInvestorAuthIdentity(ACCOUNT_A);
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_A.slug);
    handleInvestorAuthIdentity(ACCOUNT_B);
    expect(listSavedFirms().map((row) => row.slug)).toContain(FIRM_B.slug);
    handleInvestorAuthIdentity(null);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY)).toContain(FIRM_C.slug);
  });

  it('a pending-tab save stays off the guest key and follows the account', () => {
    sessionStorage.clear();
    clearPendingWrites();
    setMyInvestorStorageIdentity(null);
    markIdentityCheckPending();
    saveFirm(FIRM_A);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY)).toBeNull();
    handleInvestorAuthIdentity(ACCOUNT_A);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY)).toBeNull();
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A))).toContain(FIRM_A.slug);
    expect(listSavedFirms().map((row) => row.slug)).toContain(FIRM_A.slug);
    handleInvestorAuthIdentity(null);
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_A.slug);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '').not.toContain(FIRM_A.slug);
  });

  it('guest snapshot [X, Y] plus pending save Z resolves as guest to [X, Y, Z]', () => {
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_C);
    saveFirm(FIRM_B);
    const kept = JSON.parse(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '[]') as Array<{ slug: string; name: string; savedAt: string }>;
    sessionStorage.clear();
    clearPendingWrites();
    setMyInvestorStorageIdentity(null);
    markIdentityCheckPending();
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_C.slug, FIRM_B.slug]);
    expect(listSavedFirms()).not.toEqual([]);
    saveFirm(FIRM_A);
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_C.slug, FIRM_B.slug, FIRM_A.slug]);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY)).toContain(FIRM_C.slug);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '').not.toContain(FIRM_A.slug);
    handleInvestorAuthIdentity(null);
    const stored = JSON.parse(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '[]') as Array<{ slug: string; name: string; savedAt: string }>;
    expect(stored.map((row) => row.slug)).toEqual([FIRM_C.slug, FIRM_B.slug, FIRM_A.slug]);
    expect(stored[0]?.name).toBe(kept[0]?.name);
    expect(stored[1]?.name).toBe(kept[1]?.name);
    expect(stored[0]?.savedAt).toBe(kept[0]?.savedAt);
    expect(stored[1]?.savedAt).toBe(kept[1]?.savedAt);
  });

  it('pending-window save and unsave paths go through the pending queue', () => {
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_C);
    sessionStorage.clear();
    clearPendingWrites();
    setMyInvestorStorageIdentity(null);
    markIdentityCheckPending();
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_C.slug]);
    expect(deviceFirstProfileSave(FIRM_A).device.ok).toBe(true);
    expect(isFirmSaved(FIRM_A.slug)).toBe(true);
    expect(deviceFirstProfileUnsave({ slug: FIRM_C.slug, crd: FIRM_C.crd, kind: FIRM_C.kind }).removed).toBe(true);
    expect(isFirmSaved(FIRM_C.slug)).toBe(false);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY)).toContain(FIRM_C.slug);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '').not.toContain(FIRM_A.slug);
    handleInvestorAuthIdentity(null);
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_A.slug]);
  });

  it('pending guest writes merge into existing guest research', () => {
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_C);
    saveFirm(FIRM_B);
    sessionStorage.clear();
    clearPendingWrites();
    setMyInvestorStorageIdentity(null);
    markIdentityCheckPending();
    saveFirm(FIRM_A);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY)).toContain(FIRM_C.slug);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY)).toContain(FIRM_B.slug);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '').not.toContain(FIRM_A.slug);
    handleInvestorAuthIdentity(null);
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_C.slug, FIRM_B.slug, FIRM_A.slug]);
    const stored = JSON.parse(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '[]') as Array<{ slug: string; name: string }>;
    expect(stored.map((row) => row.slug)).toEqual([FIRM_C.slug, FIRM_B.slug, FIRM_A.slug]);
    expect(stored[0]?.name).toBe(FIRM_C.name);

    sessionStorage.clear();
    clearPendingWrites();
    setMyInvestorStorageIdentity(null);
    markIdentityCheckPending();
    const current = JSON.parse(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '[]') as Array<{
      slug: string; name: string; crd: string | null; kind: 'official_firm'; profilePath: string; savedAt: string;
    }>;
    queuePendingSavedFirms(current.map((row) => (
      row.slug === FIRM_C.slug ? { ...row, name: 'Edited research name' } : row
    )));
    handleInvestorAuthIdentity(null);
    const merged = JSON.parse(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '[]') as Array<{ slug: string; name: string; savedAt: string }>;
    expect(merged.map((row) => row.slug)).toEqual([FIRM_C.slug, FIRM_B.slug, FIRM_A.slug]);
    expect(merged[0]?.name).toBe('Edited research name');
    expect(merged[1]?.name).toBe(FIRM_B.name);
  });

  it('signed-in unsave does not strip guest or unlabelled rows', () => {
    localStorage.setItem(SAVED_FIRMS_GUEST_KEY, JSON.stringify([{
      slug: FIRM_C.slug, name: FIRM_C.name, crd: FIRM_C.crd, kind: FIRM_C.kind,
      profilePath: `/firm/${FIRM_C.slug}`, savedAt: '2026-01-01T00:00:00.000Z',
    }]));
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    removeSavedFirm(FIRM_A.slug);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY)).toContain(FIRM_C.slug);
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A)) ?? '').not.toContain(FIRM_C.slug);
    expect(localStorage.getItem(SAVED_FIRMS_OWNER_KEY)).toBeNull();
  });
});
