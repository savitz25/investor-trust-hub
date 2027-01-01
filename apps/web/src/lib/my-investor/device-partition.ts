/**
 * Device research is split by an opaque account id.
 * Guest research stays on the existing Investor keys.
 * Signed-in research stays on `{guestKey}:user:{userId}`.
 * An email is rejected. Sign-out hides the account key and does not delete guest research.
 */

import {
  MY_INVESTOR_STORE_KEY,
  SAVED_FIRMS_GUEST_KEY,
  myInvestorUserStoreKey,
  savedFirmsUserStoreKey,
} from '@/lib/my-investor/types';

export const ACTIVE_PARTITION_KEY = 'ith-active-account-partition';
export const HIDDEN_UNKNOWN_OWNER_KEY = 'ith:my-investor:hidden-unknown-owner:v1';
export const PARTITION_MIGRATED_KEY = 'ith-device-partition-migrated-v1';
export const GUEST_PARTITION = 'guest';
export const ACCOUNT_OVERFLOW_KEY = 'ith:my-investor:overflow:v1';
export const IMPORT_ATTEMPT_KEY = 'ith:my-investor:import-attempts:v1';
export const PARENT_PENDING_GUEST_KEY = 'ith:investor-parent-pending:v1';

export const CLASS_G_STORAGE_KEYS = [
  SAVED_FIRMS_GUEST_KEY,
  MY_INVESTOR_STORE_KEY,
  PARENT_PENDING_GUEST_KEY,
] as const;

const OPAQUE_ACCOUNT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isOpaqueAccountId(value: string | null | undefined): value is string {
  return typeof value === 'string' && OPAQUE_ACCOUNT_ID.test(value) && !value.includes('@');
}

export function accountStorageKey(accountId: string): string {
  if (!isOpaqueAccountId(accountId)) throw new Error('partition_rejected');
  return myInvestorUserStoreKey(accountId);
}

export function accountSavedFirmsKey(accountId: string): string {
  if (!isOpaqueAccountId(accountId)) throw new Error('partition_rejected');
  return savedFirmsUserStoreKey(accountId);
}

export function controlStorageKey(base: string, accountId: string): string {
  if (!isOpaqueAccountId(accountId)) throw new Error('partition_rejected');
  if (base.includes('@')) throw new Error('partition_rejected');
  return `${base}:user:${accountId}`;
}

export function rememberAccountPartition(userId: string | null): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    if (isOpaqueAccountId(userId)) sessionStorage.setItem(ACTIVE_PARTITION_KEY, userId);
    else sessionStorage.removeItem(ACTIVE_PARTITION_KEY);
  } catch {
    // Session storage can be blocked. Account rows then stay unread.
  }
}

export function activeAccountPartition(): string | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(ACTIVE_PARTITION_KEY);
    return isOpaqueAccountId(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function clearAccountPartition(
  storage: { removeItem: (key: string) => void },
  accountId: string,
): void {
  if (!isOpaqueAccountId(accountId)) throw new Error('partition_rejected');
  storage.removeItem(accountStorageKey(accountId));
  storage.removeItem(`${accountStorageKey(accountId)}:updatedAt`);
  storage.removeItem(`${accountStorageKey(accountId)}:generation`);
  storage.removeItem(`${accountStorageKey(accountId)}:deleted`);
  storage.removeItem(accountSavedFirmsKey(accountId));
  storage.removeItem(controlStorageKey(ACCOUNT_OVERFLOW_KEY, accountId));
  storage.removeItem(controlStorageKey(IMPORT_ATTEMPT_KEY, accountId));
  storage.removeItem(controlStorageKey(PARENT_PENDING_GUEST_KEY, accountId));
}

export type DeviceStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export function readAccountScopedItem(base: string, accountId: string): string | null {
  if (!isOpaqueAccountId(accountId) || typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(controlStorageKey(base, accountId));
  } catch {
    return null;
  }
}

export function writeAccountScopedItem(base: string, accountId: string, value: string): void {
  if (!isOpaqueAccountId(accountId)) throw new Error('partition_rejected');
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(controlStorageKey(base, accountId), value);
}

export function removeAccountScopedItem(base: string, accountId: string): void {
  if (!isOpaqueAccountId(accountId) || typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(controlStorageKey(base, accountId));
  } catch {
    // ignore
  }
}

export function activeSavedFirmsKey(): string {
  const account = activeAccountPartition();
  return account ? accountSavedFirmsKey(account) : SAVED_FIRMS_GUEST_KEY;
}
