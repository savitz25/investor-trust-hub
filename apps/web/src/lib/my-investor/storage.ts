/**
 * My Investor device store. Saved firms live in this browser
 * (localStorage). One row per profile slug. Saving never creates a Watch.
 *
 * Guest research stays on ith:my-investor:saved-firms:v1.
 * Signed-in research stays on ith:my-investor:saved-firms:v1:user:{uuid}.
 * While auth is pending, writes are held and never land on the guest key.
 * Account updatedAt is stored separately and is never stamped on read.
 */

import { workspaceEligibleForCloud } from '@/lib/my-investor/account-upload';
import { allowCloudPushesAfterEdit } from '@/lib/my-investor/cloud-push-gate';
import { pushAccountOverflow } from '@/lib/my-investor/account-overflow';
import {
  accountStorageKey,
  activeAccountPartition,
  isOpaqueAccountId,
  rememberAccountPartition,
} from '@/lib/my-investor/device-partition';
import { planGuestClaim } from '@/lib/my-investor/guest-claim';
import {
  durableImportAttemptId,
  importAttemptCompleted,
  markImportAttemptCompleted,
  workspaceFingerprint,
} from '@/lib/my-investor/guest-import-plan';
import { identityWritesHeld, queuePendingSavedFirms, takePendingWrites } from '@/lib/my-investor/pending-writes';
import { normalizePlanOwner, staleAccountWrite } from '@/lib/my-investor/plan-owner';
import {
  isGuestStateEmpty,
  readAccountDeleted,
  readAccountSavedFirms,
  readAccountState,
  readGuestSavedFirms,
  readGuestState,
  readPersistedGuestState,
  removeGuestResearch,
  writeAccountDeleted,
  writeAccountGeneration,
  writeAccountSavedFirms,
  writeAccountState,
  writeAccountUpdatedAt,
  writeGuestSavedFirms,
} from '@/lib/my-investor/session-storage';
import {
  SAVED_FIRMS_GUEST_KEY,
  SAVED_FIRMS_OWNER_KEY,
  SAVED_MAX,
  accountUpdatedAtKey,
  isSavedFirmRow,
  nowIso,
  parseSavedFirms,
  type MyInvestorState,
  type SavedFirm,
  type SavedFirmKind,
} from '@/lib/my-investor/types';

export const SAVED_FIRMS_KEY = SAVED_FIRMS_GUEST_KEY;
export const STORE_EVENT = 'ith-my-investor-store';
export const MAX_SAVED_FIRMS = SAVED_MAX;

export type { SavedFirm, SavedFirmKind };

export type SaveFirmInput = {
  slug: string;
  name: string;
  crd?: string | null;
  kind: SavedFirmKind;
};

export type SaveFirmResult =
  | { ok: true; alreadySaved: boolean; row: SavedFirm }
  | { ok: false; reason: 'unavailable' | 'invalid' | 'full'; error: string };

const SLUG = /^[a-z0-9][a-z0-9-]{0,159}$/;

let activeUserId: string | null = null;

let cloudPushHandler: ((userId: string, state: MyInvestorState) => void) | null = null;

/** Guest claim stays off until getUser confirms the session. */
let guestClaimHeld = false;

export const GUEST_CLAIM_BACKUP_KEY = 'ith:my-investor:guest-claim-backup:v1';

export function holdGuestClaimUntilVerified(): void {
  guestClaimHeld = true;
}

export function allowGuestClaimAfterVerification(): void {
  guestClaimHeld = false;
}

export function guestClaimIsHeld(): boolean {
  return guestClaimHeld;
}

export function registerMyInvestorCloudPush(
  handler: ((userId: string, state: MyInvestorState) => void) | null,
): void {
  cloudPushHandler = handler;
}

export function getMyInvestorStorageUserId(): string | null {
  return activeUserId;
}

export function getMyInvestorStorageMode(): 'guest' | 'signed_in' {
  return activeUserId ? 'signed_in' : 'guest';
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' || typeof localStorage !== 'undefined';
}

function dispatchChange(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(STORE_EVENT));
}

export function isMyInvestorStateEmpty(state: MyInvestorState): boolean {
  return isGuestStateEmpty(state);
}

/** Last-writer-wins uses the persisted account timestamp. Reads never stamp now. */
export function getStateMaxUpdatedAt(state: MyInvestorState): string {
  return state.updatedAt || '';
}

function persistAccountBlob(accountId: string, state: MyInvestorState): boolean {
  if (!isBrowser()) return false;
  try {
    const owned: MyInvestorState = {
      version: 1,
      savedFirms: parseSavedFirms(JSON.stringify(state.savedFirms ?? [])),
      owner: accountId,
      updatedAt: state.updatedAt || '',
      generation: state.generation ?? readAccountState(accountId).generation ?? 0,
    };
    if (!writeAccountState(accountId, owned)) return false;
    localStorage.setItem(accountStorageKey(accountId), JSON.stringify(owned));
    return true;
  } catch {
    return false;
  }
}

function mergeSavedFirmFields(existing: SavedFirm, pending: SavedFirm): SavedFirm {
  return {
    slug: existing.slug,
    name: pending.name || existing.name,
    crd: pending.crd ?? existing.crd,
    kind: pending.kind || existing.kind,
    profilePath: pending.profilePath || existing.profilePath,
    savedAt: pending.savedAt || existing.savedAt,
  };
}

/** Union that keeps the existing order. Pending rows append. Overlapping slugs take pending fields. */
export function mergeSavedFirms(existing: readonly SavedFirm[], pending: readonly SavedFirm[]): SavedFirm[] {
  const pendingBySlug = new Map(pending.filter(isSavedFirmRow).map((row) => [row.slug, row]));
  const kept: SavedFirm[] = [];
  const seen = new Set<string>();
  for (const row of existing) {
    if (!isSavedFirmRow(row) || seen.has(row.slug)) continue;
    seen.add(row.slug);
    const edit = pendingBySlug.get(row.slug);
    kept.push(edit ? mergeSavedFirmFields(row, edit) : row);
  }
  for (const row of pending) {
    if (!isSavedFirmRow(row) || seen.has(row.slug)) continue;
    seen.add(row.slug);
    kept.push(row);
  }
  return kept.slice(0, SAVED_MAX);
}

export function flushPendingAccountWrites(accountId: string | null): void {
  const pending = takePendingWrites();
  if (!pending.savedFirms) return;
  if (accountId) {
    const current = readAccountState(accountId);
    persistAccountBlob(accountId, {
      version: 1,
      savedFirms: mergeSavedFirms(current.savedFirms, pending.savedFirms),
      owner: accountId,
      updatedAt: nowIso(),
    });
    return;
  }
  // Pending holds the full intended guest snapshot after any mutation.
  // Writing that snapshot keeps existing order and applies unsaves.
  writeGuestSavedFirms(pending.savedFirms);
}

/**
 * Claim a guest-labelled workspace into this account.
 * The account copy is written first. The guest key is removed only after that write succeeds.
 * An unlabelled blob stays on the guest key and is not copied.
 */
function backupGuestResearch(guest: MyInvestorState): void {
  if (!isBrowser()) return;
  try {
    localStorage.setItem(GUEST_CLAIM_BACKUP_KEY, JSON.stringify(guest));
  } catch {
    // The guest key remains the source of truth until the claim write succeeds.
  }
}

/** Put guest-labelled research back if a claim happened before the session was verified. */
export function restoreGuestResearchFromClaimBackup(): boolean {
  if (!isBrowser()) return false;
  try {
    const raw = localStorage.getItem(GUEST_CLAIM_BACKUP_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as MyInvestorState;
    const rows = parseSavedFirms(JSON.stringify(parsed.savedFirms ?? []));
    if (rows.length > 0) writeGuestSavedFirms(rows);
    if (parsed.owner === 'guest') {
      try {
        localStorage.setItem(SAVED_FIRMS_OWNER_KEY, 'guest');
      } catch {
        // Guest rows are restored even if the owner label cannot be rewritten.
      }
    }
    localStorage.removeItem(GUEST_CLAIM_BACKUP_KEY);
    return rows.length > 0;
  } catch {
    return false;
  }
}

export function discardGuestClaimBackup(): void {
  if (!isBrowser()) return;
  try {
    localStorage.removeItem(GUEST_CLAIM_BACKUP_KEY);
  } catch {
    // ignore
  }
}

function claimGuestWorkspace(accountId: string): boolean {
  if (!isBrowser() || guestClaimHeld) return false;
  const guest = readPersistedGuestState();
  if (guest.owner !== 'guest' || isMyInvestorStateEmpty(guest)) return false;
  backupGuestResearch(guest);
  const fingerprint = workspaceFingerprint(guest);
  if (importAttemptCompleted(accountId, fingerprint)) {
    removeGuestResearch();
    return false;
  }
  durableImportAttemptId(accountId, fingerprint, () =>
    typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : '',
  );
  const account = readAccountState(accountId);
  const merged = planGuestClaim(account, guest, accountId);
  if (!merged.claimed) return false;
  const claimed = {
    ...merged.kept,
    updatedAt: merged.kept.updatedAt || nowIso(),
  };
  const written = persistAccountBlob(accountId, claimed);
  if (!written) return false;
  if (merged.overflowSavedFirms.length > 0) {
    pushAccountOverflow(accountId, { savedFirms: merged.overflowSavedFirms });
  }
  removeGuestResearch();
  markImportAttemptCompleted(accountId, fingerprint);
  if (!readAccountDeleted(accountId)) allowCloudPushesAfterEdit();
  if (cloudPushHandler && workspaceEligibleForCloud(claimed.owner, accountId) && claimed.updatedAt) {
    cloudPushHandler(accountId, claimed);
  }
  return true;
}

/**
 * Switch storage namespace (guest ↔ signed-in).
 * Only an opaque account id selects the account keys.
 * Guest-labelled research moves into that key. Unlabelled research stays on the guest key.
 * Sign-out hides the account key and does not delete guest research.
 */
export function setMyInvestorStorageIdentity(userId: string | null): {
  mode: 'guest' | 'signed_in';
  seededFromGuest: boolean;
} {
  const trimmed = userId?.trim() || null;
  const next = isOpaqueAccountId(trimmed) ? trimmed : null;
  rememberAccountPartition(next);
  if (activeUserId === next) {
    return { mode: next ? 'signed_in' : 'guest', seededFromGuest: false };
  }

  const seededFromGuest = next ? claimGuestWorkspace(next) : false;
  activeUserId = next;
  dispatchChange();
  return { mode: next ? 'signed_in' : 'guest', seededFromGuest };
}

export function accountWorkspaceDeleted(accountId: string | null = activeUserId): boolean {
  return Boolean(accountId && readAccountDeleted(accountId));
}

/** A pulled tombstone clears this device copy. Recreation needs an explicit later action. */
export function wipeAccountWorkspaceAfterTombstone(accountId: string, generation: number): void {
  if (!isOpaqueAccountId(accountId) || !isBrowser()) return;
  writeAccountSavedFirms(accountId, []);
  writeAccountGeneration(accountId, generation);
  writeAccountDeleted(accountId, true);
  try {
    localStorage.removeItem(accountUpdatedAtKey(accountId));
    localStorage.setItem(
      accountStorageKey(accountId),
      JSON.stringify({
        version: 1,
        savedFirms: [],
        owner: accountId,
        updatedAt: '',
        generation,
      }),
    );
  } catch {
    // The partitioned keys remain the source of truth.
  }
  if (activeUserId === accountId) dispatchChange();
}

export function markAccountWorkspaceRecreated(accountId: string, generation: number): void {
  if (!isOpaqueAccountId(accountId)) return;
  writeAccountDeleted(accountId, false);
  writeAccountGeneration(accountId, generation);
}

export function replaceStateFromRemote(
  raw: MyInvestorState,
  remoteUpdatedAt: string | undefined,
  expectedUserId: string,
): boolean {
  if (!isOpaqueAccountId(expectedUserId)) return false;
  if (activeUserId !== expectedUserId) return false;
  if (activeAccountPartition() !== expectedUserId) return false;
  if (raw.owner && raw.owner !== expectedUserId) return false;
  const next: MyInvestorState = {
    version: 1,
    savedFirms: parseSavedFirms(JSON.stringify(Array.isArray(raw.savedFirms) ? raw.savedFirms : [])),
    owner: expectedUserId,
    updatedAt: remoteUpdatedAt || raw.updatedAt || '',
    generation: raw.generation ?? 0,
  };
  const ok = persistAccountBlob(expectedUserId, next);
  if (ok) dispatchChange();
  return ok;
}

export function loadState(): MyInvestorState {
  if (!isBrowser()) {
    return { version: 1, savedFirms: [], updatedAt: '' };
  }
  if (!activeUserId) {
    const guest = readGuestState();
    if (guest.owner && guest.owner !== 'guest') {
      return { version: 1, savedFirms: [], updatedAt: '' };
    }
    return guest;
  }
  const account = readAccountState(activeUserId);
  if (account.owner && account.owner !== activeUserId) {
    return { version: 1, savedFirms: [], owner: activeUserId, updatedAt: '' };
  }
  return account;
}

export function saveState(
  state: MyInvestorState,
  opts?: { skipCloudPush?: boolean },
): { ok: true } | { ok: false; error: string } {
  if (!isOpaqueAccountId(activeUserId) && staleAccountWrite(state.owner)) {
    return { ok: false, error: 'account_mismatch' };
  }
  const next: MyInvestorState = {
    version: 1,
    savedFirms: parseSavedFirms(JSON.stringify(state.savedFirms ?? [])),
    updatedAt: nowIso(),
    generation: state.generation ?? (isOpaqueAccountId(activeUserId) ? readAccountState(activeUserId).generation : 0),
    ...(isOpaqueAccountId(activeUserId)
      ? { owner: activeUserId }
      : normalizePlanOwner(state.owner)
        ? { owner: normalizePlanOwner(state.owner) }
        : {}),
  };
  if (isOpaqueAccountId(activeUserId)) {
    if (!persistAccountBlob(activeUserId, next)) {
      return { ok: false, error: 'Could not save My Investor on this device.' };
    }
    dispatchChange();
    if (!opts?.skipCloudPush && activeUserId && !readAccountDeleted(activeUserId)) {
      allowCloudPushesAfterEdit();
    }
    if (
      !opts?.skipCloudPush &&
      cloudPushHandler &&
      workspaceEligibleForCloud(next.owner, activeUserId)
    ) {
      cloudPushHandler(activeUserId, next);
    }
    return { ok: true };
  }
  return { ok: false, error: 'guest_write_uses_existing_keys' };
}

export function notifyInvestorStoreChange(opts?: { skipCloudPush?: boolean }): void {
  dispatchChange();
  if (opts?.skipCloudPush || !activeUserId || !cloudPushHandler) return;
  const state = loadState();
  if (workspaceEligibleForCloud(state.owner, activeUserId) && state.updatedAt) {
    cloudPushHandler(activeUserId, state);
  }
}

export function touchActiveAccountUpdatedAt(): void {
  if (!activeUserId) return;
  writeAccountUpdatedAt(activeUserId, nowIso());
}

function currentRows(): SavedFirm[] {
  const accountId = activeAccountPartition() ?? activeUserId;
  if (accountId) return readAccountSavedFirms(accountId);
  return readGuestSavedFirms();
}

function writeRows(rows: SavedFirm[]): boolean {
  try {
    if (identityWritesHeld()) {
      queuePendingSavedFirms(rows);
      notifyInvestorStoreChange({ skipCloudPush: true });
      return true;
    }
    const accountId = activeAccountPartition() ?? activeUserId;
    if (accountId) {
      const ok =
        writeAccountSavedFirms(accountId, rows) && writeAccountUpdatedAt(accountId, nowIso());
      if (ok) {
        try {
          localStorage.setItem(
            accountStorageKey(accountId),
            JSON.stringify({
              version: 1,
              savedFirms: rows,
              owner: accountId,
              updatedAt: nowIso(),
              generation: readAccountState(accountId).generation ?? 0,
            }),
          );
        } catch {
          // The partitioned saved-firms key is the source of truth.
        }
        if (!readAccountDeleted(accountId)) allowCloudPushesAfterEdit();
        notifyInvestorStoreChange();
      }
      return ok;
    }
    const ok = writeGuestSavedFirms(rows);
    if (ok) notifyInvestorStoreChange({ skipCloudPush: true });
    return ok;
  } catch {
    return false;
  }
}

export function listSavedFirms(): SavedFirm[] {
  return currentRows();
}

export function isFirmSaved(slug: string): boolean {
  return listSavedFirms().some((row) => row.slug === slug);
}

export function saveFirm(input: SaveFirmInput): SaveFirmResult {
  const slug = input.slug.trim();
  const name = input.name.trim().slice(0, 300);
  if (!SLUG.test(slug) || !name) return { ok: false, reason: 'invalid', error: 'This profile cannot be saved.' };
  const rows = listSavedFirms();
  const existing = rows.find((row) => row.slug === slug);
  if (existing) return { ok: true, alreadySaved: true, row: existing };
  if (rows.length >= MAX_SAVED_FIRMS) {
    return { ok: false, reason: 'full', error: `You can keep up to ${MAX_SAVED_FIRMS} saved firms on this device.` };
  }
  const row: SavedFirm = {
    slug,
    name,
    crd: input.crd?.trim() || null,
    kind: input.kind,
    profilePath: `/firm/${slug}`,
    savedAt: new Date().toISOString(),
  };
  if (!writeRows([...rows, row])) {
    return { ok: false, reason: 'unavailable', error: 'This browser is not allowing saved firms right now.' };
  }
  return { ok: true, alreadySaved: false, row };
}

export function removeSavedFirm(slug: string): boolean {
  const rows = listSavedFirms();
  const next = rows.filter((row) => row.slug !== slug);
  if (next.length === rows.length) return false;
  return writeRows(next);
}
