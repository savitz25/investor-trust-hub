'use server';

import { markAccountPlanRelease } from '@/lib/my-investor/account-plan-release.server';
import { countsFromWorkspace, type InvestorAccountCounts } from '@/lib/my-investor/account-activity';
import {
  assertCallerId,
  callerOwnedRows,
  firstExportReadError,
} from '@/lib/my-investor/account-data';
import { cloudTableAbsent, cloudWriteDecision } from '@/lib/my-investor/account-upload';
import { WORKSPACE_TABLE, type MyInvestorState } from '@/lib/my-investor/types';
import {
  isWorkspaceTombstone,
  makeWorkspaceTombstone,
  workspaceWriteAllowed,
} from '@/lib/my-investor/workspace-tombstone';
import { createClientIfConfigured } from '@/lib/supabase/server';

type Denied = {
  ok: false;
  error:
    | 'Sign in required'
    | 'account_mismatch'
    | 'export_read_failed'
    | 'delete_failed'
    | 'workspace_deleted'
    | 'upsert_failed';
};

async function boundSession(
  expectedAccountId?: string | null,
): Promise<{ ok: true; userId: string } | Denied> {
  const supabase = await createClientIfConfigured();
  if (!supabase) return { ok: false, error: 'Sign in required' };
  const { data } = await supabase.auth.getUser();
  let userId: string;
  try {
    userId = assertCallerId(data.user?.id ?? '');
  } catch {
    return { ok: false, error: 'Sign in required' };
  }
  const bound = cloudWriteDecision(userId, expectedAccountId);
  if (!bound.ok) {
    return {
      ok: false,
      error: bound.error === 'account_mismatch' ? 'account_mismatch' : 'Sign in required',
    };
  }
  return { ok: true, userId };
}

export async function exportInvestorAccountAction(
  expectedAccountId?: string | null,
): Promise<
  { ok: true; cloud: 'absent' | 'present'; exportedAt: string; workspace: unknown } | Denied
> {
  const session = await boundSession(expectedAccountId);
  if (!session.ok) return session;
  const supabase = await createClientIfConfigured();
  if (!supabase) return { ok: false, error: 'Sign in required' };

  const read = await supabase
    .from(WORKSPACE_TABLE)
    .select('*')
    .eq('user_id', session.userId)
    .maybeSingle();

  if (read.error) {
    if (cloudTableAbsent(read.error)) {
      return { ok: true, cloud: 'absent', exportedAt: new Date().toISOString(), workspace: null };
    }
    if (firstExportReadError([{ label: 'workspace', error: read.error }])) {
      return { ok: false, error: 'export_read_failed' };
    }
  }

  const rows = callerOwnedRows(read.data ? [read.data] : [], session.userId);
  const workspace = rows[0] ?? null;
  return {
    ok: true,
    cloud: 'present',
    exportedAt: new Date().toISOString(),
    workspace: workspace && isWorkspaceTombstone(workspace.payload) ? null : workspace,
  };
}

export async function upsertInvestorWorkspaceAction(
  expectedAccountId: string,
  payload: MyInvestorState,
  clientUpdatedAt: string,
): Promise<{ ok: true } | Denied> {
  const session = await boundSession(expectedAccountId);
  if (!session.ok) return session;
  const supabase = await createClientIfConfigured();
  if (!supabase) return { ok: false, error: 'Sign in required' };
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user?.id || userData.user.id !== session.userId) {
    return { ok: false, error: 'Sign in required' };
  }

  const current = await supabase
    .from(WORKSPACE_TABLE)
    .select('payload, user_id')
    .eq('user_id', session.userId)
    .maybeSingle();
  if (current.error) {
    return { ok: false, error: 'upsert_failed' };
  }
  if (!workspaceWriteAllowed(current.data?.payload, payload)) {
    return { ok: false, error: 'workspace_deleted' };
  }

  const written = await supabase.from(WORKSPACE_TABLE).upsert(
    {
      user_id: session.userId,
      payload,
      client_updated_at: clientUpdatedAt,
      updated_at: clientUpdatedAt,
    },
    { onConflict: 'user_id' },
  );
  if (written.error) {
    if (cloudTableAbsent(written.error)) return { ok: false, error: 'upsert_failed' };
    return { ok: false, error: 'upsert_failed' };
  }
  return { ok: true };
}

export async function deleteInvestorAccountAction(
  expectedAccountId?: string | null,
): Promise<{ ok: true; cloud: 'absent' | 'present' } | Denied> {
  const session = await boundSession(expectedAccountId);
  if (!session.ok) return session;
  const supabase = await createClientIfConfigured();
  if (!supabase) return { ok: false, error: 'Sign in required' };

  const current = await supabase
    .from(WORKSPACE_TABLE)
    .select('payload')
    .eq('user_id', session.userId)
    .maybeSingle();
  if (current.error && !cloudTableAbsent(current.error)) {
    return { ok: false, error: 'delete_failed' };
  }
  if (current.error && cloudTableAbsent(current.error)) {
    await markAccountPlanRelease();
    return { ok: true, cloud: 'absent' };
  }

  const deletedAt = new Date().toISOString();
  const tombstone = makeWorkspaceTombstone(session.userId, current.data?.payload, deletedAt);
  const marked = await supabase.from(WORKSPACE_TABLE).upsert(
    {
      user_id: session.userId,
      payload: tombstone,
      client_updated_at: deletedAt,
      updated_at: deletedAt,
    },
    { onConflict: 'user_id' },
  );
  if (marked.error && !cloudTableAbsent(marked.error)) {
    return { ok: false, error: 'delete_failed' };
  }
  await markAccountPlanRelease();
  return { ok: true, cloud: marked.error ? 'absent' : 'present' };
}

export async function investorAccountActivityAction(
  expectedAccountId?: string | null,
): Promise<{ ok: true; cloud: 'absent' | 'present'; counts: InvestorAccountCounts | null } | Denied> {
  const session = await boundSession(expectedAccountId);
  if (!session.ok) return session;
  const supabase = await createClientIfConfigured();
  if (!supabase) return { ok: false, error: 'Sign in required' };

  const read = await supabase
    .from(WORKSPACE_TABLE)
    .select('payload, user_id')
    .eq('user_id', session.userId)
    .maybeSingle();

  if (read.error) {
    if (cloudTableAbsent(read.error)) return { ok: true, cloud: 'absent', counts: null };
    return { ok: true, cloud: 'present', counts: null };
  }
  const rows = callerOwnedRows(read.data ? [read.data] : [], session.userId);
  const payload = rows[0]?.payload ?? null;
  if (isWorkspaceTombstone(payload)) {
    return { ok: true, cloud: 'present', counts: { savedFirms: 0 } };
  }
  return { ok: true, cloud: 'present', counts: countsFromWorkspace(payload) };
}
