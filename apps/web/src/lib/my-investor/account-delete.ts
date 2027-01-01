import {
  finishInvestorAccountDeleteAttempt,
  prepareInvestorAccountDelete,
} from '@/lib/my-investor/sync';

type DeleteResult = { ok: true } | { ok: false };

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
