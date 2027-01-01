'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { AuthChangeEvent, Session, User } from '@supabase/supabase-js';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import { isSupabaseConfigured, missingPublicSupabaseEnvNames } from '@/lib/supabase/config';
import {
  accountFlightApplies,
  authSessionEnded,
  authSessionMissing,
  authSessionRejected,
  captureAccountFlight,
  shouldShowSessionEndedNotice,
} from '@/lib/my-investor/account-upload';
import { ACCOUNT_PLAN_RELEASE_COOKIE } from '@/lib/my-investor/account-plan-release-cookie';
import {
  applyExternalAuthStorageEvent,
  applyServerAccountPlanRelease,
  clearReleasedAccountMarker,
  handleInvestorAuthIdentity,
  releasedAccountMatchesActive,
} from '@/lib/my-investor/account-tab';
import { activeAccountPartition, isOpaqueAccountId } from '@/lib/my-investor/device-partition';
import {
  identityCheckFinished,
  markIdentityCheckFinished,
  markIdentityCheckPending,
} from '@/lib/my-investor/plan-owner';
import {
  clearSessionEndedCookie,
  clearVerifiedSessionMarker,
  markVerifiedSessionInThisBrowser,
  resetUiAfterAccountDeletion,
  resetUiAfterExpiredSession,
  resetUiAfterUnauthorizedWorkspace,
  sessionEndedCookiePresent,
  verifiedSessionMarkerPresent,
  type InvestorSessionNotice,
} from '@/lib/my-investor/session-recovery';
import {
  allowGuestClaimAfterVerification,
  discardGuestClaimBackup,
  getMyInvestorStorageMode,
  holdGuestClaimUntilVerified,
  registerMyInvestorCloudPush,
} from '@/lib/my-investor/storage';
import { syncStatusAfterPull, syncStatusAfterPush } from '@/lib/my-investor/save-copy';
import {
  cancelMyInvestorCloudPush,
  pullMyInvestorWorkspace,
  registerMyInvestorAuthRejected,
  registerMyInvestorSyncResult,
  resetMyInvestorCloudPushGate,
  scheduleMyInvestorCloudPush,
  type SyncPullResult,
} from '@/lib/my-investor/sync';

export type WorkspaceStorageInfo = {
  mode: 'guest' | 'signed_in';
  syncStatus: 'idle' | 'syncing' | 'synced' | 'local_only' | 'error';
  lastPull?: SyncPullResult;
  setupMissing?: boolean;
};

type MyInvestorContextValue = {
  user: User | null;
  loading: boolean;
  configured: boolean;
  missingEnv: string[];
  workspaceStorage: WorkspaceStorageInfo;
  sessionNotice: InvestorSessionNotice | null;
  signOutLocal: () => Promise<void>;
  completeAccountDeletion: (accountId: string) => Promise<void>;
};

const MyInvestorContext = createContext<MyInvestorContextValue | null>(null);

export function MyInvestorProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [configured] = useState(() => isSupabaseConfigured());
  const [missingEnv] = useState(() => missingPublicSupabaseEnvNames());
  const [sessionNotice, setSessionNotice] = useState<InvestorSessionNotice | null>(null);
  const [workspaceStorage, setWorkspaceStorage] = useState<WorkspaceStorageInfo>({
    mode: 'guest',
    syncStatus: 'local_only',
  });
  const sessionRejected = useRef(false);
  const sessionVerified = useRef(false);
  const deliberateSignOut = useRef(false);
  const hadAuthenticatedSession = useRef(false);
  const signInGeneration = useRef(0);
  const sessionEndedAtLoad = useRef(false);

  if (typeof window !== 'undefined' && configured && !identityCheckFinished()) {
    markIdentityCheckPending();
  }

  const dropToGuest = useCallback((notice: InvestorSessionNotice | null) => {
    sessionRejected.current = notice === 'session_revoked';
    setUser(null);
    setLoading(false);
    setWorkspaceStorage({ mode: 'guest', syncStatus: 'local_only' });
    if (notice) setSessionNotice(notice);
  }, []);

  const recoverUnauthorized = useCallback(
    async (accountId: string | null | undefined) => {
      const generation = signInGeneration.current;
      const supabase = createBrowserSupabaseClient();
      await supabase?.auth.signOut();
      if (generation !== signInGeneration.current) return;
      resetUiAfterUnauthorizedWorkspace(accountId ?? activeAccountPartition());
      dropToGuest('session_revoked');
    },
    [dropToGuest],
  );

  const recoverExpiredSession = useCallback(
    (accountId: string | null | undefined) => {
      resetUiAfterExpiredSession(accountId ?? activeAccountPartition());
      dropToGuest('session_revoked');
    },
    [dropToGuest],
  );

  const sessionEndedSignal = useCallback(() => {
    return (
      sessionEndedAtLoad.current ||
      (typeof document !== 'undefined' && sessionEndedCookiePresent(document.cookie))
    );
  }, []);

  useEffect(() => {
    registerMyInvestorCloudPush((userId, state) => {
      scheduleMyInvestorCloudPush(userId, state);
      setWorkspaceStorage((prev) => ({
        ...prev,
        mode: 'signed_in',
        syncStatus: prev.setupMissing ? 'local_only' : prev.syncStatus === 'error' ? 'error' : 'syncing',
      }));
    });
    registerMyInvestorSyncResult((result) => {
      setWorkspaceStorage((prev) => ({
        ...prev,
        mode: 'signed_in',
        syncStatus: syncStatusAfterPush({ result, setupMissing: prev.setupMissing }),
        setupMissing: result === 'ok' ? false : prev.setupMissing,
      }));
    });
    registerMyInvestorAuthRejected((userId) => {
      void recoverUnauthorized(userId);
    });
    return () => {
      registerMyInvestorCloudPush(null);
      registerMyInvestorSyncResult(null);
      registerMyInvestorAuthRejected(null);
    };
  }, [recoverUnauthorized]);

  useEffect(() => {
    const supabase = createBrowserSupabaseClient();
    if (!supabase) {
      handleInvestorAuthIdentity(null);
      markIdentityCheckFinished();
      const finishLoading = window.setTimeout(() => setLoading(false), 0);
      return () => window.clearTimeout(finishLoading);
    }

    let mounted = true;
    markIdentityCheckPending();
    holdGuestClaimUntilVerified();
    hadAuthenticatedSession.current = verifiedSessionMarkerPresent();
    if (sessionEndedCookiePresent(document.cookie)) {
      sessionEndedAtLoad.current = true;
      document.cookie = clearSessionEndedCookie();
    }

    function applyIdentity(nextUser: User | null) {
      const identity = handleInvestorAuthIdentity(nextUser?.id ?? null);
      const flight = captureAccountFlight();
      if (!nextUser) {
        if (!mounted || !accountFlightApplies(flight)) return;
        setWorkspaceStorage({ mode: 'guest', syncStatus: 'local_only' });
        return;
      }
      if (!mounted) return;
      setWorkspaceStorage({ mode: identity.mode, syncStatus: 'syncing', setupMissing: false });
      void pullMyInvestorWorkspace(nextUser.id).then((result) => {
        if (!mounted || !accountFlightApplies(flight)) return;
        if (result === 'unauthorized') {
          void recoverUnauthorized(nextUser.id);
          return;
        }
        setWorkspaceStorage({
          mode: getMyInvestorStorageMode(),
          syncStatus: syncStatusAfterPull({
            result,
            setupMissing: result === 'setup_missing',
          }),
          lastPull: result,
          setupMissing: result === 'setup_missing',
        });
      });
    }

    async function verifyAndApplySignedIn() {
      const { data, error } = await supabase.auth.getUser();
      if (!mounted) return;
      if (authSessionRejected(error) || (authSessionEnded(error) && hadAuthenticatedSession.current)) {
        const sessionUser = (await supabase.auth.getSession()).data.session?.user ?? null;
        await recoverUnauthorized(sessionUser?.id ?? activeAccountPartition());
        return;
      }
      const next = data.user ?? null;
      if (!next) return;
      sessionRejected.current = false;
      sessionVerified.current = true;
      hadAuthenticatedSession.current = true;
      deliberateSignOut.current = false;
      signInGeneration.current += 1;
      sessionEndedAtLoad.current = false;
      markVerifiedSessionInThisBrowser();
      resetMyInvestorCloudPushGate();
      if (typeof document !== 'undefined') document.cookie = clearSessionEndedCookie();
      allowGuestClaimAfterVerification();
      setSessionNotice((prev) => (prev === 'session_revoked' ? null : prev));
      setUser(next);
      setLoading(false);
      applyIdentity(next);
      discardGuestClaimBackup();
    }

    const flightAtLoad = captureAccountFlight();
    void supabase.auth.getUser().then(async ({ data, error }: { data: { user: User | null }; error: { status?: number; message?: string; code?: string; name?: string } | null }) => {
      if (!mounted || !accountFlightApplies(flightAtLoad)) return;
      if (!authSessionMissing(error) && (authSessionRejected(error) || authSessionEnded(error))) {
        if (
          shouldShowSessionEndedNotice({
            hadAuthenticatedSession: hadAuthenticatedSession.current,
            sessionEndedCookie: sessionEndedSignal(),
            deliberateSignOut: deliberateSignOut.current,
            previouslyVerifiedSession: verifiedSessionMarkerPresent(),
          }) || Boolean(activeAccountPartition())
        ) {
          const sessionUser = (await supabase.auth.getSession()).data.session?.user ?? null;
          await recoverUnauthorized(sessionUser?.id ?? activeAccountPartition());
          return;
        }
      }
      const next = data.user ?? null;
      if (next) {
        await verifyAndApplySignedIn();
        return;
      }
      if (
        shouldShowSessionEndedNotice({
          hadAuthenticatedSession: hadAuthenticatedSession.current,
          sessionEndedCookie: sessionEndedSignal(),
          deliberateSignOut: deliberateSignOut.current,
          previouslyVerifiedSession: verifiedSessionMarkerPresent(),
        })
      ) {
        recoverExpiredSession(activeAccountPartition());
        return;
      }
      setUser(null);
      setLoading(false);
      applyIdentity(null);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event: AuthChangeEvent, session: Session | null) => {
      if (session?.user && (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'INITIAL_SESSION')) {
        if (!sessionVerified.current) {
          void verifyAndApplySignedIn();
          return;
        }
      }
      if (!sessionVerified.current) {
        if (
          !session?.user &&
          (event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED') &&
          shouldShowSessionEndedNotice({
            hadAuthenticatedSession: hadAuthenticatedSession.current,
            sessionEndedCookie: sessionEndedSignal(),
            deliberateSignOut: deliberateSignOut.current,
            previouslyVerifiedSession: verifiedSessionMarkerPresent(),
          })
        ) {
          recoverExpiredSession(activeAccountPartition());
        }
        return;
      }
      if (sessionRejected.current && session?.user) return;
      const nextUser = session?.user ?? null;
      if (!nextUser) {
        if (
          shouldShowSessionEndedNotice({
            hadAuthenticatedSession: hadAuthenticatedSession.current,
            sessionEndedCookie: sessionEndedSignal(),
            deliberateSignOut: deliberateSignOut.current,
            previouslyVerifiedSession: verifiedSessionMarkerPresent(),
          })
        ) {
          recoverExpiredSession(activeAccountPartition());
          return;
        }
        setUser(null);
        setLoading(false);
        applyIdentity(null);
        return;
      }
      void verifyAndApplySignedIn();
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [recoverExpiredSession, recoverUnauthorized, sessionEndedSignal]);

  useEffect(() => {
    function hideReleasedPartition() {
      if (!releasedAccountMatchesActive()) return;
      clearReleasedAccountMarker();
      handleInvestorAuthIdentity(null);
      setUser(null);
      setWorkspaceStorage({ mode: 'guest', syncStatus: 'local_only' });
    }

    function onStorage(event: StorageEvent) {
      if (applyExternalAuthStorageEvent(event.key, event.newValue)) {
        setUser(null);
        setWorkspaceStorage({ mode: 'guest', syncStatus: 'local_only' });
      }
    }

    function onFocus() {
      const released = applyServerAccountPlanRelease(document.cookie, () => {
        document.cookie = `${ACCOUNT_PLAN_RELEASE_COOKIE}=; Path=/; Max-Age=0`;
      });
      if (released) hideReleasedPartition();
    }

    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const signOutLocal = useCallback(async () => {
    const flight = captureAccountFlight();
    cancelMyInvestorCloudPush();
    deliberateSignOut.current = true;
    sessionVerified.current = false;
    clearVerifiedSessionMarker();
    const supabase = createBrowserSupabaseClient();
    await supabase?.auth.signOut();
    if (!accountFlightApplies(flight)) return;
    sessionRejected.current = false;
    hadAuthenticatedSession.current = false;
    setUser(null);
    handleInvestorAuthIdentity(null);
    setWorkspaceStorage({ mode: 'guest', syncStatus: 'local_only' });
  }, []);

  const completeAccountDeletion = useCallback(
    async (accountId: string) => {
      deliberateSignOut.current = true;
      sessionVerified.current = false;
      clearVerifiedSessionMarker();
      const supabase = createBrowserSupabaseClient();
      await supabase?.auth.signOut();
      if (isOpaqueAccountId(accountId)) {
        resetUiAfterAccountDeletion(accountId);
      } else {
        handleInvestorAuthIdentity(null);
      }
      dropToGuest('account_deleted');
    },
    [dropToGuest],
  );

  const value = useMemo<MyInvestorContextValue>(
    () => ({
      user,
      loading,
      configured,
      missingEnv,
      workspaceStorage,
      sessionNotice,
      signOutLocal,
      completeAccountDeletion,
    }),
    [
      user,
      loading,
      configured,
      missingEnv,
      workspaceStorage,
      sessionNotice,
      signOutLocal,
      completeAccountDeletion,
    ],
  );

  return <MyInvestorContext.Provider value={value}>{children}</MyInvestorContext.Provider>;
}

export function useMyInvestor() {
  const ctx = useContext(MyInvestorContext);
  if (!ctx) {
    throw new Error('useMyInvestor must be used within MyInvestorProvider');
  }
  return ctx;
}

export function useMyInvestorOptional() {
  return useContext(MyInvestorContext);
}
