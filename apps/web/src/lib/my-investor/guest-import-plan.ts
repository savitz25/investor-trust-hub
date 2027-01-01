/**
 * One durable attempt id per account and guest workspace fingerprint.
 * A lost response retries the same id. A completed claim is not repeated.
 * The attempt key is account-scoped and is never the shared guest key.
 */

import {
  IMPORT_ATTEMPT_KEY,
  isOpaqueAccountId,
  readAccountScopedItem,
  writeAccountScopedItem,
} from '@/lib/my-investor/device-partition';
import type { MyInvestorState } from '@/lib/my-investor/types';

const ATTEMPT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isImportAttemptId(value: string): boolean {
  return ATTEMPT_ID.test(value);
}

export function workspaceFingerprint(state: MyInvestorState): string {
  const savedFirms = [...state.savedFirms].map((row) => row.slug).filter(Boolean).sort();
  return JSON.stringify({ savedFirms });
}

function doneKey(fingerprint: string): string {
  return `${fingerprint}::done`;
}

function readAttemptMap(accountId: string): Record<string, string> {
  try {
    const raw = readAccountScopedItem(IMPORT_ATTEMPT_KEY, accountId);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAttemptMap(accountId: string, map: Record<string, string>): void {
  writeAccountScopedItem(IMPORT_ATTEMPT_KEY, accountId, JSON.stringify(map));
}

export function durableImportAttemptId(
  accountId: string,
  fingerprint: string,
  createId: () => string,
): string | null {
  if (!isOpaqueAccountId(accountId)) return null;
  const map = readAttemptMap(accountId);
  const existing = map[fingerprint];
  if (existing && isImportAttemptId(existing)) return existing;
  const created = createId();
  if (!isImportAttemptId(created)) return null;
  map[fingerprint] = created;
  writeAttemptMap(accountId, map);
  return created;
}

export function importAttemptCompleted(accountId: string, fingerprint: string): boolean {
  if (!isOpaqueAccountId(accountId)) return false;
  return readAttemptMap(accountId)[doneKey(fingerprint)] === '1';
}

export function markImportAttemptCompleted(accountId: string, fingerprint: string): void {
  if (!isOpaqueAccountId(accountId)) return;
  const map = readAttemptMap(accountId);
  map[doneKey(fingerprint)] = '1';
  writeAttemptMap(accountId, map);
}

export function clearDurableImportAttempt(accountId: string, fingerprint: string): void {
  if (!isOpaqueAccountId(accountId)) return;
  const map = readAttemptMap(accountId);
  delete map[fingerprint];
  delete map[doneKey(fingerprint)];
  writeAttemptMap(accountId, map);
}
