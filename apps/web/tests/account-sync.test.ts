import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { saveFirm, listSavedFirms } from '@/lib/my-investor/storage';
import { handleInvestorAuthIdentity } from '@/lib/my-investor/account-tab';
import { accountSavedFirmsKey } from '@/lib/my-investor/device-partition';
import { markIdentityCheckFinished } from '@/lib/my-investor/plan-owner';
import { clearPendingWrites } from '@/lib/my-investor/pending-writes';
import { loadState, registerMyInvestorCloudPush, setMyInvestorStorageIdentity } from '@/lib/my-investor/storage';
import { runInvestorAccountDelete } from '@/lib/my-investor/account-delete';
import { investorDeleteInProgress } from '@/lib/my-investor/cloud-push-gate';
import { accountDeletedKey } from '@/lib/my-investor/types';
import {
  cancelMyInvestorCloudPush,
  finishInvestorAccountDeleteAttempt,
  inFlightMyInvestorCloudPushCount,
  prepareInvestorAccountDelete,
  pullMyInvestorWorkspace,
  pushMyInvestorWorkspace,
  resetMyInvestorCloudPushGate,
  scheduleMyInvestorCloudPush,
} from '@/lib/my-investor/sync';
import { releaseAccountPartition } from '@/lib/my-investor/account-tab';
import { SAVED_FIRMS_GUEST_KEY, accountUpdatedAtKey } from '@/lib/my-investor/types';
import { makeWorkspaceTombstone } from '@/lib/my-investor/workspace-tombstone';
import { FIRM_A, FIRM_B, FIRM_C, installAccountMemory } from './account-memory';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';

const cloud = {
  payload: null as null | {
    savedFirms: Array<{ slug: string; name: string; crd: string | null; kind: 'official_firm'; profilePath: string; savedAt: string }>;
    owner: string;
    updatedAt: string;
    deleted?: boolean;
    generation?: number;
  },
  clientUpdatedAt: '',
  deletedAt: null as string | null,
  generation: 0,
  upserts: [] as Array<{
    payload: { updatedAt?: string; savedFirms?: Array<{ slug: string }> };
    client_updated_at: string;
  }>,
};

let pullGate: Promise<void> | null = null;
let upsertGate: Promise<void> | null = null;
let upsertGates: Array<Promise<void>> = [];

vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (pullGate) await pullGate;
            return {
              data: cloud.payload
                ? {
                    payload: cloud.payload,
                    client_updated_at: cloud.clientUpdatedAt,
                    deleted_at: cloud.deletedAt,
                    deletion_generation: cloud.generation,
                  }
                : null,
              error: null,
            };
          },
        }),
      }),
      upsert: async (row: {
        payload: { updatedAt?: string; savedFirms?: Array<{ slug: string }> };
        client_updated_at: string;
      }) => {
        cloud.upserts.push(row);
        cloud.payload = row.payload as typeof cloud.payload;
        cloud.clientUpdatedAt = row.client_updated_at;
        return { error: null };
      },
    }),
  }),
}));

vi.mock('@/actions/account', () => ({
  upsertInvestorWorkspaceAction: async (
    _userId: string,
    payload: { updatedAt?: string; savedFirms?: Array<{ slug: string }>; generation?: number; deleted?: boolean },
    seenGeneration: number,
    recreate = false,
  ) => {
    const gate = upsertGates.shift() ?? upsertGate;
    if (gate) await gate;
    if (cloud.deletedAt && (!recreate || cloud.generation !== seenGeneration)) {
      return { ok: false, error: 'workspace_deleted' };
    }
    if (cloud.payload && cloud.generation !== seenGeneration) {
      return { ok: false, error: 'workspace_deleted' };
    }
    cloud.upserts.push({ payload, client_updated_at: payload.updatedAt ?? '' });
    cloud.payload = payload as typeof cloud.payload;
    cloud.clientUpdatedAt = payload.updatedAt ?? '';
    cloud.deletedAt = null;
    return { ok: true, generation: cloud.generation };
  },
}));

function firmRow(firm: typeof FIRM_A) {
  return {
    slug: firm.slug,
    name: firm.name,
    crd: firm.crd,
    kind: 'official_firm' as const,
    profilePath: `/firm/${firm.slug}`,
    savedAt: '2026-01-01T00:00:00.000Z',
  };
}

function reset() {
  installAccountMemory();
  localStorage.clear();
  sessionStorage.clear();
  clearPendingWrites();
  setMyInvestorStorageIdentity(null);
  markIdentityCheckFinished();
  cloud.payload = null;
  cloud.clientUpdatedAt = '';
  cloud.deletedAt = null;
  cloud.generation = 0;
  cloud.upserts = [];
  pullGate = null;
  upsertGate = null;
  upsertGates = [];
  resetMyInvestorCloudPushGate();
}

beforeEach(reset);
afterEach(() => {
  registerMyInvestorCloudPush(null);
  resetMyInvestorCloudPushGate();
  vi.useRealTimers();
});

describe('account cloud sync', () => {
  it('a newer cloud copy wins over an older local copy', async () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    localStorage.setItem(accountSavedFirmsKey(ACCOUNT_A), JSON.stringify([firmRow(FIRM_C)]));
    localStorage.setItem(accountUpdatedAtKey(ACCOUNT_A), '2026-01-01T00:00:00.000Z');
    cloud.payload = {
      savedFirms: [firmRow(FIRM_A), firmRow(FIRM_B)],
      owner: ACCOUNT_A,
      updatedAt: '2026-06-01T00:00:00.000Z',
    };
    cloud.clientUpdatedAt = '2026-06-01T00:00:00.000Z';
    const result = await pullMyInvestorWorkspace(ACCOUNT_A);
    expect(result).toBe('applied_remote');
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_A.slug, FIRM_B.slug]);
    expect(cloud.upserts).toHaveLength(0);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY)).toBeNull();
  });

  it('an older cloud copy is overwritten by newer local data', async () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    localStorage.setItem(accountSavedFirmsKey(ACCOUNT_A), JSON.stringify([firmRow(FIRM_A), firmRow(FIRM_B)]));
    localStorage.setItem(accountUpdatedAtKey(ACCOUNT_A), '2026-06-01T00:00:00.000Z');
    cloud.payload = {
      savedFirms: [firmRow(FIRM_C)],
      owner: ACCOUNT_A,
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    cloud.clientUpdatedAt = '2026-01-01T00:00:00.000Z';
    const result = await pullMyInvestorWorkspace(ACCOUNT_A);
    expect(result).toBe('pushed_local');
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_A.slug, FIRM_B.slug]);
    expect(cloud.upserts).toHaveLength(1);
    expect(cloud.upserts[0]?.payload.savedFirms?.map((row) => row.slug)).toEqual([FIRM_A.slug, FIRM_B.slug]);
    expect(cloud.payload?.savedFirms.map((row) => row.slug)).toEqual([FIRM_A.slug, FIRM_B.slug]);
  });

  it('a new empty device restores the cloud copy', async () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    expect(listSavedFirms()).toEqual([]);
    cloud.payload = {
      savedFirms: [firmRow(FIRM_A), firmRow(FIRM_B)],
      owner: ACCOUNT_A,
      updatedAt: '2026-06-01T00:00:00.000Z',
    };
    cloud.clientUpdatedAt = '2026-06-01T00:00:00.000Z';
    const result = await pullMyInvestorWorkspace(ACCOUNT_A);
    expect(result).toBe('applied_remote');
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_A.slug, FIRM_B.slug]);
    expect(loadState().updatedAt).toBe('2026-06-01T00:00:00.000Z');
  });

  it('a signed-in edit triggers a push carrying the new updatedAt', async () => {
    vi.useFakeTimers();
    handleInvestorAuthIdentity(ACCOUNT_A);
    const before = loadState().updatedAt;
    registerMyInvestorCloudPush((userId, state) => {
      scheduleMyInvestorCloudPush(userId, state);
    });
    saveFirm(FIRM_A);
    const after = loadState().updatedAt;
    expect(after).toBeTruthy();
    expect(after >= before).toBe(true);
    await vi.advanceTimersByTimeAsync(800);
    expect(cloud.upserts).toHaveLength(1);
    expect(cloud.upserts[0]?.client_updated_at).toBe(after);
    expect(cloud.upserts[0]?.payload.savedFirms?.map((row) => row.slug)).toContain(FIRM_A.slug);
    expect(cloud.upserts[0]?.payload.updatedAt).toBe(after);
  });

  it('a pull started for A is discarded after a switch to B', async () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    cloud.payload = {
      savedFirms: [firmRow(FIRM_A), firmRow(FIRM_C)],
      owner: ACCOUNT_A,
      updatedAt: '2026-06-01T00:00:00.000Z',
    };
    cloud.clientUpdatedAt = '2026-06-01T00:00:00.000Z';
    let release!: () => void;
    pullGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = pullMyInvestorWorkspace(ACCOUNT_A);
    handleInvestorAuthIdentity(ACCOUNT_B);
    saveFirm(FIRM_B);
    release();
    const result = await pending;
    expect(result).toBe('skipped');
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_B.slug]);
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_A.slug);
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_C.slug);
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_B)) ?? '').not.toContain(FIRM_A.slug);
  });

  it('a foreign-owned payload is rejected', async () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_B);
    const before = listSavedFirms().map((row) => row.slug);
    cloud.payload = {
      savedFirms: [firmRow(FIRM_A)],
      owner: ACCOUNT_B,
      updatedAt: '2026-06-01T00:00:00.000Z',
    };
    cloud.clientUpdatedAt = '2026-06-01T00:00:00.000Z';
    const result = await pullMyInvestorWorkspace(ACCOUNT_A);
    expect(result).toBe('skipped');
    expect(listSavedFirms().map((row) => row.slug)).toEqual(before);
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_A.slug);
  });

  it('a push scheduled for A is dropped after a switch to B', async () => {
    vi.useFakeTimers();
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    scheduleMyInvestorCloudPush(ACCOUNT_A, loadState());
    handleInvestorAuthIdentity(ACCOUNT_B);
    saveFirm(FIRM_B);
    await vi.advanceTimersByTimeAsync(800);
    expect(cloud.upserts).toHaveLength(0);
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_B.slug]);
  });

  it('delete cancels a pending push and leaves the cloud row deleted', async () => {
    vi.useFakeTimers();
    handleInvestorAuthIdentity(ACCOUNT_A);
    registerMyInvestorCloudPush((userId, state) => {
      scheduleMyInvestorCloudPush(userId, state);
    });
    saveFirm(FIRM_A);
    cloud.payload = {
      savedFirms: [firmRow(FIRM_A)],
      owner: ACCOUNT_A,
      updatedAt: loadState().updatedAt,
    };
    cloud.clientUpdatedAt = loadState().updatedAt;
    await prepareInvestorAccountDelete();
    releaseAccountPartition(ACCOUNT_A);
    cloud.payload = makeWorkspaceTombstone(ACCOUNT_A, { generation: 0 }, '2026-06-02T00:00:00.000Z') as unknown as typeof cloud.payload;
    cloud.clientUpdatedAt = '2026-06-02T00:00:00.000Z';
    await vi.advanceTimersByTimeAsync(800);
    expect(cloud.upserts).toHaveLength(0);
    expect(cloud.payload).toMatchObject({ deleted: true });
  });

  it('recreation requires an explicit action', async () => {
    vi.useFakeTimers();
    handleInvestorAuthIdentity(ACCOUNT_A);
    registerMyInvestorCloudPush((userId, state) => {
      scheduleMyInvestorCloudPush(userId, state);
    });
    saveFirm(FIRM_A);
    await prepareInvestorAccountDelete();
    finishInvestorAccountDeleteAttempt();
    releaseAccountPartition(ACCOUNT_A);
    handleInvestorAuthIdentity(ACCOUNT_A);
    cloud.payload = { savedFirms: [], owner: ACCOUNT_A, updatedAt: '', deleted: true, generation: 1 };
    cloud.deletedAt = '2026-06-02T00:00:00.000Z';
    cloud.generation = 1;
    cloud.upserts = [];
    await pullMyInvestorWorkspace(ACCOUNT_A);
    saveFirm(FIRM_B);
    await vi.advanceTimersByTimeAsync(800);
    expect(cloud.upserts).toHaveLength(0);
    expect(cloud.deletedAt).toBe('2026-06-02T00:00:00.000Z');
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_B.slug]);
  });

  it('sign-out cancels a pending push', async () => {
    vi.useFakeTimers();
    handleInvestorAuthIdentity(ACCOUNT_A);
    registerMyInvestorCloudPush((userId, state) => {
      scheduleMyInvestorCloudPush(userId, state);
    });
    saveFirm(FIRM_A);
    handleInvestorAuthIdentity(null);
    cancelMyInvestorCloudPush();
    await vi.advanceTimersByTimeAsync(800);
    expect(cloud.upserts).toHaveLength(0);
  });

  it('a timer push racing delete cannot recreate the workspace', async () => {
    vi.useFakeTimers();
    handleInvestorAuthIdentity(ACCOUNT_A);
    registerMyInvestorCloudPush((userId, state) => {
      scheduleMyInvestorCloudPush(userId, state);
    });
    saveFirm(FIRM_A);
    cloud.payload = {
      savedFirms: [firmRow(FIRM_A)],
      owner: ACCOUNT_A,
      updatedAt: loadState().updatedAt,
    };
    cloud.clientUpdatedAt = loadState().updatedAt;
    const deleting = prepareInvestorAccountDelete();
    cloud.payload = makeWorkspaceTombstone(ACCOUNT_A, { generation: 0 }, '2026-06-02T00:00:00.000Z') as unknown as typeof cloud.payload;
    await deleting;
    await vi.advanceTimersByTimeAsync(800);
    expect(cloud.upserts).toHaveLength(0);
    expect(cloud.payload).toMatchObject({ deleted: true });
  });

  it('an in-flight push during delete cannot recreate the workspace', async () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    cloud.payload = {
      savedFirms: [firmRow(FIRM_A)],
      owner: ACCOUNT_A,
      updatedAt: loadState().updatedAt,
    };
    cloud.clientUpdatedAt = loadState().updatedAt;
    let release!: () => void;
    upsertGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inFlight = pushMyInvestorWorkspace(ACCOUNT_A, loadState());
    const deleting = prepareInvestorAccountDelete();
    release();
    await inFlight;
    cloud.payload = makeWorkspaceTombstone(ACCOUNT_A, cloud.payload, '2026-06-02T00:00:00.000Z') as unknown as typeof cloud.payload;
    await deleting;
    expect(cloud.payload).toMatchObject({ deleted: true });
    const stale = await pushMyInvestorWorkspace(ACCOUNT_A, {
      version: 1,
      savedFirms: [firmRow(FIRM_A)],
      owner: ACCOUNT_A,
      updatedAt: '2026-06-01T00:00:00.000Z',
      generation: 0,
    });
    expect(stale).toBe('skipped');
    expect(cloud.payload).toMatchObject({ deleted: true });
  });

  it('a failed delete keeps pushes blocked until a later explicit edit', async () => {
    vi.useFakeTimers();
    handleInvestorAuthIdentity(ACCOUNT_A);
    registerMyInvestorCloudPush((userId, state) => {
      scheduleMyInvestorCloudPush(userId, state);
    });
    saveFirm(FIRM_A);
    await prepareInvestorAccountDelete();
    finishInvestorAccountDeleteAttempt();
    scheduleMyInvestorCloudPush(ACCOUNT_A, loadState());
    await vi.advanceTimersByTimeAsync(800);
    expect(cloud.upserts).toHaveLength(0);
    saveFirm(FIRM_B);
    await vi.advanceTimersByTimeAsync(800);
    expect(cloud.upserts.length).toBeGreaterThan(0);
  });

  it('concurrent in-flight pushes are all awaited before delete', async () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    upsertGates = [
      new Promise<void>((resolve) => {
        releaseFirst = resolve;
      }),
      new Promise<void>((resolve) => {
        releaseSecond = resolve;
      }),
    ];
    const first = pushMyInvestorWorkspace(ACCOUNT_A, loadState());
    saveFirm(FIRM_B);
    const second = pushMyInvestorWorkspace(ACCOUNT_A, loadState());
    expect(inFlightMyInvestorCloudPushCount()).toBe(2);
    let prepared = false;
    const deleting = prepareInvestorAccountDelete().then(() => {
      prepared = true;
    });
    await Promise.resolve();
    expect(prepared).toBe(false);
    releaseFirst();
    await first;
    expect(prepared).toBe(false);
    expect(inFlightMyInvestorCloudPushCount()).toBe(1);
    releaseSecond();
    await second;
    await deleting;
    expect(prepared).toBe(true);
    expect(inFlightMyInvestorCloudPushCount()).toBe(0);
    finishInvestorAccountDeleteAttempt();
  });

  it('a pulled tombstone wipes local data', async () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    saveFirm(FIRM_B);
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_A.slug, FIRM_B.slug]);
    cloud.payload = { savedFirms: [], owner: ACCOUNT_A, updatedAt: '', deleted: true, generation: 1 };
    cloud.deletedAt = '2026-06-02T00:00:00.000Z';
    cloud.generation = 1;
    const result = await pullMyInvestorWorkspace(ACCOUNT_A);
    expect(result).toBe('empty');
    expect(listSavedFirms()).toEqual([]);
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A))).toBe('[]');
    expect(localStorage.getItem(accountDeletedKey(ACCOUNT_A))).toBe('1');
    expect(cloud.upserts).toHaveLength(0);
  });

  it('a thrown delete unblocks via finally', async () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    await expect(
      runInvestorAccountDelete(ACCOUNT_A, async () => {
        throw new Error('network');
      }),
    ).rejects.toThrow('network');
    expect(investorDeleteInProgress()).toBe(false);
  });
});
