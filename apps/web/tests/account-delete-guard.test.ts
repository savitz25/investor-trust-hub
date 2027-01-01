import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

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
};

function serverNow(): string {
  return '2027-01-01T15:00:00.000Z';
}

vi.mock('@/lib/supabase/server', () => ({
  createClientIfConfigured: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: ACCOUNT_A } } }),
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

vi.mock('@/lib/my-investor/account-plan-release.server', () => ({
  markAccountPlanRelease: async () => undefined,
}));

describe('workspace delete guard', () => {
  beforeEach(() => {
    cloud.row = {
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

    const stale = await upsertInvestorWorkspaceAction(
      ACCOUNT_A,
      {
        version: 1,
        savedFirms: [
          {
            slug: 'sec-crd-106176',
            name: 'Weinberger Asset Management',
            crd: '106176',
            kind: 'official_firm',
            profilePath: '/firm/sec-crd-106176',
            savedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        owner: ACCOUNT_A,
        updatedAt: '2026-06-01T00:00:00.000Z',
      },
      0,
      false,
    );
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
      {
        version: 1,
        savedFirms: [
          {
            slug: 'sec-crd-106176',
            name: 'Weinberger Asset Management',
            crd: '106176',
            kind: 'official_firm',
            profilePath: '/firm/sec-crd-106176',
            savedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        owner: ACCOUNT_A,
        updatedAt: '2026-06-01T00:00:00.000Z',
      },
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
});
