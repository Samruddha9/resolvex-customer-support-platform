import { ArrowRight, Compass, Headphones, MessageSquarePlus, Mail } from "lucide-react";
import { CustomerPortalLayout } from "../../layouts/CustomerPortalLayout";
import { Link } from "../../app/navigation";
import type { ScreenProps } from "../../app/router";
import { businessDisplayName } from "../../utils/businessName";

const faqs = [
  {
    q: "How long do refunds take to process?",
    a: "Approved refunds are issued within 2 business days and appear on your original payment method in 3–5 business days.",
  },
  {
    q: "What should I do if an item arrives damaged?",
    a: "Submit a request with photos of the packaging and any labels so we can ship a replacement.",
  },
  {
    q: "Where can I download my invoice?",
    a: "Invoices are shared through your ticket conversation — reply to your request and the team will send it to you.",
  },
  {
    q: "Do I need an account to track my ticket?",
    a: "No. Every request receives a secure tracking link shown once when you submit — keep it to follow replies.",
  },
];

/**
 * Public branded support portal (Phase 6E). Branding derives from the
 * :businessSlug route param — there is no public business-profile endpoint,
 * so the slug is humanized for display and used for all portal links.
 * Ticket tracking is link-based only: sessions require the one-time access
 * URL issued at submission or by staff, so no reference lookup exists.
 */
export default function SupportPortalScreen({ params }: ScreenProps) {
  const businessSlug = params.businessSlug ?? "";
  const businessName = businessDisplayName(businessSlug);
  const homePath = `/support/${encodeURIComponent(businessSlug)}`;
  const submitPath = `${homePath}/submit`;

  return (
    <CustomerPortalLayout businessName={businessName} homePath={homePath} submitPath={submitPath}>
      {/* Hero banner */}
      <section className="bg-primary-navy text-on-primary-navy py-space-12 px-space-4 lg:px-space-8">
        <div className="max-w-3xl mx-auto text-center flex flex-col items-center gap-space-4">
          <span className="rounded-full bg-primary/25 text-pale-blue px-space-4 py-1 font-support text-support-sm">
            {businessName} Customer Care
          </span>
          <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-primary-navy text-balance">
            How can we help you today?
          </h1>
          <p className="font-body text-body-lg text-pale-blue max-w-xl text-pretty">
            Submit a support request without creating an account, or open your
            secure tracking link to check the live status of an existing ticket.
          </p>
        </div>
      </section>

      <main className="flex-1 max-w-5xl w-full mx-auto px-space-4 lg:px-space-8 py-space-8 flex flex-col gap-space-8">
        {/* Primary customer actions */}
        <section className="grid grid-cols-1 md:grid-cols-2 gap-space-6">
          <article className="rounded-md bg-card border border-border p-space-6 flex flex-col justify-between gap-space-6">
            <div className="flex flex-col gap-space-4">
              <div className="w-11 h-11 rounded bg-pale-blue text-on-pale-blue flex items-center justify-center">
                <MessageSquarePlus className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="flex flex-col gap-space-1">
                <h2 className="font-section text-section-heading text-on-card">Submit a support request</h2>
                <p className="font-body text-body-md text-secondary-text">
                  Describe your issue and receive a secure tracking link immediately — no account needed.
                </p>
              </div>
            </div>
            <div>
              <Link
                to={submitPath}
                className="inline-flex items-center gap-space-2 rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover"
              >
                <span>Start a new request</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </Link>
            </div>
          </article>

          <article className="rounded-md bg-card border border-border p-space-6 flex flex-col justify-between gap-space-6">
            <div className="flex flex-col gap-space-4">
              <div className="w-11 h-11 rounded bg-subtle text-primary-navy flex items-center justify-center">
                <Mail className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="flex flex-col gap-space-1">
                <h2 className="font-section text-section-heading text-on-card">Track an existing request</h2>
                <p className="font-body text-body-md text-secondary-text">
                  Open the secure tracking link from your confirmation to view agent replies and follow progress. The link is shown once — keep it safe.
                </p>
              </div>
            </div>
            <p className="font-support text-support-sm text-secondary-text">
              Lost your link? Reply to your confirmation or contact the support team for a new one.
            </p>
          </article>
        </section>

        {/* FAQ */}
        <section className="rounded-md bg-card border border-border p-space-6 lg:p-space-8 flex flex-col gap-space-6">
          <div>
            <h2 className="font-section text-section-heading text-on-card">Frequently asked questions</h2>
            <p className="font-body text-body-md text-secondary-text">
              Quick answers to common questions about {businessName} support requests.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-space-6">
            {faqs.map((f) => (
              <div key={f.q} className="flex flex-col gap-space-1">
                <h3 className="font-card text-card-heading text-on-card">{f.q}</h3>
                <p className="font-body text-body-md text-secondary-text">{f.a}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Support contact */}
        <section className="rounded-md bg-subtle border border-border p-space-6 flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
          <div className="flex items-start gap-space-4">
            <span className="w-10 h-10 rounded bg-card border border-border text-primary flex items-center justify-center shrink-0">
              <Headphones className="w-5 h-5" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-card text-card-heading text-on-subtle">Need direct assistance?</h2>
              <p className="font-body text-body-md text-on-subtle">
                Use your ticket's secure conversation to message the {businessName} support team directly.
              </p>
            </div>
          </div>
          <span className="font-support text-support-sm text-on-subtle">Typical first response: under 30 mins</span>
        </section>
      </main>

      <footer className="bg-card border-t border-border py-space-6 px-space-4 lg:px-space-8">
        <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-space-2">
          <span className="font-support text-support-sm text-secondary-text">© 2026 {businessName}. All rights reserved.</span>
          <span className="inline-flex items-center gap-space-1 font-support text-support-sm text-secondary-text">
            <span>Powered by</span>
            <span className="font-label text-primary-navy flex items-center gap-1"><Compass className="w-3.5 h-3.5" aria-hidden="true" />ResolveX</span>
          </span>
        </div>
      </footer>
    </CustomerPortalLayout>
  );
}
