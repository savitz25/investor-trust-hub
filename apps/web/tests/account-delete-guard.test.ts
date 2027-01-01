import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { handleInvestorAuthIdentity } from '@/lib/my-investor/account-tab';
import { markIdentityCheckFinished } from '@/lib/my-investor/plan-owner';
import { clearPendingWrites } from '@/lib/my-investor/pending-writes';
import {
  loadState,
  registerMyInvestorCloudPush,
  saveFirm,
  setMyInvestorStorageIdentity,
} from '@/lib/my-investor/storage';
import {
  myInvestorCloudPushesBlocked,
  resetMyInvestorCloudPushGate,
  scheduleMyInvestorCloudPush,
} from '@/lib/my-investor/sync';
import {
  investorDeleteFailureMessage,
  runInvestorAccountDelete,
} from '@/lib/my-investor/account-delete';
import { FIRM_A, FIRM_B, installAccountMemory } from './account-memory';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';

type WorkspaceRow = {
  user_id: string;
  payload: Record<string, unknown>;
  client_updated_at: string;
  updated_at: string;
  deletion_generation: number;
  deleted_at: string | null;
};

const cloud = {
  row: null as WorkspaceRow | null,
  deleteRpcCalls: 0,
};

const adminState = {
  configured: true,
  valid: true,
};

const gate3 = {
  failAt: null as null | 'tombstone' | 'saved' | 'auth',
  identityTombstoned: false,
  savedDeleted: false,
  authDeleted: false,
};

function serverNow(): string {
  return '2027-01-01T15:00:00.000Z';
}

function liveWorkspace(): WorkspaceRow {
  return {
    user_id: ACCOUNT_A,
    payload: {
      version: 1,
      savedFirms: [{ slug: 'sec-crd-106176' }],
      owner: ACCOUNT_A,
      updatedAt: '2026-06-01T00:00:00.000Z',
    },
    client_updated_at: '2026-06-01T00:00:00.000Z',
    updated_at: '2026-06-01T00:00:00.000Z',
    deletion_generation: 0,
    deleted_at: null,
  };
}

vi.mock('@/lib/supabase/config', async () => {
  const actual = await vi.importActual<typeof import('@/lib/supabase/config')>(
    '@/lib/supabase/config',
  );
  return {
    ...actual,
    isSupabaseAdminConfigured: () => adminState.configured,
  };
});

vi.mock('@/lib/supabase/server', () => ({
  createClientIfConfigured: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: ACCOUNT_A } } }),
      signOut: async () => ({ error: null }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: cloud.row,
            error: null,
          }),
        }),
      }),
    }),
    rpc: async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'investor_delete_workspace') {
        cloud.deleteRpcCalls += 1;
        const next = (cloud.row?.deletion_generation ?? 0) + 1;
        const deletedAt = serverNow();
        cloud.row = {
          user_id: ACCOUNT_A,
          payload: {},
          client_updated_at: deletedAt,
          updated_at: deletedAt,
          deletion_generation: next,
          deleted_at: deletedAt,
        };
        return { data: next, error: null };
      }
      if (fn === 'investor_save_workspace' || fn === 'investor_recreate_workspace') {
        const seen = Number(args?.p_expected_generation ?? 0);
        const recreate = fn === 'investor_recreate_workspace';
        if (cloud.row) {
          const stale = cloud.row.deletion_generation !== seen;
          const deleted = Boolean(cloud.row.deleted_at);
          if (stale || (deleted && !recreate) || (!deleted && recreate)) {
            return { data: null, error: { code: 'P0001', message: 'workspace_deleted' } };
          }
        } else if (recreate) {
          return { data: null, error: { code: 'P0001', message: 'workspace_deleted' } };
        }
        const generation = cloud.row?.deletion_generation ?? 0;
        const now = serverNow();
        cloud.row = {
          user_id: ACCOUNT_A,
          payload: (args?.p_payload ?? {}) as Record<string, unknown>,
          client_updated_at: now,
          updated_at: now,
          deletion_generation: generation,
          deleted_at: null,
        };
        return { data: generation, error: null };
      }
      return { data: null, error: { code: 'PGRST202', message: 'missing rpc' } };
    },
  }),
}));

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    if (!adminState.configured) {
      throw new Error('Supabase admin client requires SUPABASE_SERVICE_ROLE_KEY (server-only).');
    }
    return {
      rpc: async () => {
        if (gate3.failAt === 'tombstone') {
          return { data: null, error: { message: 'identity_link_delete_failed' } };
        }
        gate3.identityTombstoned = true;
        return { data: 'ask-subject', error: null };
      },
      from: () => ({
        delete: () => ({
          eq: async () => {
            if (gate3.failAt === 'saved') {
              return { error: { message: 'saved_delete_failed' } };
            }
            gate3.savedDeleted = true;
            cloud.row = null;
            return { error: null };
          },
        }),
      }),
      auth: {
        admin: {
          getUserById: async () => {
            if (!adminState.valid) {
              return { data: { user: null }, error: { message: 'Invalid API key' } };
            }
            return { data: { user: { id: ACCOUNT_A } }, error: null };
          },
          deleteUser: async () => {
            if (gate3.failAt === 'auth') {
              return { error: { message: 'auth_delete_failed' } };
            }
            gate3.authDeleted = true;
            return { error: null };
          },
        },
      },
    };
  },
}));

vi.mock('@/lib/my-investor/account-plan-release.server', () => ({
  markAccountPlanRelease: async () => undefined,
}));

function staleWorkspace() {
  return {
    version: 1 as const,
    savedFirms: [
      {
        slug: 'sec-crd-106176',
        name: 'Weinberger Asset Management',
        crd: '106176',
        kind: 'official_firm' as const,
        profilePath: '/firm/sec-crd-106176',
        savedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    owner: ACCOUNT_A,
    updatedAt: '2026-06-01T00:00:00.000Z',
    generation: 0,
  };
}

describe('workspace delete guard', () => {
  beforeEach(() => {
    cloud.row = liveWorkspace();
    cloud.deleteRpcCalls = 0;
    adminState.configured = true;
    adminState.valid = true;
    gate3.failAt = null;
    gate3.identityTombstoned = false;
    gate3.savedDeleted = false;
    gate3.authDeleted = false;
    installAccountMemory();
    localStorage.clear();
    sessionStorage.clear();
    clearPendingWrites();
    setMyInvestorStorageIdentity(null);
    markIdentityCheckFinished();
    resetMyInvestorCloudPushGate();
  });

  it('rejects a stale write after the real delete action', async () => {
    const { deleteInvestorAccountAction, upsertInvestorWorkspaceAction } = await import(
      '@/actions/account'
    );
    const deleted = await deleteInvestorAccountAction(ACCOUNT_A);
    expect(deleted.ok).toBe(true);
    expect(cloud.row?.deleted_at).toBe(serverNow());
    expect(cloud.row?.deletion_generation).toBe(1);
    expect(cloud.row?.updated_at).toBe(serverNow());

    const stale = await upsertInvestorWorkspaceAction(ACCOUNT_A, staleWorkspace(), 0, false);
    expect(stale).toEqual({ ok: false, error: 'workspace_deleted' });
    expect(cloud.row?.deleted_at).toBe(serverNow());
    expect(cloud.row?.payload).toEqual({});
  });

  it('recreation requires an explicit action after the real delete', async () => {
    const {
      deleteInvestorAccountAction,
      recreateInvestorWorkspaceAction,
      upsertInvestorWorkspaceAction,
    } = await import('@/actions/account');
    await deleteInvestorAccountAction(ACCOUNT_A);
    const implicit = await upsertInvestorWorkspaceAction(
      ACCOUNT_A,
      {
        version: 1,
        savedFirms: [],
        owner: ACCOUNT_A,
        updatedAt: '2027-01-01T16:00:00.000Z',
      },
      1,
      false,
    );
    expect(implicit).toEqual({ ok: false, error: 'workspace_deleted' });
    expect(cloud.row?.deleted_at).toBeTruthy();

    const explicit = await recreateInvestorWorkspaceAction(
      ACCOUNT_A,
      {
        version: 1,
        savedFirms: [],
        owner: ACCOUNT_A,
        updatedAt: '2027-01-01T16:00:00.000Z',
      },
      1,
    );
    expect(explicit.ok).toBe(true);
    expect(cloud.row?.deleted_at).toBeNull();
    expect(cloud.row?.deletion_generation).toBe(1);
  });

  it('a concurrent in-flight save loses to the delete marker', async () => {
    const { deleteInvestorAccountAction, upsertInvestorWorkspaceAction } = await import(
      '@/actions/account'
    );
    const seenGeneration = cloud.row?.deletion_generation ?? 0;
    const deleted = await deleteInvestorAccountAction(ACCOUNT_A);
    expect(deleted.ok).toBe(true);
    const lateSave = await upsertInvestorWorkspaceAction(
      ACCOUNT_A,
      staleWorkspace(),
      seenGeneration,
      false,
    );
    expect(lateSave).toEqual({ ok: false, error: 'workspace_deleted' });
    expect(cloud.row?.deleted_at).toBe(serverNow());
    expect(cloud.row?.payload).toEqual({});
    expect(cloud.row?.deletion_generation).toBe(1);
  });

  it('denies a direct authenticated table write in the migration draft', async () => {
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    const create = readFileSync(
      path.join(process.cwd(), 'database/drafts/0017-my-investor-workspace-deletion-generation-NOT-APPLIED.sql'),
      'utf8',
    );
    const account = readFileSync(path.join(process.cwd(), 'apps/web/src/actions/account.ts'), 'utf8');
    const sync = readFileSync(path.join(process.cwd(), 'apps/web/src/lib/my-investor/sync.ts'), 'utf8');
    expect(create).toContain(
      'REVOKE INSERT, UPDATE, DELETE ON TABLE public.my_investor_workspaces FROM authenticated, anon',
    );
    expect(create).toContain('GRANT EXECUTE ON FUNCTION public.investor_save_workspace(jsonb, bigint) TO authenticated');
    expect(create).toContain('GRANT EXECUTE ON FUNCTION public.investor_delete_workspace() TO authenticated');
    expect(account).toContain("rpc('investor_save_workspace'");
    expect(account).toContain("rpc('investor_delete_workspace'");
    expect(account).not.toMatch(/\.from\(WORKSPACE_TABLE\)[\s\S]{0,80}\.(insert|upsert|update|delete)\(/);
    expect(sync).not.toMatch(/\.from\(WORKSPACE_TABLE\)[\s\S]{0,80}\.(insert|upsert|update|delete)\(/);
  });

  it('a missing service-role key fails the real delete before any workspace write', async () => {
    const { deleteInvestorAccountAction } = await import('@/actions/account');
    const before = structuredClone(cloud.row);
    adminState.configured = false;
    const deleted = await runInvestorAccountDelete(ACCOUNT_A, deleteInvestorAccountAction);
    expect(deleted).toEqual({ ok: false, error: 'service_role_unconfigured' });
    expect(cloud.row).toEqual(before);
    expect(cloud.deleteRpcCalls).toBe(0);
    expect(gate3.identityTombstoned).toBe(false);
    expect(gate3.authDeleted).toBe(false);
    expect(investorDeleteFailureMessage('service_role_unconfigured')).toBe(
      'This account was not deleted. The server deletion key is missing or invalid.',
    );
  });

  it('an invalid service-role key fails the real delete before any workspace write', async () => {
    const { deleteInvestorAccountAction } = await import('@/actions/account');
    const before = structuredClone(cloud.row);
    adminState.valid = false;
    const deleted = await runInvestorAccountDelete(ACCOUNT_A, deleteInvestorAccountAction);
    expect(deleted).toEqual({ ok: false, error: 'service_role_unconfigured' });
    expect(cloud.row).toEqual(before);
    expect(cloud.deleteRpcCalls).toBe(0);
    expect(gate3.identityTombstoned).toBe(false);
  });

  it('a partial Gate 3 delete cannot be undone by a racing upsert or queued push', async () => {
    vi.useFakeTimers();
    const { deleteInvestorAccountAction, upsertInvestorWorkspaceAction } = await import(
      '@/actions/account'
    );
    handleInvestorAuthIdentity(ACCOUNT_A);
    registerMyInvestorCloudPush((userId, state) => {
      scheduleMyInvestorCloudPush(userId, state);
    });
    saveFirm(FIRM_A);

    gate3.failAt = 'auth';
    const deleted = await runInvestorAccountDelete(ACCOUNT_A, deleteInvestorAccountAction);
    expect(deleted).toEqual({ ok: false, error: 'delete_partial' });
    expect(gate3.identityTombstoned).toBe(true);
    expect(gate3.authDeleted).toBe(false);
    expect(cloud.row?.deleted_at).toBe(serverNow());
    expect(cloud.row?.deletion_generation).toBe(1);
    expect(myInvestorCloudPushesBlocked()).toBe(true);
    expect(investorDeleteFailureMessage(deleted.ok ? undefined : deleted.error)).toBe(
      'Research for this account was marked deleted, but the sign-in identity was not fully removed.',
    );

    const stale = await upsertInvestorWorkspaceAction(ACCOUNT_A, staleWorkspace(), 0, false);
    expect(stale).toEqual({ ok: false, error: 'workspace_deleted' });
    expect(cloud.row?.deleted_at).toBe(serverNow());

    scheduleMyInvestorCloudPush(ACCOUNT_A, loadState());
    await vi.advanceTimersByTimeAsync(800);
    expect(cloud.row?.deleted_at).toBe(serverNow());

    saveFirm(FIRM_B);
    await vi.advanceTimersByTimeAsync(800);
    expect(cloud.row?.deleted_at).toBe(serverNow());
    expect(cloud.row?.payload).toEqual({});
    vi.useRealTimers();
  });

  it('an identity tombstone failure still leaves the workspace tombstone in place', async () => {
    const { deleteInvestorAccountAction, upsertInvestorWorkspaceAction } = await import(
      '@/actions/account'
    );
    gate3.failAt = 'tombstone';
    const deleted = await runInvestorAccountDelete(ACCOUNT_A, deleteInvestorAccountAction);
    expect(deleted).toEqual({ ok: false, error: 'delete_partial' });
    expect(gate3.savedDeleted).toBe(false);
    expect(cloud.row?.deleted_at).toBe(serverNow());
    expect(cloud.row?.deletion_generation).toBe(1);
    const stale = await upsertInvestorWorkspaceAction(ACCOUNT_A, staleWorkspace(), 0, false);
    expect(stale).toEqual({ ok: false, error: 'workspace_deleted' });
  });
});
