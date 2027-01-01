'use client';

import { useEffect, useState } from 'react';
import {
  deleteInvestorAccountAction,
  exportInvestorAccountAction,
  investorAccountActivityAction,
  recreateInvestorWorkspaceAction,
} from '@/actions/account';
import {
  presentInvestorAccountActivity,
  type ActivityMetric,
} from '@/lib/my-investor/account-activity';
import { rememberReleasedAccount, releaseAccountPartition } from '@/lib/my-investor/account-tab';
import { isOpaqueAccountId } from '@/lib/my-investor/device-partition';
import {
  accountWorkspaceDeleted,
  loadState,
  markAccountWorkspaceRecreated,
} from '@/lib/my-investor/storage';
import { readAccountGeneration } from '@/lib/my-investor/session-storage';
import { runInvestorAccountDelete } from '@/lib/my-investor/account-delete';
import { useMyInvestor } from '@/components/my-investor/my-investor-provider';

export function AccountControls() {
  const { user } = useMyInvestor();
  const accountId = isOpaqueAccountId(user?.id) ? user.id : null;
  const [armed, setArmed] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<ActivityMetric[] | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    void investorAccountActivityAction(accountId).then((result) => {
      if (cancelled) return;
      setMetrics(presentInvestorAccountActivity(result.ok ? result.counts : null));
    });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  if (!accountId) return null;

  async function onExport() {
    if (!accountId) return;
    const cloud = await exportInvestorAccountAction(accountId);
    const body = {
      exportedAt: new Date().toISOString(),
      local: loadState(),
      cloud,
    };
    const blob = new Blob([JSON.stringify(body, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'my-investor-account.json';
    link.click();
    URL.revokeObjectURL(url);
    setMessage(
      cloud.ok ? 'Export downloaded for this account.' : 'Export saved this device copy only.',
    );
  }

  async function onDelete() {
    if (!accountId) return;
    try {
      const result = await runInvestorAccountDelete(accountId, deleteInvestorAccountAction);
      if (!result.ok) {
        setMessage('This account research was not deleted.');
        setArmed(false);
        return;
      }
      rememberReleasedAccount(accountId);
      releaseAccountPartition(accountId);
      setArmed(false);
      setMessage('Research for this account was deleted on this device.');
      setMetrics(presentInvestorAccountActivity(null));
    } catch {
      setMessage('This account research was not deleted.');
      setArmed(false);
    }
  }

  async function onRecreate() {
    if (!accountId) return;
    const result = await recreateInvestorWorkspaceAction(
      accountId,
      loadState(),
      readAccountGeneration(accountId),
    );
    if (!result.ok) {
      setMessage('A new saved-firm list was not started.');
      return;
    }
    markAccountWorkspaceRecreated(accountId, result.generation);
    setMessage('A new saved-firm list was started for this account.');
  }

  return (
    <section className="mt-8 rounded-2xl border border-[var(--ith-border)] bg-white p-5" aria-label="Investor account" data-ph-mask>
      <h2 className="font-serif text-xl text-[var(--ith-navy)]">This Investor account</h2>
      <p className="mt-2 text-sm leading-relaxed">
        Export and delete apply to the signed-in account. Guest research on this device stays in
        place. Delete removes this hub workspace copy. It does not delete the sign-in identity.
      </p>
      {metrics ? (
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm" data-ph-mask>
          {metrics.map((metric) => (
            <li key={metric.id}>
              {metric.label}: {metric.status === 'counted' ? metric.value : 'Unavailable'}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-3">
        <button className="th-btn-secondary" type="button" onClick={() => void onExport()}>
          Export account
        </button>
        {armed ? (
          <button className="th-btn-secondary" type="button" onClick={() => void onDelete()}>
            Confirm delete
          </button>
        ) : (
          <button className="th-btn-secondary" type="button" onClick={() => setArmed(true)}>
            Delete account research
          </button>
        )}
      </div>
      {accountWorkspaceDeleted(accountId) ? (
        <button className="th-btn-secondary mt-4" type="button" onClick={() => void onRecreate()}>
          Start a new saved-firm list
        </button>
      ) : null}
      {message ? <p className="mt-3 text-sm" role="status">{message}</p> : null}
    </section>
  );
}
