import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { makeWorkspaceTombstone, workspaceWriteAllowed } from '@/lib/my-investor/workspace-tombstone';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';

const cloud = {
  payload: null as null | Record<string, unknown>,
  upserts: 0,
};

vi.mock('@/lib/supabase/server', () => ({
  createClientIfConfigured: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: ACCOUNT_A } } }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: cloud.payload ? { payload: cloud.payload, user_id: ACCOUNT_A } : null,
            error: null,
          }),
        }),
      }),
      upsert: async (row: { payload: Record<string, unknown> }) => {
        cloud.upserts += 1;
        cloud.payload = row.payload;
        return { error: null };
      },
    }),
  }),
}));

vi.mock('@/lib/my-investor/account-plan-release.server', () => ({
  markAccountPlanRelease: async () => undefined,
}));

describe('workspace delete guard', () => {
  beforeEach(() => {
    cloud.payload = null;
    cloud.upserts = 0;
  });

  it('rejects a post-delete upsert from another tab or device', async () => {
    const { deleteInvestorAccountAction, upsertInvestorWorkspaceAction } = await import(
      '@/actions/account'
    );
    cloud.payload = {
      version: 1,
      savedFirms: [{ slug: 'sec-crd-106176' }],
      owner: ACCOUNT_A,
      updatedAt: '2026-06-01T00:00:00.000Z',
      generation: 0,
    };
    const deleted = await deleteInvestorAccountAction(ACCOUNT_A);
    expect(deleted.ok).toBe(true);
    expect(cloud.payload).toMatchObject({ deleted: true, generation: 1 });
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
        generation: 0,
      },
      '2026-06-01T00:00:00.000Z',
    );
    expect(stale).toEqual({ ok: false, error: 'workspace_deleted' });
    expect(cloud.payload).toMatchObject({ deleted: true, generation: 1 });
    expect(workspaceWriteAllowed(cloud.payload, { generation: 0 })).toBe(false);
    expect(
      workspaceWriteAllowed(
        makeWorkspaceTombstone(ACCOUNT_A, { generation: 0 }, '2026-06-02T00:00:00.000Z'),
        { generation: 2 },
      ),
    ).toBe(true);
  });
});
