/**
 * Signed-in research workspace sync.
 * Guest: device localStorage only.
 * Signed-in: user-scoped local cache + optional Supabase workspace blob.
 * Cloud table may be absent — fail soft.
 * Last-writer-wins uses persisted account updatedAt values. Reads never stamp now.
 */

import {
  cloudAuthRejected,
  cloudRpcAbsent,
  cloudTableAbsent,
  workspaceEligibleForCloud,
} from '@/lib/my-investor/account-upload';
import { activeAccountPartition, isOpaqueAccountId } from '@/lib/my-investor/device-partition';
import { bumpAccountEpoch, readAccountEpoch } from '@/lib/my-investor/plan-owner';
import {
  getMyInvestorStorageUserId,
  getStateMaxUpdatedAt,
  isMyInvestorStateEmpty,
  loadState,
  replaceStateFromRemote,
  wipeAccountWorkspaceAfterTombstone,
} from '@/lib/my-investor/storage';
import { parseSavedFirms, WORKSPACE_TABLE, type MyInvestorState } from '@/lib/my-investor/types';
import {
  workspaceRowDeleted,
  workspaceRowGeneration,
} from '@/lib/my-investor/workspace-tombstone';
import { readAccountDeleted, readAccountGeneration, writeAccountGeneration } from '@/lib/my-investor/session-storage';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import { upsertInvestorWorkspaceAction } from '@/actions/account';
import {
  beginInvestorDelete,
  clearCloudPushRestoreFlag,
  cloudPushesBlocked,
  finishInvestorDeleteAttempt,
  resetCloudPushGate,
  blockCloudPushesUntilEdit,
} from '@/lib/my-investor/cloud-push-gate';

export type SyncPullResult =
  | 'applied_remote'
  | 'kept_local'
  | 'pushed_local'
  | 'empty'
  | 'skipped'
  | 'setup_missing'
  | 'unauthorized'
  | 'error';

export type SyncPushResult = 'ok' | 'skipped' | 'unauthorized' | 'error';

type AuthRejectedHandler = (userId: string) => void;
type SyncResultHandler = (result: SyncPushResult) => void;

let authRejectedHandler: AuthRejectedHandler | null = null;
let syncResultHandler: SyncResultHandler | null = null;
const syncResultListeners = new Set<SyncResultHandler>();

export function registerMyInvestorAuthRejected(handler: AuthRejectedHandler | null): void {
  authRejectedHandler = handler;
}

export function registerMyInvestorSyncResult(handler: SyncResultHandler | null): void {
  syncResultHandler = handler;
}

export function subscribeMyInvestorSyncResult(handler: SyncResultHandler): () => void {
  syncResultListeners.add(handler);
  return () => {
    syncResultListeners.delete(handler);
  };
}

function notifyAuthRejected(userId: string): void {
  authRejectedHandler?.(userId);
}

function notifySyncResult(result: SyncPushResult): void {
  syncResultHandler?.(result);
  for (const listener of syncResultListeners) listener(result);
}

/** Wait for the cloud write that follows a signed-in save or removal. */
export function waitForMyInvestorCloudWrite(timeoutMs = 8000): Promise<SyncPushResult> {
  if (!isOpaqueAccountId(getMyInvestorStorageUserId()) || cloudPushesBlocked()) {
    return Promise.resolve('skipped');
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      stop();
      resolve('error');
    }, timeoutMs);
    const stop = subscribeMyInvestorSyncResult((result) => {
      clearTimeout(timer);
      stop();
      resolve(result);
    });
  });
}

function asWorkspacePayload(raw: unknown): MyInvestorState | null {
  if (!raw || typeof raw !== 'object') return null;
  const state = raw as MyInvestorState;
  if (!Array.isArray(state.savedFirms)) return null;
  return {
    version: 1,
    savedFirms: parseSavedFirms(JSON.stringify(state.savedFirms)),
    owner: state.owner,
    updatedAt: typeof state.updatedAt === 'string' ? state.updatedAt : '',
    generation: workspaceRowGeneration({ payload: raw }),
  };
}

function syncFlightStillApplies(expectedUserId: string, epoch: string): boolean {
  return (
    getMyInvestorStorageUserId() === expectedUserId &&
    activeAccountPartition() === expectedUserId &&
    readAccountEpoch() === epoch
  );
}

function cloudUnavailable(error: { message?: string; code?: string } | null | undefined): boolean {
  return cloudTableAbsent(error) || cloudRpcAbsent(error);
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
      .select('payload, client_updated_at, deleted_at, deletion_generation')
      .eq('user_id', expectedUserId)
      .maybeSingle();

    if (!syncFlightStillApplies(expectedUserId, epoch)) return 'skipped';

    if (error) {
      if (cloudUnavailable(error)) return 'setup_missing';
      if (cloudAuthRejected(error)) {
        notifyAuthRejected(expectedUserId);
        return 'unauthorized';
      }
      return 'error';
    }

    if (workspaceRowDeleted(data)) {
      wipeAccountWorkspaceAfterTombstone(expectedUserId, workspaceRowGeneration(data));
      blockMyInvestorCloudPushes();
      return 'empty';
    }

    const local = loadState();
    const localTs = getStateMaxUpdatedAt(local);
    const remotePayload = data ? asWorkspacePayload(data.payload) : null;
    const remoteTs = typeof data?.client_updated_at === 'string' ? data.client_updated_at : '';
    if (data) writeAccountGeneration(expectedUserId, workspaceRowGeneration(data));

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

    if (!isMyInvestorStateEmpty(local) && (!localTs || !remotePayload || localTs > remoteTs)) {
      if (!workspaceEligibleForCloud(local.owner, expectedUserId)) return 'kept_local';
      const push = await pushMyInvestorWorkspace(expectedUserId, local, epoch);
      if (push === 'unauthorized') return 'unauthorized';
      if (push === 'ok') return 'pushed_local';
      if (push === 'skipped') return 'skipped';
      return 'error';
    }

    if (isMyInvestorStateEmpty(local) && !remotePayload) return 'empty';
    return 'kept_local';
  } catch {
    return 'error';
  }
}

async function runMyInvestorWorkspacePush(
  userId: string,
  state: MyInvestorState | undefined,
  epoch: string,
): Promise<SyncPushResult> {
  if (!isOpaqueAccountId(userId)) return 'skipped';
  if (cloudPushesBlocked() || !syncFlightStillApplies(userId, epoch)) return 'skipped';
  if (readAccountDeleted(userId)) return 'skipped';

  const payload = state ?? loadState();
  if (!workspaceEligibleForCloud(payload.owner, userId)) return 'skipped';
  if (payload.owner && payload.owner !== userId) return 'skipped';
  if (!getStateMaxUpdatedAt(payload) && payload.savedFirms.length === 0) return 'skipped';

  const seenGeneration = readAccountGeneration(userId);
  try {
    const result = await upsertInvestorWorkspaceAction(userId, payload, seenGeneration, false);

    if (cloudPushesBlocked() || !syncFlightStillApplies(userId, epoch)) return 'skipped';
    if (!result.ok) {
      if (result.error === 'workspace_deleted') return 'skipped';
      if (result.error === 'Sign in required') {
        notifyAuthRejected(userId);
        return 'unauthorized';
      }
      return 'error';
    }
    writeAccountGeneration(userId, result.generation);
    clearCloudPushRestoreFlag();
    return 'ok';
  } catch {
    return 'error';
  }
}

export async function pushMyInvestorWorkspace(
  userId: string,
  state?: MyInvestorState,
  epoch: string = readAccountEpoch(),
): Promise<SyncPushResult> {
  const run = runMyInvestorWorkspacePush(userId, state, epoch);
  inFlightPushes.add(run);
  try {
    return await run;
  } finally {
    inFlightPushes.delete(run);
  }
}

let pushTimer: ReturnType<typeof setTimeout> | null = null;
const inFlightPushes = new Set<Promise<SyncPushResult>>();

export function cancelMyInvestorCloudPush(): void {
  if (!pushTimer) return;
  clearTimeout(pushTimer);
  pushTimer = null;
}

export function blockMyInvestorCloudPushes(): void {
  blockCloudPushesUntilEdit();
  cancelMyInvestorCloudPush();
}

export function myInvestorCloudPushesBlocked(): boolean {
  return cloudPushesBlocked();
}

export function resetMyInvestorCloudPushGate(): void {
  resetCloudPushGate();
  cancelMyInvestorCloudPush();
}

export async function awaitInFlightMyInvestorCloudPushes(): Promise<void> {
  while (inFlightPushes.size > 0) {
    await Promise.allSettled([...inFlightPushes]);
  }
}

export function inFlightMyInvestorCloudPushCount(): number {
  return inFlightPushes.size;
}

/** Cancel queued pushes, block new ones, bump the epoch, then wait for every upsert already sent. */
export async function prepareInvestorAccountDelete(): Promise<void> {
  beginInvestorDelete();
  cancelMyInvestorCloudPush();
  bumpAccountEpoch();
  await awaitInFlightMyInvestorCloudPushes();
}

export function finishInvestorAccountDeleteAttempt(): void {
  finishInvestorDeleteAttempt();
}

export function scheduleMyInvestorCloudPush(userId: string, state: MyInvestorState): void {
  if (!userId || cloudPushesBlocked() || readAccountDeleted(userId)) return;
  const expectedUserId = userId;
  const epoch = readAccountEpoch();
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (cloudPushesBlocked() || !syncFlightStillApplies(expectedUserId, epoch)) return;
    void pushMyInvestorWorkspace(expectedUserId, state, epoch).then((result) => {
      notifySyncResult(result);
    });
  }, 800);
}
