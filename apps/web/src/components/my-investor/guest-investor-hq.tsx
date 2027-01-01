'use client';

import { FormEvent, useEffect, useState } from 'react';
import { SavedFirms } from '@/components/my-investor/saved-firms';
import { AccountControls } from '@/components/my-investor/account-controls';
import { useMyInvestor } from '@/components/my-investor/my-investor-provider';
import {
  AUTH_LINK_INVALID_MESSAGE,
  investorAuthLinkFailed,
  stripInvestorAuthParams,
} from '@/lib/my-investor/auth-error';
import { investorSessionNoticeMessage } from '@/lib/my-investor/session-recovery';
import {
  confirmedSaveNote,
  profileSaveNote,
  workspaceSyncStatusCopy,
} from '@/lib/my-investor/save-copy';
import { saveFirm } from '@/lib/my-investor/storage';
import { waitForMyInvestorCloudWrite } from '@/lib/my-investor/sync';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';

export function GuestInvestorHq() {
  const { user, loading, configured, missingEnv, workspaceStorage, sessionNotice, signOutLocal } =
    useMyInvestor();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [authLinkFailed, setAuthLinkFailed] = useState(false);
  const [message, setMessage] = useState<string | null>(
    configured
      ? null
      : `Signed-in accounts need ${missingEnv.join(', ') || 'NEXT_PUBLIC_SUPABASE_URL'}. Guest research stays on this device.`,
  );

  useEffect(() => {
    function applyAuthErrorFromUrl() {
      const failed = investorAuthLinkFailed(window.location.search, window.location.hash);
      if (!failed) return;
      setAuthLinkFailed(true);
      const next = stripInvestorAuthParams(window.location.href);
      window.history.replaceState(window.history.state, '', next);
    }

    applyAuthErrorFromUrl();
    const retry = window.setTimeout(applyAuthErrorFromUrl, 0);
    window.addEventListener('hashchange', applyAuthErrorFromUrl);
    window.addEventListener('popstate', applyAuthErrorFromUrl);
    return () => {
      window.clearTimeout(retry);
      window.removeEventListener('hashchange', applyAuthErrorFromUrl);
      window.removeEventListener('popstate', applyAuthErrorFromUrl);
    };
  }, []);

  async function onMagicLink(event: FormEvent) {
    event.preventDefault();
    const response = await fetch('/api/auth/magic-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, next: '/my-investor-trust-hub' }),
    });
    const body = (await response.json()) as { error?: string; missingEnv?: string[] };
    if (!response.ok) {
      setMessage(
        body.missingEnv?.length
          ? `Sign-in needs ${body.missingEnv.join(', ')}.`
          : (body.error ?? 'Could not send the sign-in link.'),
      );
      return;
    }
    setMessage('Check your email for the sign-in link.');
  }

  async function onPassword(event: FormEvent) {
    event.preventDefault();
    const supabase = createBrowserSupabaseClient();
    if (!supabase) {
      setMessage(`Sign-in needs ${missingEnv.join(', ')}.`);
      return;
    }
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setMessage(error ? 'Could not sign in.' : 'Signed in.');
  }

  const notice = investorSessionNoticeMessage(sessionNotice);

  return (
    <div>
      {authLinkFailed ? (
        <div className="mb-4 rounded-2xl border border-[var(--ith-border)] bg-white p-4" role="alert">
          <p className="text-sm text-slate-800">{AUTH_LINK_INVALID_MESSAGE}</p>
          <p className="mt-2 text-sm text-slate-700">
            Enter your email below to send a new sign-in link.
          </p>
        </div>
      ) : null}
      {notice ? (
        <p className="mb-4 text-sm text-slate-800" role="status">
          {notice}
        </p>
      ) : null}
      <p className="text-sm text-slate-700">
        {loading
          ? 'Checking this browser for a signed-in account.'
          : user
            ? 'Signed in. Research for this account stays on this account key.'
            : 'Guest mode. Research stays on this device.'}
      </p>
      <p className="mt-2 text-sm text-slate-700">{workspaceSyncStatusCopy(workspaceStorage)}</p>
      {!configured ? (
        <p className="mt-2 text-sm" role="status">
          Guest mode is on because these environment names are missing:{' '}
          {missingEnv.join(', ') || 'NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY'}.
        </p>
      ) : null}

      <section aria-labelledby="saved-firms" className="mt-6" data-ph-mask>
        <h2 id="saved-firms" className="font-serif text-2xl text-[var(--ith-navy)]">Saved firms</h2>
        <p className="mt-2 text-sm text-slate-700">
          Saved firms are research only. Saving does not create a Watch and does not contact a firm.
        </p>
        <div className="mt-4" data-ph-mask>
          <SavedFirms />
        </div>
        <form
          className="mt-4 space-y-3"
          data-ph-mask
          onSubmit={(event) => {
            event.preventDefault();
            const outcome = saveFirm({
              slug: slug.trim(),
              name: name.trim() || slug.trim(),
              crd: null,
              kind: 'official_firm',
            });
            if (!outcome.ok) {
              setMessage(outcome.error);
              return;
            }
            const signedIn = Boolean(user);
            setMessage(profileSaveNote({ signedIn, syncStatus: 'syncing' }));
            if (!signedIn) return;
            void waitForMyInvestorCloudWrite().then((result) => {
              setMessage(confirmedSaveNote({ signedIn: true, writeConfirmed: result === 'ok' }));
            });
          }}
        >
          <label className="block text-sm" htmlFor="investor-save-slug">
            Firm slug
            <input
              id="investor-save-slug"
              name="slug"
              className="mt-1 block w-full rounded-lg border border-[var(--ith-border)] px-3 py-2"
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
              data-ph-mask
            />
          </label>
          <label className="block text-sm" htmlFor="investor-save-name">
            Firm name
            <input
              id="investor-save-name"
              name="name"
              className="mt-1 block w-full rounded-lg border border-[var(--ith-border)] px-3 py-2"
              value={name}
              onChange={(event) => setName(event.target.value)}
              data-ph-mask
            />
          </label>
          <button className="th-btn-secondary" type="submit">
            Save firm
          </button>
        </form>
      </section>

      {user ? (
        <>
          <AccountControls />
          <button
            className="th-btn-secondary mt-4"
            type="button"
            onClick={() => void signOutLocal()}
          >
            Sign out
          </button>
        </>
      ) : (
        <form className="mt-6 space-y-3" data-ph-mask onSubmit={(event) => void onMagicLink(event)}>
          <label className="block text-sm" htmlFor="investor-account-email">
            Email
            <input
              id="investor-account-email"
              name="email"
              type="email"
              autoComplete="username"
              className="mt-1 block w-full rounded-lg border border-[var(--ith-border)] px-3 py-2"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              data-ph-mask
            />
          </label>
          <button className="th-btn-primary" type="submit" disabled={!configured}>
            {authLinkFailed ? 'Send a new sign-in link' : 'Email a sign-in link'}
          </button>
          <label className="block text-sm" htmlFor="investor-account-password">
            Password
            <input
              id="investor-account-password"
              name="password"
              type="password"
              autoComplete="current-password"
              className="mt-1 block w-full rounded-lg border border-[var(--ith-border)] px-3 py-2"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              data-ph-mask
            />
          </label>
          <button
            className="th-btn-secondary"
            type="button"
            disabled={!configured}
            onClick={(event) => void onPassword(event)}
          >
            Sign in
          </button>
        </form>
      )}
      {message ? <p className="mt-3 text-sm" role="status">{message}</p> : null}
    </div>
  );
}
