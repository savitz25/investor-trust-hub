/**
 * Saved-firm rows that do not fit an account list live here.
 * The key is always ith:my-investor:overflow:v1:user:{uuid}, never the shared guest key.
 */

import {
  ACCOUNT_OVERFLOW_KEY,
  isOpaqueAccountId,
  readAccountScopedItem,
  removeAccountScopedItem,
  writeAccountScopedItem,
} from '@/lib/my-investor/device-partition';
import { isSavedFirmRow, type SavedFirm } from '@/lib/my-investor/types';

export type InvestorOverflow = {
  savedFirms: SavedFirm[];
};

export function emptyInvestorOverflow(): InvestorOverflow {
  return { savedFirms: [] };
}

function asSavedFirms(value: unknown): SavedFirm[] {
  return Array.isArray(value) ? value.filter(isSavedFirmRow) : [];
}

export function loadAccountOverflow(accountId: string): InvestorOverflow {
  if (typeof localStorage === 'undefined' || !isOpaqueAccountId(accountId)) {
    return emptyInvestorOverflow();
  }
  try {
    const raw = readAccountScopedItem(ACCOUNT_OVERFLOW_KEY, accountId);
    if (!raw) return emptyInvestorOverflow();
    const parsed = JSON.parse(raw) as Partial<InvestorOverflow>;
    return { savedFirms: asSavedFirms(parsed.savedFirms) };
  } catch {
    return emptyInvestorOverflow();
  }
}

export function saveAccountOverflow(accountId: string, next: InvestorOverflow): void {
  if (!isOpaqueAccountId(accountId) || typeof localStorage === 'undefined') return;
  if (next.savedFirms.length === 0) {
    removeAccountScopedItem(ACCOUNT_OVERFLOW_KEY, accountId);
    return;
  }
  writeAccountScopedItem(ACCOUNT_OVERFLOW_KEY, accountId, JSON.stringify(next));
}

export function pushAccountOverflow(
  accountId: string,
  patch: { savedFirms?: SavedFirm[] },
): void {
  const current = loadAccountOverflow(accountId);
  saveAccountOverflow(accountId, {
    savedFirms: [...current.savedFirms, ...(patch.savedFirms ?? [])],
  });
}
