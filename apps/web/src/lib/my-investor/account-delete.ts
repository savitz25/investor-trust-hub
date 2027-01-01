import {
  finishInvestorAccountDeleteAttempt,
  prepareInvestorAccountDelete,
} from '@/lib/my-investor/sync';

type DeleteResult = { ok: true } | { ok: false; error?: string };

export function investorDeleteFailureMessage(error?: string): string {
  if (error === 'service_role_unconfigured') {
    return 'This account was not deleted. The server deletion key is missing or invalid.';
  }
  if (error === 'delete_partial') {
    return 'Research for this account was marked deleted, but the sign-in identity was not fully removed.';
  }
  return 'This account was not deleted.';
}

/** Prepare, call the real delete action, and always clear the in-progress lock. */
export async function runInvestorAccountDelete(
  accountId: string,
  deleteAction: (accountId: string) => Promise<DeleteResult>,
): Promise<DeleteResult> {
  try {
    await prepareInvestorAccountDelete();
    return await deleteAction(accountId);
  } finally {
    finishInvestorAccountDeleteAttempt();
  }
}
