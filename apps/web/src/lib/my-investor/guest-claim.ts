/**
 * Move a guest-labelled workspace into one account.
 * Account rows win. Rows past the device caps are returned for the overflow key.
 * The caller writes the account copy before it removes the guest key.
 */

import { SAVED_MAX, type MyInvestorState, type SavedFirm } from '@/lib/my-investor/types';

export type GuestClaimResult = {
  claimed: boolean;
  kept: MyInvestorState;
  overflowSavedFirms: SavedFirm[];
};

function mergeSavedFirms(primary: readonly SavedFirm[], extra: readonly SavedFirm[], cap: number) {
  const kept: SavedFirm[] = [];
  const overflow: SavedFirm[] = [];
  const seen = new Set<string>();
  for (const row of [...primary, ...extra]) {
    if (!row?.slug || seen.has(row.slug)) continue;
    seen.add(row.slug);
    if (kept.length < cap) kept.push(row);
    else overflow.push(row);
  }
  return { kept, overflow };
}

export function planGuestClaim(
  account: MyInvestorState,
  guest: MyInvestorState,
  accountId: string,
): GuestClaimResult {
  if (guest.owner !== 'guest') {
    return { claimed: false, kept: account, overflowSavedFirms: [] };
  }
  const savedFirms = mergeSavedFirms(account.savedFirms, guest.savedFirms, SAVED_MAX);
  return {
    claimed: true,
    kept: {
      version: 1,
      savedFirms: savedFirms.kept,
      owner: accountId,
      updatedAt: account.updatedAt || guest.updatedAt,
    },
    overflowSavedFirms: savedFirms.overflow,
  };
}
