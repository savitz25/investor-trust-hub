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
import { cancelMyInvestorCloudPush } from '@/lib/my-investor/sync';

export const ACCOUNT_DELETED_CONFIRMATION = 'Your account was deleted.';

export const SESSION_REVOKED_EXPLANATION =
  'This account is no longer available. Its research was cleared from this browser. Guest research on this device was kept.';

export type InvestorSessionNotice = 'account_deleted' | 'session_revoked';

export function investorSessionNoticeMessage(notice: InvestorSessionNotice | null): string | null {
  if (notice === 'account_deleted') return ACCOUNT_DELETED_CONFIRMATION;
  if (notice === 'session_revoked') return SESSION_REVOKED_EXPLANATION;
  return null;
}

/**
 * Drop the named account cache and switch this tab to guest storage.
 * Guest keys are not removed.
 */
export function clearSignedInWorkspaceCache(accountId: string | null | undefined): void {
  cancelMyInvestorCloudPush();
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
  clearSignedInWorkspaceCache(accountId);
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
  clearSignedInWorkspaceCache(accountId);
  return {
    user: null,
    mode: 'guest',
    syncStatus: 'local_only',
    notice: 'session_revoked',
  };
}
