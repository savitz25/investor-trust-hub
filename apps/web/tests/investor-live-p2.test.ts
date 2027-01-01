import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  AUTH_LINK_INVALID_MESSAGE,
  investorAuthLinkFailed,
  investorAuthLinkFailedMessage,
  stripInvestorAuthParams,
} from '@/lib/my-investor/auth-error';
import {
  authSessionEnded,
  authSessionMissing,
  cloudAuthRejected,
  shouldShowSessionEndedNotice,
} from '@/lib/my-investor/account-upload';
import { handleInvestorAuthIdentity } from '@/lib/my-investor/account-tab';
import { accountSavedFirmsKey } from '@/lib/my-investor/device-partition';
import { markIdentityCheckFinished } from '@/lib/my-investor/plan-owner';
import { clearPendingWrites } from '@/lib/my-investor/pending-writes';
import {
  ACCOUNT_REMOVE_NOTE,
  ACCOUNT_SAVE_NOTE,
  DEVICE_REMOVE_NOTE,
  DEVICE_SAVE_NOTE,
  WORKSPACE_TABLE_MISSING_COPY,
  confirmedRemoveNote,
  confirmedSaveNote,
  profileSaveNote,
  syncStatusAfterPull,
  syncStatusAfterPush,
  workspaceSyncStatusCopy,
} from '@/lib/my-investor/save-copy';
import {
  ACCOUNT_DELETED_CONFIRMATION,
  SESSION_ENDED_COOKIE,
  SESSION_REVOKED_EXPLANATION,
  VERIFIED_SESSION_KEY,
  clearVerifiedSessionMarker,
  investorSessionNoticeMessage,
  markVerifiedSessionInThisBrowser,
  resetUiAfterAccountDeletion,
  resetUiAfterExpiredSession,
  resetUiAfterUnauthorizedWorkspace,
  sessionEndedCookiePresent,
  verifiedSessionMarkerPresent,
} from '@/lib/my-investor/session-recovery';
import {
  allowGuestClaimAfterVerification,
  holdGuestClaimUntilVerified,
  listSavedFirms,
  saveFirm,
  setMyInvestorStorageIdentity,
} from '@/lib/my-investor/storage';
import {
  myInvestorCloudPushesBlocked,
  pullMyInvestorWorkspace,
  pushMyInvestorWorkspace,
  registerMyInvestorAuthRejected,
  registerMyInvestorSyncResult,
  resetMyInvestorCloudPushGate,
} from '@/lib/my-investor/sync';
import { clearAccountPartition } from '@/lib/my-investor/device-partition';
import { SAVED_FIRMS_GUEST_KEY, SAVED_FIRMS_OWNER_KEY } from '@/lib/my-investor/types';
import { MY_TRUSTHUB_INVITE_TITLE } from '@/lib/my-investor/account-presentation';
import { FIRM_A, FIRM_B, installAccountMemory } from './account-memory';

const ACCOUNT_A = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_B = '22222222-2222-4222-8222-222222222222';
const SRC = join(__dirname, '..', 'src');
const source = (path: string) => readFileSync(join(SRC, path), 'utf8');

const pullState = {
  error: null as null | { message?: string; code?: string; status?: number },
};

const pushState = {
  error: null as null | 'Sign in required' | 'upsert_failed',
};

const cloud = {
  payload: null as null | {
    savedFirms: Array<{ slug: string }>;
    owner?: string;
    updatedAt?: string;
  },
  clientUpdatedAt: '',
  upserts: [] as Array<{ savedFirms?: Array<{ slug: string }>; updatedAt?: string }>,
};

vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: cloud.payload
              ? {
                  payload: cloud.payload,
                  client_updated_at: cloud.clientUpdatedAt,
                  deleted_at: null,
                  deletion_generation: 0,
                }
              : null,
            error: pullState.error,
          }),
        }),
      }),
    }),
  }),
}));

vi.mock('@/actions/account', () => ({
  upsertInvestorWorkspaceAction: async (
    _userId: string,
    payload: { savedFirms?: Array<{ slug: string }>; updatedAt?: string },
  ) => {
    if (pushState.error) return { ok: false, error: pushState.error };
    cloud.upserts.push(payload);
    cloud.payload = payload;
    cloud.clientUpdatedAt = payload.updatedAt ?? '';
    return { ok: true, generation: 0 };
  },
}));

function walk(dir: string, files: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, files);
    else if (/\.(ts|tsx)$/.test(name)) files.push(path);
  }
  return files;
}

function reset() {
  installAccountMemory();
  localStorage.clear();
  sessionStorage.clear();
  clearPendingWrites();
  setMyInvestorStorageIdentity(null);
  allowGuestClaimAfterVerification();
  markIdentityCheckFinished();
  resetMyInvestorCloudPushGate();
  pullState.error = null;
  pushState.error = null;
  cloud.payload = null;
  cloud.clientUpdatedAt = '';
  cloud.upserts = [];
  registerMyInvestorAuthRejected(null);
  registerMyInvestorSyncResult(null);
}

beforeEach(reset);
afterEach(() => {
  registerMyInvestorAuthRejected(null);
  resetMyInvestorCloudPushGate();
});

describe('JQA 001/002 auth error params', () => {
  it('maps auth=error, otp_expired, and hash error fields to the expired-link message', () => {
    expect(investorAuthLinkFailed('?auth=error', '')).toBe(true);
    expect(investorAuthLinkFailed('', '#error=access_denied&error_code=otp_expired')).toBe(true);
    expect(
      investorAuthLinkFailed(
        '?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired',
        '',
      ),
    ).toBe(true);
    expect(investorAuthLinkFailedMessage('?auth=error', '')).toBe(AUTH_LINK_INVALID_MESSAGE);
    expect(investorAuthLinkFailed('?auth=success', '')).toBe(false);
    expect(investorAuthLinkFailed('', '')).toBe(false);
  });

  it('clears auth error params from the query and hash and keeps other params', () => {
    expect(
      stripInvestorAuthParams(
        'https://www.investortrusthub.com/my-investor-trust-hub?auth=error&mth_return=https%3A%2F%2Fwww.asktrusthub.com%2Fmy',
      ),
    ).toBe('/my-investor-trust-hub?mth_return=https%3A%2F%2Fwww.asktrusthub.com%2Fmy');
    expect(
      stripInvestorAuthParams(
        'https://www.investortrusthub.com/my-investor-trust-hub#error=access_denied&error_code=otp_expired&error_description=expired',
      ),
    ).toBe('/my-investor-trust-hub');
  });

  it('the My Investor page shows the message and a control to send a new link', () => {
    const hq = source('components/my-investor/guest-investor-hq.tsx');
    expect(hq).toContain('AUTH_LINK_INVALID_MESSAGE');
    expect(hq).toContain('role="alert"');
    expect(hq).toContain('Send a new sign-in link');
    expect(hq).toContain('stripInvestorAuthParams');
    expect(hq).toContain('investorAuthLinkFailed');
    expect(hq).toContain('hashchange');
  });
});

describe('JQA 003 post-delete state reset', () => {
  it('clears the signed-in cache, drops to guest, and keeps guest research', () => {
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_B);
    localStorage.removeItem(SAVED_FIRMS_OWNER_KEY);
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    expect(listSavedFirms().map((row) => row.slug)).toContain(FIRM_A.slug);

    const next = resetUiAfterAccountDeletion(ACCOUNT_A);
    expect(next).toEqual({
      user: null,
      mode: 'guest',
      syncStatus: 'local_only',
      notice: 'account_deleted',
    });
    expect(ACCOUNT_DELETED_CONFIRMATION).toBe('Your account was deleted.');
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A))).toBeNull();
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '').toContain(FIRM_B.slug);
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_B.slug]);
  });

  it('account delete resets auth UI immediately instead of waiting for reload', () => {
    const controls = source('components/my-investor/account-controls.tsx');
    const provider = source('components/my-investor/my-investor-provider.tsx');
    const hq = source('components/my-investor/guest-investor-hq.tsx');
    expect(controls).toContain('completeAccountDeletion');
    expect(provider).toContain('completeAccountDeletion');
    expect(provider).toContain("dropToGuest('account_deleted')");
    expect(hq).toContain('investorSessionNoticeMessage');
    expect(hq).toContain('sessionNotice');
  });
});

describe('JQA 004 unauthorized workspace clears signed-in cache', () => {
  it('detects 401/403 and user-not-found as auth rejection', () => {
    expect(cloudAuthRejected({ status: 401, message: 'JWT expired' })).toBe(true);
    expect(cloudAuthRejected({ status: 403, message: 'User from sub claim in JWT does not exist' })).toBe(
      true,
    );
    expect(cloudAuthRejected({ code: 'PGRST301', message: 'JWT expired' })).toBe(true);
    expect(cloudAuthRejected({ code: 'PGRST205', message: 'Could not find the table' })).toBe(false);
  });

  it('a 403 workspace load returns unauthorized and clears only that account cache', async () => {
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_B);
    localStorage.removeItem(SAVED_FIRMS_OWNER_KEY);
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    pullState.error = {
      status: 403,
      message: 'User from sub claim in JWT does not exist',
    };
    const rejected: string[] = [];
    registerMyInvestorAuthRejected((userId) => {
      rejected.push(userId);
    });

    const result = await pullMyInvestorWorkspace(ACCOUNT_A);
    expect(result).toBe('unauthorized');
    expect(rejected).toEqual([ACCOUNT_A]);

    const next = resetUiAfterUnauthorizedWorkspace(ACCOUNT_A);
    expect(next.notice).toBe('session_revoked');
    expect(SESSION_REVOKED_EXPLANATION).toBe(
      "You've been signed out. Your guest research on this device is kept.",
    );
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A))).toBeNull();
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '').toContain(FIRM_B.slug);
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_B.slug]);
  });

  it('a save that returns Sign in required is unauthorized', async () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    pushState.error = 'Sign in required';
    const rejected: string[] = [];
    registerMyInvestorAuthRejected((userId) => {
      rejected.push(userId);
    });
    expect(await pushMyInvestorWorkspace(ACCOUNT_A)).toBe('unauthorized');
    expect(rejected).toEqual([ACCOUNT_A]);
  });

  it('a rejected session keeps a normal guest-labelled save and shows the signed-out message', () => {
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_B);
    expect(localStorage.getItem(SAVED_FIRMS_OWNER_KEY)).toBe('guest');
    holdGuestClaimUntilVerified();
    handleInvestorAuthIdentity(ACCOUNT_A);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '').toContain(FIRM_B.slug);

    const next = resetUiAfterUnauthorizedWorkspace(ACCOUNT_A);
    expect(next.notice).toBe('session_revoked');
    expect(investorSessionNoticeMessage(next.notice)).toBe(SESSION_REVOKED_EXPLANATION);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '').toContain(FIRM_B.slug);
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_B.slug]);
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A))).toBeNull();
  });

  it('an expired session keeps the guest save and shows the signed-out message', () => {
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_B);
    expect(sessionEndedCookiePresent(`${SESSION_ENDED_COOKIE}=1`)).toBe(true);
    const next = resetUiAfterExpiredSession(ACCOUNT_A);
    expect(investorSessionNoticeMessage(next.notice)).toBe(SESSION_REVOKED_EXPLANATION);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '').toContain(FIRM_B.slug);
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_B.slug]);
  });

  it('clears only the rejected user cache and leaves another account cache untouched', () => {
    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    handleInvestorAuthIdentity(ACCOUNT_B);
    saveFirm(FIRM_B);
    handleInvestorAuthIdentity(null);
    saveFirm({
      slug: 'sec-crd-160241',
      name: 'Guest Research Firm',
      crd: '160241',
      kind: 'official_firm',
    });

    resetUiAfterUnauthorizedWorkspace(ACCOUNT_A);
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A))).toBeNull();
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_B)) ?? '').toContain(FIRM_B.slug);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '').toContain('sec-crd-160241');
  });

  it('restores guest research if a claim happened before the session was rejected', () => {
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_B);
    handleInvestorAuthIdentity(ACCOUNT_A);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY)).toBeNull();
    resetUiAfterUnauthorizedWorkspace(ACCOUNT_A);
    expect(localStorage.getItem(SAVED_FIRMS_GUEST_KEY) ?? '').toContain(FIRM_B.slug);
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_B.slug]);
  });
});

describe('JQA 005 synced-state copy', () => {
  it('does not show missing-table copy when sync status is synced', () => {
    expect(workspaceSyncStatusCopy({ syncStatus: 'synced', setupMissing: true })).toBe(
      'Sync status: synced.',
    );
    expect(workspaceSyncStatusCopy({ syncStatus: 'synced' })).not.toContain(
      WORKSPACE_TABLE_MISSING_COPY,
    );
    expect(workspaceSyncStatusCopy({ syncStatus: 'local_only' })).toBe('Sync status: local_only.');
    expect(workspaceSyncStatusCopy({ syncStatus: 'local_only', setupMissing: true })).toContain(
      WORKSPACE_TABLE_MISSING_COPY,
    );
  });

  it('the workspace page uses the gated sync copy', () => {
    const hq = source('components/my-investor/guest-investor-hq.tsx');
    expect(hq).toContain('workspaceSyncStatusCopy');
    expect(hq).not.toContain('workspace table is missing');
  });
});

describe('JQA 007 signed-in save copy and invitation-only removal', () => {
  it('says Saved to your account only when signed in and synced', () => {
    expect(profileSaveNote({ signedIn: true, syncStatus: 'synced' })).toBe(ACCOUNT_SAVE_NOTE);
    expect(profileSaveNote({ signedIn: true, syncStatus: 'error' })).toBe(DEVICE_SAVE_NOTE);
    expect(profileSaveNote({ signedIn: false, syncStatus: 'local_only' })).toBe(DEVICE_SAVE_NOTE);
    expect(ACCOUNT_SAVE_NOTE).toBe('Saved to your account.');
  });

  it('does not keep invitation-only copy anywhere in the web app source', () => {
    expect(MY_TRUSTHUB_INVITE_TITLE).toBe('Create an account with your email.');
    const hits = walk(SRC).filter((file) => /invitation-only/i.test(readFileSync(file, 'utf8')));
    expect(hits).toEqual([]);
    expect(source('components/my-investor/save-firm-button.tsx')).toContain('profileSaveNote');
    expect(source('components/my-investor/guest-investor-hq.tsx')).toContain('profileSaveNote');
  });
});

describe('JQA 011 anonymous visitors are not told they were signed out', () => {
  it('treats Auth session missing as a normal anonymous visit', () => {
    expect(authSessionMissing({ name: 'AuthSessionMissingError', message: 'Auth session missing!' })).toBe(
      true,
    );
    expect(authSessionEnded({ name: 'AuthSessionMissingError', message: 'Auth session missing!' })).toBe(
      false,
    );
    expect(authSessionEnded({ message: 'Auth session missing!' })).toBe(false);
    expect(
      shouldShowSessionEndedNotice({
        hadAuthenticatedSession: false,
        sessionEndedCookie: false,
        deliberateSignOut: false,
      }),
    ).toBe(false);
    expect(investorSessionNoticeMessage(null)).toBeNull();
  });

  it('shows the signed-out notice only after a previous session ends', () => {
    expect(
      shouldShowSessionEndedNotice({
        hadAuthenticatedSession: true,
        sessionEndedCookie: false,
        deliberateSignOut: false,
      }),
    ).toBe(true);
    expect(
      shouldShowSessionEndedNotice({
        hadAuthenticatedSession: false,
        sessionEndedCookie: true,
        deliberateSignOut: false,
      }),
    ).toBe(true);
    expect(
      shouldShowSessionEndedNotice({
        hadAuthenticatedSession: true,
        sessionEndedCookie: false,
        deliberateSignOut: true,
      }),
    ).toBe(false);
    const middleware = source('lib/supabase/middleware.ts');
    expect(middleware).toContain('hasSupabaseAuthCookies');
    expect(middleware).toContain("if (!isSupabaseConfigured() || !hasSupabaseAuthCookies(request))");
    expect(middleware.indexOf('hasSupabaseAuthCookies(request)')).toBeLessThan(
      middleware.indexOf('ith-session-ended'),
    );
  });
});

describe('JQA 012 password sign-in after an anonymous load', () => {
  it('verifies the new session, imports guest research, and clears the signed-out notice', () => {
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_B);
    holdGuestClaimUntilVerified();
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_B.slug]);

    allowGuestClaimAfterVerification();
    handleInvestorAuthIdentity(ACCOUNT_A);
    expect(listSavedFirms().map((row) => row.slug)).toContain(FIRM_B.slug);
    expect(localStorage.getItem(accountSavedFirmsKey(ACCOUNT_A)) ?? '').toContain(FIRM_B.slug);

    const provider = source('components/my-investor/my-investor-provider.tsx');
    expect(provider).toContain('verifyAndApplySignedIn');
    expect(provider).toContain("event === 'SIGNED_IN'");
    expect(provider).toContain("event === 'TOKEN_REFRESHED'");
    expect(provider).toContain("prev === 'session_revoked' ? null : prev");
    expect(provider).toContain('allowGuestClaimAfterVerification');
  });
});

describe('JQA 010 missing workspace table stays device-only until a write succeeds', () => {
  it('does not report synced or account-save copy before the cloud write confirms', async () => {
    expect(syncStatusAfterPush({ result: 'error', setupMissing: true })).toBe('local_only');
    expect(syncStatusAfterPush({ result: 'skipped', setupMissing: true })).toBe('local_only');
    expect(syncStatusAfterPush({ result: 'ok', setupMissing: true })).toBe('synced');
    expect(profileSaveNote({ signedIn: true, syncStatus: 'local_only' })).toBe(DEVICE_SAVE_NOTE);
    expect(profileSaveNote({ signedIn: true, syncStatus: 'syncing' })).toBe(DEVICE_SAVE_NOTE);
    expect(workspaceSyncStatusCopy({ syncStatus: 'local_only', setupMissing: true })).not.toContain(
      'synced',
    );

    handleInvestorAuthIdentity(ACCOUNT_A);
    saveFirm(FIRM_A);
    pushState.error = 'upsert_failed';
    expect(await pushMyInvestorWorkspace(ACCOUNT_A)).toBe('error');
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_A.slug]);

    const provider = source('components/my-investor/my-investor-provider.tsx');
    expect(provider).toContain('registerMyInvestorSyncResult');
    expect(provider).toContain('syncStatusAfterPush');
    expect(provider).not.toMatch(/syncStatus: prev\.syncStatus === 'error' \? 'error' : 'synced'/);
  });
});

describe('JQA 013 re-sign-in after a rejected session uploads the imported firm', () => {
  it('unblocks cloud writes, upserts the claimed guest firm, and restores it from the cloud on reload', async () => {
    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_B);
    holdGuestClaimUntilVerified();
    handleInvestorAuthIdentity(ACCOUNT_A);
    resetUiAfterUnauthorizedWorkspace(ACCOUNT_A);
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_B.slug]);
    expect(myInvestorCloudPushesBlocked()).toBe(true);

    allowGuestClaimAfterVerification();
    resetMyInvestorCloudPushGate();
    handleInvestorAuthIdentity(ACCOUNT_A);
    expect(listSavedFirms().map((row) => row.slug)).toContain(FIRM_B.slug);
    expect(myInvestorCloudPushesBlocked()).toBe(false);

    const uploaded = await pullMyInvestorWorkspace(ACCOUNT_A);
    expect(uploaded).toBe('pushed_local');
    expect(cloud.upserts.length).toBeGreaterThan(0);
    expect(cloud.upserts.some((row) => row.savedFirms?.some((firm) => firm.slug === FIRM_B.slug))).toBe(
      true,
    );
    expect(syncStatusAfterPull({ result: uploaded })).toBe('synced');
    expect(syncStatusAfterPull({ result: 'skipped' })).toBe('local_only');

    setMyInvestorStorageIdentity(null);
    clearAccountPartition(localStorage, ACCOUNT_A);
    handleInvestorAuthIdentity(ACCOUNT_A);
    expect(listSavedFirms().map((row) => row.slug)).not.toContain(FIRM_B.slug);
    const restored = await pullMyInvestorWorkspace(ACCOUNT_A);
    expect(restored).toBe('applied_remote');
    expect(listSavedFirms().map((row) => row.slug)).toContain(FIRM_B.slug);

    const provider = source('components/my-investor/my-investor-provider.tsx');
    expect(provider).toContain('resetMyInvestorCloudPushGate');
    expect(provider).toContain('clearSessionEndedCookie');
    expect(provider).toContain('syncStatusAfterPull');
    expect(provider).toContain('signInGeneration');
  });
});

describe('JQA 014 client-only expired session still explains the sign-out', () => {
  it('shows the notice after a previously verified session and stays quiet for a first visit', () => {
    expect(verifiedSessionMarkerPresent()).toBe(false);
    expect(
      shouldShowSessionEndedNotice({
        hadAuthenticatedSession: false,
        sessionEndedCookie: false,
        deliberateSignOut: false,
        previouslyVerifiedSession: verifiedSessionMarkerPresent(),
      }),
    ).toBe(false);
    expect(authSessionMissing({ name: 'AuthSessionMissingError', message: 'Auth session missing!' })).toBe(
      true,
    );

    markVerifiedSessionInThisBrowser();
    expect(localStorage.getItem(VERIFIED_SESSION_KEY)).toBe('1');
    expect(
      shouldShowSessionEndedNotice({
        hadAuthenticatedSession: false,
        sessionEndedCookie: false,
        deliberateSignOut: false,
        previouslyVerifiedSession: verifiedSessionMarkerPresent(),
      }),
    ).toBe(true);

    handleInvestorAuthIdentity(null);
    saveFirm(FIRM_B);
    const next = resetUiAfterExpiredSession(ACCOUNT_A);
    expect(investorSessionNoticeMessage(next.notice)).toBe(SESSION_REVOKED_EXPLANATION);
    expect(listSavedFirms().map((row) => row.slug)).toEqual([FIRM_B.slug]);

    clearVerifiedSessionMarker();
    expect(verifiedSessionMarkerPresent()).toBe(false);
    expect(
      shouldShowSessionEndedNotice({
        hadAuthenticatedSession: false,
        sessionEndedCookie: false,
        deliberateSignOut: true,
        previouslyVerifiedSession: true,
      }),
    ).toBe(false);

    const provider = source('components/my-investor/my-investor-provider.tsx');
    expect(provider).toContain('markVerifiedSessionInThisBrowser');
    expect(provider).toContain('verifiedSessionMarkerPresent');
    expect(provider).toContain('clearVerifiedSessionMarker');
    expect(provider).toContain('sessionEndedAtLoad');
    expect(provider).not.toMatch(
      /sessionEndedCookiePresent\(document\.cookie\)\) \{\s*document\.cookie = clearSessionEndedCookie\(\);\s*recoverExpiredSession/,
    );
  });
});

describe('JQA 010 save and remove notes wait for the cloud write', () => {
  it('keeps device copy until the write confirms and after a failed write', () => {
    expect(profileSaveNote({ signedIn: true, syncStatus: 'synced' })).toBe(ACCOUNT_SAVE_NOTE);
    expect(profileSaveNote({ signedIn: true, syncStatus: 'syncing' })).toBe(DEVICE_SAVE_NOTE);
    expect(confirmedSaveNote({ signedIn: true, writeConfirmed: false })).toBe(DEVICE_SAVE_NOTE);
    expect(confirmedSaveNote({ signedIn: true, writeConfirmed: true })).toBe(ACCOUNT_SAVE_NOTE);
    expect(confirmedRemoveNote({ signedIn: true, writeConfirmed: false })).toBe(DEVICE_REMOVE_NOTE);
    expect(confirmedRemoveNote({ signedIn: true, writeConfirmed: true })).toBe(ACCOUNT_REMOVE_NOTE);

    const button = source('components/my-investor/save-firm-button.tsx');
    const hq = source('components/my-investor/guest-investor-hq.tsx');
    expect(button).toContain('waitForMyInvestorCloudWrite');
    expect(button).toContain('confirmedSaveNote');
    expect(button).toContain('confirmedRemoveNote');
    expect(hq).toContain('waitForMyInvestorCloudWrite');
    expect(hq).toContain('confirmedSaveNote');
  });
});
