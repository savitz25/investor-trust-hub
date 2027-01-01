import { ComingSoon } from '@ith/ui';
import { Suspense } from 'react';
import { PageShell } from '@/components/page-shell';
import { GuestInvestorHq } from '@/components/my-investor/guest-investor-hq';
import { ReturnToMyTrustHub } from '@/components/my-investor/return-to-my-trusthub';
import {
  MY_TRUSTHUB_ACCOUNT_ENTRY_HREF,
  MY_TRUSTHUB_ACCOUNT_LABEL,
  MY_TRUSTHUB_INVITE_TITLE,
  ONE_ACCOUNT_COPY,
} from '@/lib/my-investor/account-presentation';
import { pageMetadata } from '@/lib/seo';

export const metadata = pageMetadata({
  title: 'My Investor',
  path: '/my-investor-trust-hub',
});

export default function MyHubPage() {
  return (
    <PageShell
      eyebrow="Specialist workspace"
      title="My Investor"
      lead="Your investor research on this device. Saved firms stay in this browser. Signing in keeps that account's research apart from the next person on a shared browser. InvestorTrustHub does not request brokerage credentials."
    >
      <Suspense fallback={null}>
        <ReturnToMyTrustHub />
      </Suspense>

      <div data-ph-mask>
        <GuestInvestorHq />
      </div>

      <section aria-labelledby="one-account" className="mt-10 rounded-2xl border border-[var(--ith-border)] bg-white p-5">
        <h2 id="one-account" className="font-serif text-xl text-[var(--ith-navy)]">One account: {MY_TRUSTHUB_ACCOUNT_LABEL}</h2>
        <p className="mt-2 text-sm leading-relaxed">{ONE_ACCOUNT_COPY}</p>
        <a href={MY_TRUSTHUB_ACCOUNT_ENTRY_HREF} className="th-btn-secondary mt-4" title={MY_TRUSTHUB_INVITE_TITLE}>
          Open {MY_TRUSTHUB_ACCOUNT_LABEL}
        </a>
      </section>

      <div className="mt-10">
        <ComingSoon title="Not available yet">
          <ul className="list-disc space-y-1 pl-5" data-ph-mask>
            <li>Saved professionals</li>
            <li>Saved portfolio snapshots</li>
            <li>Saved retirement assumptions and scenarios</li>
            <li>Uploaded documents with future upload-security controls</li>
            <li>Comparison lists and regulatory-change monitoring</li>
          </ul>
        </ComingSoon>
      </div>
    </PageShell>
  );
}
