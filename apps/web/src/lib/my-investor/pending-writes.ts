/**
 * Holds saved-firm writes while the auth check is pending.
 * A fresh tab has no account partition until getUser() returns. Those writes
 * must not land on the shared guest keys.
 */

import { activeAccountPartition } from '@/lib/my-investor/device-partition';
import { identityCheckPending } from '@/lib/my-investor/plan-owner';
import type { SavedFirm } from '@/lib/my-investor/types';

let pendingSavedFirms: SavedFirm[] | null = null;
let pendingParentOps: unknown[] | null = null;

export function identityWritesHeld(): boolean {
  return identityCheckPending() && !activeAccountPartition();
}

export function readPendingSavedFirms(): SavedFirm[] | null {
  return pendingSavedFirms ? pendingSavedFirms.map((row) => ({ ...row })) : null;
}

export function queuePendingSavedFirms(rows: SavedFirm[]): void {
  pendingSavedFirms = rows.map((row) => ({ ...row }));
}

export function readPendingParentOps<T>(): T[] | null {
  return pendingParentOps ? ([...pendingParentOps] as T[]) : null;
}

export function queuePendingParentOps(rows: unknown[]): void {
  pendingParentOps = [...rows];
}

export function takePendingWrites(): { savedFirms: SavedFirm[] | null } {
  const next = { savedFirms: pendingSavedFirms };
  pendingSavedFirms = null;
  return next;
}

export function takePendingParentOps<T>(): T[] | null {
  const next = pendingParentOps ? ([...pendingParentOps] as T[]) : null;
  pendingParentOps = null;
  return next;
}

export function clearPendingWrites(): void {
  pendingSavedFirms = null;
  pendingParentOps = null;
}
