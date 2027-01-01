/**
 * Local recovery after account deletion or a revoked session.
 * Guest research that belongs to no user stays on the guest keys.
 */

import {
  handleInvestorAuthIdentity,
  releaseAccountPartition,
  rememberReleasedAccount,
} from '@/lib/my-investor/account-tab';
import { isOpaqueAccountId } from '@/lib/my-investor/device-partition';
import {
  allowGuestClaimAfterVerification,
  discardGuestClaimBackup,
  restoreGuestResearchFromClaimBackup,
} from '@/lib/my-investor/storage';
import { cancelMyInvestorCloudPush } from '@/lib/my-investor/sync';

export const ACCOUNT_DELETED_CONFIRMATION = 'Your account was deleted.';

export const SESSION_REVOKED_EXPLANATION =
  "You've been signed out. Your guest research on this device is kept.";

export const SESSION_ENDED_COOKIE = 'ith-session-ended';

/** Set after a verified sign-in in this browser. Cleared on deliberate sign-out or deletion. */
export const VERIFIED_SESSION_KEY = 'ith-investor-verified-session';

export type InvestorSessionNotice = 'account_deleted' | 'session_revoked';

export function investorSessionNoticeMessage(notice: InvestorSessionNotice | null): string | null {
  if (notice === 'account_deleted') return ACCOUNT_DELETED_CONFIRMATION;
  if (notice === 'session_revoked') return SESSION_REVOKED_EXPLANATION;
  return null;
}

export function sessionEndedCookiePresent(cookieHeader: string): boolean {
  return cookieHeader.split(';').some((part) => part.trim() === `${SESSION_ENDED_COOKIE}=1`);
}

export function clearSessionEndedCookie(): string {
  return `${SESSION_ENDED_COOKIE}=; Path=/; Max-Age=0`;
}

export function markVerifiedSessionInThisBrowser(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(VERIFIED_SESSION_KEY, '1');
  } catch {
    // A later expiry can still use the session-ended cookie when the server saw it.
  }
}

export function clearVerifiedSessionMarker(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(VERIFIED_SESSION_KEY);
  } catch {
    // ignore
  }
}

export function verifiedSessionMarkerPresent(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(VERIFIED_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Drop only the named account cache and switch this tab to guest storage.
 * Guest keys are restored from a pre-claim backup when needed, never deleted.
 */
export function clearSignedInWorkspaceCache(accountId: string | null | undefined): void {
  cancelMyInvestorCloudPush();
  restoreGuestResearchFromClaimBackup();
  if (isOpaqueAccountId(accountId)) {
    rememberReleasedAccount(accountId);
    releaseAccountPartition(accountId);
  }
  handleInvestorAuthIdentity(null);
}

export function resetUiAfterAccountDeletion(accountId: string): {
  user: null;
  mode: 'guest';
  syncStatus: 'local_only';
  notice: 'account_deleted';
} {
  discardGuestClaimBackup();
  cancelMyInvestorCloudPush();
  clearVerifiedSessionMarker();
  if (isOpaqueAccountId(accountId)) {
    rememberReleasedAccount(accountId);
    releaseAccountPartition(accountId);
  }
  handleInvestorAuthIdentity(null);
  return {
    user: null,
    mode: 'guest',
    syncStatus: 'local_only',
    notice: 'account_deleted',
  };
}

export function resetUiAfterUnauthorizedWorkspace(accountId: string | null | undefined): {
  user: null;
  mode: 'guest';
  syncStatus: 'local_only';
  notice: 'session_revoked';
} {
  allowGuestClaimAfterVerification();
  clearSignedInWorkspaceCache(accountId);
  return {
    user: null,
    mode: 'guest',
    syncStatus: 'local_only',
    notice: 'session_revoked',
  };
}

export function resetUiAfterExpiredSession(accountId: string | null | undefined): {
  user: null;
  mode: 'guest';
  syncStatus: 'local_only';
  notice: 'session_revoked';
} {
  return resetUiAfterUnauthorizedWorkspace(accountId);
}
