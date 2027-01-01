/**
 * Signed-in research workspace sync.
 * Guest: device localStorage only.
 * Signed-in: user-scoped local cache + optional Supabase workspace blob.
 * Cloud table may be absent — fail soft.
 * Last-writer-wins uses persisted account updatedAt values. Reads never stamp now.
 */

import { cloudTableAbsent, workspaceEligibleForCloud } from '@/lib/my-investor/account-upload';
import { activeAccountPartition, isOpaqueAccountId } from '@/lib/my-investor/device-partition';
import { readAccountEpoch } from '@/lib/my-investor/plan-owner';
import {
  getMyInvestorStorageUserId,
  getStateMaxUpdatedAt,
  isMyInvestorStateEmpty,
  loadState,
  replaceStateFromRemote,
} from '@/lib/my-investor/storage';
import { parseSavedFirms, WORKSPACE_TABLE, type MyInvestorState } from '@/lib/my-investor/types';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';

export type SyncPullResult =
  | 'applied_remote'
  | 'kept_local'
  | 'pushed_local'
  | 'empty'
  | 'skipped'
  | 'error';

export type SyncPushResult = 'ok' | 'skipped' | 'error';

function asWorkspacePayload(raw: unknown): MyInvestorState | null {
  if (!raw || typeof raw !== 'object') return null;
  const state = raw as MyInvestorState;
  if (!Array.isArray(state.savedFirms)) return null;
  return {
    version: 1,
    savedFirms: parseSavedFirms(JSON.stringify(state.savedFirms)),
    owner: state.owner,
    updatedAt: typeof state.updatedAt === 'string' ? state.updatedAt : '',
  };
}

function syncFlightStillApplies(expectedUserId: string, epoch: string): boolean {
  return (
    getMyInvestorStorageUserId() === expectedUserId &&
    activeAccountPartition() === expectedUserId &&
    readAccountEpoch() === epoch
  );
}

export async function pullMyInvestorWorkspace(userId: string): Promise<SyncPullResult> {
  if (!isOpaqueAccountId(userId)) return 'skipped';
  if (getMyInvestorStorageUserId() !== userId) return 'skipped';

  const expectedUserId = userId;
  const epoch = readAccountEpoch();

  const supabase = createBrowserSupabaseClient();
  if (!supabase) return 'skipped';

  try {
    const { data, error } = await supabase
      .from(WORKSPACE_TABLE)
      .select('payload, client_updated_at')
      .eq('user_id', expectedUserId)
      .maybeSingle();

    if (!syncFlightStillApplies(expectedUserId, epoch)) return 'skipped';

    if (error) {
      if (cloudTableAbsent(error)) return 'skipped';
      return 'error';
    }

    const local = loadState();
    const localTs = getStateMaxUpdatedAt(local);
    const remotePayload = data ? asWorkspacePayload(data.payload) : null;
    const remoteTs = typeof data?.client_updated_at === 'string' ? data.client_updated_at : '';

    if (remotePayload?.owner && remotePayload.owner !== expectedUserId) return 'skipped';

    if (remotePayload && remoteTs && (!localTs || remoteTs > localTs)) {
      const ok = replaceStateFromRemote(
        { ...remotePayload, updatedAt: remotePayload.updatedAt || remoteTs },
        remoteTs,
        expectedUserId,
      );
      return ok ? 'applied_remote' : 'skipped';
    }

    if (isMyInvestorStateEmpty(local) && remotePayload) {
      const ok = replaceStateFromRemote(
        { ...remotePayload, updatedAt: remotePayload.updatedAt || remoteTs },
        remoteTs || remotePayload.updatedAt,
        expectedUserId,
      );
      return ok ? 'applied_remote' : 'skipped';
    }

    if (!isMyInvestorStateEmpty(local) && localTs && (!remotePayload || localTs > remoteTs)) {
      if (!workspaceEligibleForCloud(local.owner, expectedUserId)) return 'kept_local';
      const push = await pushMyInvestorWorkspace(expectedUserId, local, epoch);
      return push === 'ok' ? 'pushed_local' : push === 'skipped' ? 'kept_local' : 'error';
    }

    if (isMyInvestorStateEmpty(local) && !remotePayload) return 'empty';
    return 'kept_local';
  } catch {
    return 'error';
  }
}

export async function pushMyInvestorWorkspace(
  userId: string,
  state?: MyInvestorState,
  epoch: string = readAccountEpoch(),
): Promise<SyncPushResult> {
  if (!isOpaqueAccountId(userId)) return 'skipped';
  if (!syncFlightStillApplies(userId, epoch)) return 'skipped';

  const supabase = createBrowserSupabaseClient();
  if (!supabase) return 'skipped';

  const payload = state ?? loadState();
  if (!workspaceEligibleForCloud(payload.owner, userId)) return 'skipped';
  if (payload.owner && payload.owner !== userId) return 'skipped';
  const clientUpdatedAt = getStateMaxUpdatedAt(payload);
  if (!clientUpdatedAt) return 'skipped';

  try {
    const { error } = await supabase.from(WORKSPACE_TABLE).upsert(
      {
        user_id: userId,
        payload,
        client_updated_at: clientUpdatedAt,
        updated_at: clientUpdatedAt,
      },
      { onConflict: 'user_id' },
    );

    if (!syncFlightStillApplies(userId, epoch)) return 'skipped';

    if (error) {
      if (cloudTableAbsent(error)) return 'skipped';
      return 'error';
    }
    return 'ok';
  } catch {
    return 'error';
  }
}

let pushTimer: ReturnType<typeof setTimeout> | null = null;

export function cancelMyInvestorCloudPush(): void {
  if (!pushTimer) return;
  clearTimeout(pushTimer);
  pushTimer = null;
}

export function scheduleMyInvestorCloudPush(userId: string, state: MyInvestorState): void {
  if (!userId) return;
  const expectedUserId = userId;
  const epoch = readAccountEpoch();
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (!syncFlightStillApplies(expectedUserId, epoch)) return;
    void pushMyInvestorWorkspace(expectedUserId, state, epoch);
  }, 800);
}
