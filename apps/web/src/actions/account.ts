'use server';

import { markAccountPlanRelease } from '@/lib/my-investor/account-plan-release.server';
import { countsFromWorkspace, type InvestorAccountCounts } from '@/lib/my-investor/account-activity';
import {
  assertCallerId,
  callerOwnedRows,
  firstExportReadError,
} from '@/lib/my-investor/account-data';
import {
  cloudDeleteRejected,
  cloudRpcAbsent,
  cloudTableAbsent,
  cloudWriteDecision,
} from '@/lib/my-investor/account-upload';
import { WORKSPACE_TABLE, type MyInvestorState } from '@/lib/my-investor/types';
import { workspaceRowDeleted } from '@/lib/my-investor/workspace-tombstone';
import { createAdminClient } from '@/lib/supabase/admin';
import { isSupabaseAdminConfigured } from '@/lib/supabase/config';
import { createClientIfConfigured } from '@/lib/supabase/server';
import {
  deleteLinkedConsumerAccount,
  type LinkedDeletionAdmin,
} from '@/lib/my-investor/linking/linked-account-deletion';

type Denied = {
  ok: false;
  error:
    | 'Sign in required'
    | 'account_mismatch'
    | 'export_read_failed'
    | 'delete_failed'
    | 'delete_partial'
    | 'service_role_unconfigured'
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

/**
 * Create and prove the service-role client before any deletion write.
 * A missing or rejected key fails closed and leaves the workspace untouched.
 */
async function validatedDeletionAdmin(
  userId: string,
): Promise<LinkedDeletionAdmin | null> {
  if (!isSupabaseAdminConfigured()) return null;
  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch {
    return null;
  }
  const probe = await admin.auth.admin.getUserById(userId);
  if (probe.error || !probe.data.user || probe.data.user.id !== userId) return null;
  return admin as unknown as LinkedDeletionAdmin;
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
    .select('user_id, payload, client_updated_at, updated_at, created_at, deleted_at, deletion_generation')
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
    workspace: workspace && workspaceRowDeleted(workspace) ? null : workspace,
  };
}

export async function upsertInvestorWorkspaceAction(
  expectedAccountId: string,
  payload: MyInvestorState,
  seenGeneration: number,
  recreate = false,
): Promise<{ ok: true; generation: number } | Denied> {
  const session = await boundSession(expectedAccountId);
  if (!session.ok) return session;
  const supabase = await createClientIfConfigured();
  if (!supabase) return { ok: false, error: 'Sign in required' };
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user?.id || userData.user.id !== session.userId) {
    return { ok: false, error: 'Sign in required' };
  }

  const written = recreate
    ? await supabase.rpc('investor_recreate_workspace', {
        p_payload: payload,
        p_expected_generation: seenGeneration,
      })
    : await supabase.rpc('investor_save_workspace', {
        p_payload: payload,
        p_expected_generation: seenGeneration,
      });
  if (written.error) {
    if (cloudDeleteRejected(written.error)) return { ok: false, error: 'workspace_deleted' };
    if (cloudTableAbsent(written.error) || cloudRpcAbsent(written.error)) {
      return { ok: false, error: 'upsert_failed' };
    }
    return { ok: false, error: 'upsert_failed' };
  }
  const generation = typeof written.data === 'number' ? written.data : seenGeneration;
  return { ok: true, generation };
}

export async function recreateInvestorWorkspaceAction(
  expectedAccountId: string,
  payload: MyInvestorState,
  seenGeneration: number,
): Promise<{ ok: true; generation: number } | Denied> {
  return upsertInvestorWorkspaceAction(expectedAccountId, payload, seenGeneration, true);
}

export async function deleteInvestorAccountAction(
  expectedAccountId?: string | null,
): Promise<{ ok: true; cloud: 'absent' | 'present'; generation?: number } | Denied> {
  const session = await boundSession(expectedAccountId);
  if (!session.ok) return session;
  const supabase = await createClientIfConfigured();
  if (!supabase) return { ok: false, error: 'Sign in required' };

  // Saved-row FKs on auth.users cascade. The specialist-identity FK does not:
  // consumer_identity_links.investor_user_id is ON DELETE RESTRICT and must stay
  // that way. The service-role client is created and validated before any
  // workspace or identity write. investor_delete_workspace then records the
  // deletion generation. deleteLinkedConsumerAccount tombstones the link before
  // the auth user delete. The workspace tombstone stays until that cascade.
  // SQL drafts database/drafts/investor-ask-linking-*-NOT-APPLIED.sql must be
  // applied before this change is used against a database. This file does not
  // apply them.
  const admin = await validatedDeletionAdmin(session.userId);
  if (!admin) return { ok: false, error: 'service_role_unconfigured' };

  const marked = await supabase.rpc('investor_delete_workspace');
  const workspaceAbsent = Boolean(
    marked.error && (cloudTableAbsent(marked.error) || cloudRpcAbsent(marked.error)),
  );
  if (marked.error && !workspaceAbsent) {
    return { ok: false, error: 'delete_failed' };
  }

  const deletedAt = new Date().toISOString();
  try {
    await deleteLinkedConsumerAccount(admin, session.userId, deletedAt);
  } catch {
    return { ok: false, error: workspaceAbsent ? 'delete_failed' : 'delete_partial' };
  }
  await supabase.auth.signOut();
  await markAccountPlanRelease();
  const generation = typeof marked.data === 'number' ? marked.data : undefined;
  return { ok: true, cloud: workspaceAbsent ? 'absent' : 'present', generation };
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
    .select('payload, user_id, deleted_at, deletion_generation')
    .eq('user_id', session.userId)
    .maybeSingle();

  if (read.error) {
    if (cloudTableAbsent(read.error)) return { ok: true, cloud: 'absent', counts: null };
    return { ok: true, cloud: 'present', counts: null };
  }
  const rows = callerOwnedRows(read.data ? [read.data] : [], session.userId);
  const row = rows[0] ?? null;
  if (workspaceRowDeleted(row)) {
    return { ok: true, cloud: 'present', counts: { savedFirms: 0 } };
  }
  return { ok: true, cloud: 'present', counts: countsFromWorkspace(row?.payload ?? null) };
}
