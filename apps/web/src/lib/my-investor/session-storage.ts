/**
 * Guest keys stay in their existing Investor formats.
 * Signed-in copies live on `{guestKey}:user:{uuid}`.
 * Guest owner labels live on `{guestKey}:owner` and are written only after the
 * identity check finishes, so existing unlabelled research stays unlabelled.
 */

import {
  SAVED_FIRMS_GUEST_KEY,
  SAVED_FIRMS_OWNER_KEY,
  SAVED_MAX,
  accountDeletedKey,
  accountGenerationKey,
  accountUpdatedAtKey,
  parseSavedFirms,
  type MyInvestorState,
  type SavedFirm,
} from '@/lib/my-investor/types';
import { workspaceGeneration } from '@/lib/my-investor/workspace-tombstone';
import {
  accountSavedFirmsKey,
  activeAccountPartition,
  isOpaqueAccountId,
} from '@/lib/my-investor/device-partition';
import { identityCheckFinished, normalizePlanOwner } from '@/lib/my-investor/plan-owner';
import { identityWritesHeld, readPendingSavedFirms } from '@/lib/my-investor/pending-writes';

function isBrowser(): boolean {
  return typeof window !== 'undefined' || typeof localStorage !== 'undefined';
}

function store(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function readGuestOwner(): string | undefined {
  const local = store();
  if (!local) return undefined;
  try {
    return normalizePlanOwner(local.getItem(SAVED_FIRMS_OWNER_KEY));
  } catch {
    return undefined;
  }
}

export function stampGuestOwner(): void {
  if (!store() || activeAccountPartition() || !identityCheckFinished()) return;
  try {
    store()!.setItem(SAVED_FIRMS_OWNER_KEY, 'guest');
  } catch {
    // Guest research stays readable even if the owner label cannot be stored.
  }
}

export function clearGuestOwnerLabels(): void {
  const local = store();
  if (!local) return;
  try {
    local.removeItem(SAVED_FIRMS_OWNER_KEY);
  } catch {
    // ignore
  }
}

function persistedGuestSavedFirms(): SavedFirm[] {
  const local = store();
  if (!local) return [];
  try {
    return parseSavedFirms(local.getItem(SAVED_FIRMS_GUEST_KEY));
  } catch {
    return [];
  }
}

export function readGuestSavedFirms(): SavedFirm[] {
  const persisted = persistedGuestSavedFirms();
  if (!identityWritesHeld()) return persisted;
  return readPendingSavedFirms() ?? persisted;
}

export function readAccountSavedFirms(accountId: string): SavedFirm[] {
  const local = store();
  if (!local || !isOpaqueAccountId(accountId)) return [];
  try {
    return parseSavedFirms(local.getItem(accountSavedFirmsKey(accountId)));
  } catch {
    return [];
  }
}

export function writeGuestSavedFirms(rows: SavedFirm[]): boolean {
  const local = store();
  if (!local) return false;
  if (identityWritesHeld()) return false;
  try {
    local.setItem(SAVED_FIRMS_GUEST_KEY, JSON.stringify(rows.slice(0, SAVED_MAX)));
    stampGuestOwner();
    return true;
  } catch {
    return false;
  }
}

export function readAccountUpdatedAt(accountId: string): string {
  const local = store();
  if (!local || !isOpaqueAccountId(accountId)) return '';
  try {
    return local.getItem(accountUpdatedAtKey(accountId)) ?? '';
  } catch {
    return '';
  }
}

export function writeAccountUpdatedAt(accountId: string, updatedAt: string): boolean {
  const local = store();
  if (!local || !isOpaqueAccountId(accountId) || !updatedAt) return false;
  try {
    local.setItem(accountUpdatedAtKey(accountId), updatedAt);
    return true;
  } catch {
    return false;
  }
}

export function readAccountGeneration(accountId: string): number {
  const local = store();
  if (!local || !isOpaqueAccountId(accountId)) return 0;
  try {
    return workspaceGeneration({ generation: Number(local.getItem(accountGenerationKey(accountId))) });
  } catch {
    return 0;
  }
}

export function writeAccountGeneration(accountId: string, generation: number): boolean {
  const local = store();
  if (!local || !isOpaqueAccountId(accountId)) return false;
  try {
    local.setItem(accountGenerationKey(accountId), String(workspaceGeneration({ generation })));
    return true;
  } catch {
    return false;
  }
}

export function readAccountDeleted(accountId: string): boolean {
  const local = store();
  if (!local || !isOpaqueAccountId(accountId)) return false;
  try {
    return local.getItem(accountDeletedKey(accountId)) === '1';
  } catch {
    return false;
  }
}

export function writeAccountDeleted(accountId: string, deleted: boolean): boolean {
  const local = store();
  if (!local || !isOpaqueAccountId(accountId)) return false;
  try {
    if (deleted) local.setItem(accountDeletedKey(accountId), '1');
    else local.removeItem(accountDeletedKey(accountId));
    return true;
  } catch {
    return false;
  }
}

export function writeAccountSavedFirms(accountId: string, rows: SavedFirm[]): boolean {
  const local = store();
  if (!local || !isOpaqueAccountId(accountId)) return false;
  try {
    local.setItem(accountSavedFirmsKey(accountId), JSON.stringify(rows.slice(0, SAVED_MAX)));
    return true;
  } catch {
    return false;
  }
}

export function readGuestState(): MyInvestorState {
  return {
    version: 1,
    savedFirms: readGuestSavedFirms(),
    owner: readGuestOwner(),
    updatedAt: '',
  };
}

/** Claim reads the persisted guest keys, even while a pending overlay is held. */
export function readPersistedGuestState(): MyInvestorState {
  return {
    version: 1,
    savedFirms: parseSavedFirms(store()?.getItem(SAVED_FIRMS_GUEST_KEY) ?? null),
    owner: readGuestOwner(),
    updatedAt: '',
  };
}

export function readAccountState(accountId: string): MyInvestorState {
  return {
    version: 1,
    savedFirms: readAccountSavedFirms(accountId),
    owner: accountId,
    updatedAt: readAccountUpdatedAt(accountId),
    generation: readAccountGeneration(accountId),
  };
}

export function writeAccountState(accountId: string, state: MyInvestorState): boolean {
  const firmsOk = writeAccountSavedFirms(accountId, state.savedFirms);
  const stampOk = state.updatedAt ? writeAccountUpdatedAt(accountId, state.updatedAt) : true;
  const generationOk =
    state.generation == null ? true : writeAccountGeneration(accountId, state.generation);
  return firmsOk && stampOk && generationOk;
}

export function removeGuestResearch(): void {
  const local = store();
  if (!local) return;
  try {
    local.removeItem(SAVED_FIRMS_GUEST_KEY);
    clearGuestOwnerLabels();
  } catch {
    // The account copy is already recorded. A later claim can remove the guest key.
  }
}

export function isGuestStateEmpty(state: MyInvestorState): boolean {
  return state.savedFirms.length === 0;
}

export { isBrowser };
