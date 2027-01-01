import { activeAccountPartition, isOpaqueAccountId } from '@/lib/my-investor/device-partition';
import { readAccountEpoch } from '@/lib/my-investor/plan-owner';

/**
 * Cloud upload rules. The signed-in id still comes only from the server session.
 * Callers pass the account they believe is signed in.
 */

export function cloudWriteDecision(
  sessionUserId: string | null,
  expectedAccountId: string | null | undefined,
): { ok: true } | { ok: false; error: string } {
  if (!isOpaqueAccountId(sessionUserId)) return { ok: false, error: 'Sign in required' };
  if (!expectedAccountId || expectedAccountId !== sessionUserId) {
    return { ok: false, error: 'account_mismatch' };
  }
  return { ok: true };
}

export type AccountFlight = {
  accountId: string | null;
  epoch: string;
};

export function captureAccountFlight(): AccountFlight {
  return {
    accountId: activeAccountPartition(),
    epoch: readAccountEpoch(),
  };
}

export function accountFlightApplies(started: AccountFlight): boolean {
  return activeAccountPartition() === started.accountId && readAccountEpoch() === started.epoch;
}

export function cloudTableAbsent(
  error: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!error) return false;
  return error.code === '42P01' || error.code === 'PGRST205';
}

export function cloudRpcAbsent(
  error: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!error) return false;
  return error.code === '42883' || error.code === 'PGRST202';
}

export function cloudDeleteRejected(
  error: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!error) return false;
  return error.code === 'P0001' || /workspace_deleted/i.test(error.message || '');
}

/** Workspace load/save or getUser failed because the account is gone or not authorized. */
export function cloudAuthRejected(
  error: { message?: string; code?: string; status?: number } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.status === 401 || error.status === 403) return true;
  if (error.code === 'PGRST301' || error.code === '401' || error.code === '403') return true;
  const message = error.message || '';
  return /jwt|not authorized|unauthorized|user from sub claim|invalid claim|session.*expired|user not found/i.test(
    message,
  );
}

export function authSessionRejected(
  error: { message?: string; code?: string; status?: number } | null | undefined,
): boolean {
  return cloudAuthRejected(error);
}

/** Anonymous visitors have no session. That is not a signed-out recovery. */
export function authSessionMissing(
  error: { message?: string; code?: string; name?: string; status?: number } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.name === 'AuthSessionMissingError') return true;
  if (error.code === 'session_missing' || error.code === 'AuthSessionMissingError') return true;
  return /auth session missing/i.test(error.message || '');
}

/** Token expiry or refresh failure ends a session that previously existed. */
export function authSessionEnded(
  error: { message?: string; code?: string; name?: string; status?: number } | null | undefined,
): boolean {
  if (!error || authSessionMissing(error)) return false;
  if (authSessionRejected(error)) return true;
  return /refresh|expired|invalid.*token|token.*expired/i.test(error.message || '');
}

export function shouldShowSessionEndedNotice(input: {
  hadAuthenticatedSession: boolean;
  sessionEndedCookie: boolean;
  deliberateSignOut: boolean;
  previouslyVerifiedSession?: boolean;
}): boolean {
  if (input.deliberateSignOut) return false;
  return (
    input.hadAuthenticatedSession ||
    input.sessionEndedCookie ||
    Boolean(input.previouslyVerifiedSession)
  );
}

/** Unlabelled device research is never uploaded. Guest research is claimed locally first. */
export function workspaceEligibleForCloud(owner: unknown, accountId: string): boolean {
  return isOpaqueAccountId(accountId) && owner === accountId;
}
