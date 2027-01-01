import { PageShell } from '@/components/page-shell';
import { pageMetadata } from '@/lib/seo';
import { readRequestHost } from '@/lib/request-host';

export async function generateMetadata() {
  return pageMetadata({
    title: 'Privacy',
    path: '/privacy',
    host: await readRequestHost(),
  });
}

export default function PrivacyPage() {
  return (
    <PageShell
      eyebrow="Legal"
      title="Privacy"
      lead="Task 001 does not collect accounts or financial documents. Future personal data will be treated as sensitive."
    >
      <div className="max-w-3xl space-y-4 text-sm leading-relaxed">
        <p className="text-sm text-slate-600">Effective date: January 1, 2027</p>
        <p>
          We will not request brokerage or bank credentials. Uploaded statements, if introduced,
          will be stored with least-privilege access and will not be logged in application
          output.
        </p>
        <p>
          Server credentials stay on the server. Public environment variables never include
          service-role keys or database URLs.
        </p>
        <h2 className="text-base font-semibold text-foreground">Analytics and cookies</h2>
        <p>
          When analytics is turned on, we use PostHog for product analytics and session recording.
          We do not show a separate analytics popup. Events can include pages viewed, clicks,
          device and browser info, and an anonymous id stored in local storage and a cookie.
          Signed-in accounts are associated with an opaque account identifier, not an email or
          name. Email addresses, search text, sign-in fields, and sensitive URL parameters,
          including a short authentication code, are removed before an event is sent. Text typed
          into name, email, phone, street address, password, and payment fields is masked in
          session recordings. Displayed emails and private notes are masked. Admin screens and
          sign-in callback routes are not collected. This site does not set how long events are
          kept. Retention follows the PostHog project settings. Do Not Track and Global Privacy
          Control turn analytics off. This disclosure is not a record of visitor consent. A cookie
          banner is not shown.
        </p>
      </div>
    </PageShell>
  );
}
