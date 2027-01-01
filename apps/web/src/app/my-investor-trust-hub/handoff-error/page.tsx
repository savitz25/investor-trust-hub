import type { Metadata } from 'next';
import Link from 'next/link';

import { PageShell } from '@/components/page-shell';
import { ASK_MY_TRUSTHUB_URL, handoffErrorCopy } from '@/lib/my-investor/linking/handoff-error-copy';

export const metadata: Metadata = {
  title: 'Ask sign-in did not finish — My Investor',
  description: 'The Ask Trust Hub sign-in to Investor Trust Hub did not finish.',
  robots: { index: false, follow: false },
};

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function MyInvestorHandoffErrorPage({ searchParams }: Props) {
  const params = await searchParams;
  const raw = params.reason;
  const reason = typeof raw === 'string' ? raw : null;
  const copy = handoffErrorCopy(reason);

  return (
    <PageShell eyebrow="My Investor" title={copy.title} lead={copy.body}>
      <p className="flex flex-col gap-3 text-sm sm:flex-row sm:items-center sm:gap-2">
        <a
          href={ASK_MY_TRUSTHUB_URL}
          className="inline-flex min-h-11 items-center font-medium text-teal-800 hover:underline"
        >
          Open My TrustHub on Ask Trust Hub
        </a>
        <span className="hidden text-zinc-400 sm:inline" aria-hidden="true">
          ·
        </span>
        <Link
          href="/my-investor-trust-hub"
          className="inline-flex min-h-11 items-center font-medium text-teal-800 hover:underline"
        >
          Sign in to Investor Trust Hub
        </Link>
      </p>
    </PageShell>
  );
}
