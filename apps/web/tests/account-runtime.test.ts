import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { saveFirm, listSavedFirms, removeSavedFirm, loadState, saveState, setMyInvestorStorageIdentity } from '@/lib/my-investor/storage';
import { presentInvestorAccountActivity, countFromResult } from '@/lib/my-investor/account-activity';
import { firstExportReadError } from '@/lib/my-investor/account-data';
import { handleInvestorAuthIdentity } from '@/lib/my-investor/account-tab';
import {
  accountFlightApplies,
  captureAccountFlight,
  cloudTableAbsent,
  cloudWriteDecision,
  workspaceEligibleForCloud,
} from '@/lib/my-investor/account-upload';
import { accountSavedFirmsKey, clearAccountPartition } from '@/lib/my-investor/device-partition';
import { markIdentityCheckFinished } from '@/lib/my-investor/plan-owner';
import { clearPendingWrites } from '@/lib/my-investor/pending-writes';
import { SAVED_FIRMS_GUEST_KEY } from '@/lib/my-investor/types';
import { FIRM_A, FIRM_B, installAccountMemory } from './account-memory';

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

describe('account runtime', () => {
  it('sign-out while a save is in flight does not copy A onto the guest key', () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    const held = loadState();
    handleInvestorAuthIdentity(null);
    const saved = saveState(held);
    expect(saved).toEqual({ ok: false, error: 'account_mismatch' });
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '').not.toContain(FIRM_A.slug);
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A))).toContain(FIRM_A.slug);
  });

  it('late sign-in after sign-out does not restore A', () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    const started = captureAccountFlight();
    handleInvestorAuthIdentity(null);
    expect(accountFlightApplies(started)).toBe(false);
    if (accountFlightApplies(started)) handleInvestorAuthIdentity(ACCOUNT_A);
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_A.slug);
    expect(sessionStorage.getItem('ith-active-account-partition')).toBeNull();
  });

  it('saved firms are partitioned by account', () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    handleInvestorAuthIdentity(ACCOUNT_B);
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_A.slug);
    saveFirm(FIRM_B);
    handleInvestorAuthIdentity(ACCOUNT_A);
    expect(listSavedFirms().map((row) => row.slug)).toContain(FIRM_A.slug);
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_B.slug);
  });

  it('export and delete decisions stay on the signed-in account', () => {
    expect(cloudWriteDecision(null, ACCOUNT_A)).toEqual({ ok: false, error: 'Sign in required' });
    expect(cloudWriteDecision(ACCOUNT_A, ACCOUNT_B)).toEqual({
      ok: false,
      error: 'account_mismatch',
    });
    expect(cloudWriteDecision(ACCOUNT_A, ACCOUNT_A)).toEqual({ ok: true });
    expect(workspaceEligibleForCloud('guest', ACCOUNT_A)).toBe(false);
    expect(workspaceEligibleForCloud(ACCOUNT_A, ACCOUNT_A)).toBe(true);
    const absent = firstExportReadError([
      {
        label: 'workspace',
        error: { code: 'PGRST205', message: 'schema cache ghjhcxfirxnszfnymdxb' },
      },
    ]);
    expect(absent).toBeNull();
    const failed = firstExportReadError([
      { label: 'workspace', error: { code: '42501', message: 'secret host ghjhcxfirxnszfnymdxb' } },
    ]);
    expect(failed?.message).toBe('export_read_failed');
    expect(failed?.message.includes('ghjhcxfirxnszfnymdxb')).toBe(false);
    expect(cloudTableAbsent({ code: '42P01', message: 'relation does not exist' })).toBe(true);
    expect(firstExportReadError([{ label: 'workspace', error: { message: 'relation does not exist' } }])?.message).toBe(
      'export_read_failed',
    );
  });

  it('failed activity counts are unavailable and never zero', () => {
    const metrics = presentInvestorAccountActivity({ savedFirms: null });
    const saved = metrics.find((metric) => metric.id === 'savedFirms');
    expect(saved?.status).toBe('unavailable');
    const counted = presentInvestorAccountActivity({ savedFirms: 0 });
    const zero = counted.find((metric) => metric.id === 'savedFirms');
    expect(zero?.status).toBe('counted');
    if (zero?.status === 'counted') expect(zero.value).toBe(0);
    expect(countFromResult({ error: new Error('hidden'), count: 0 })).toBeNull();
  });

  it('local export contains the signed-in account and delete removes only that key', () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    const exported = JSON.stringify({ local: loadState() });
    expect(exported.includes(FIRM_A.slug)).toBe(true);
    handleInvestorAuthIdentity(null);
    handleInvestorAuthIdentity(ACCOUNT_B);
    saveFirm(FIRM_B);
    const exportedB = JSON.stringify({ local: loadState() });
    expect(exportedB.includes(FIRM_A.slug)).toBe(false);
    clearAccountPartition(localStorage, ACCOUNT_A);
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A))).toBeNull();
    expect(listSavedFirms().map((row) => row.slug)).toContain(FIRM_B.slug);
    removeSavedFirm(FIRM_B.slug);
  });
});
