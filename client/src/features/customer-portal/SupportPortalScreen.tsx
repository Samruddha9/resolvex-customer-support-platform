import { useState, type FormEvent } from "react";
import { ArrowRight, Compass, Headphones, MessageSquarePlus, Search } from "lucide-react";
import { CustomerPortalLayout } from "../../layouts/CustomerPortalLayout";
import { Link, useNavigate } from "../../app/navigation";
import { Input } from "../../components/ui/controls";
const faqs = [
  {
    q: "How long do refunds take to process?",
    a: "Approved refunds are issued within 2 business days and appear on your original payment method in 3–5 business days.",
  },
  {
    q: "What should I do if an item arrives damaged?",
    a: "Submit a request with your order number and photos of the packaging and serial label so we can ship a replacement.",
  },
  {
    q: "Where can I download my VAT or tax invoice?",
    a: "Your invoice is attached to your shipping confirmation email, or you can request a PDF copy using your order reference.",
  },
  {
    q: "Do I need an account to track my ticket?",
    a: "No. Every request receives a secure tracking link sent directly to your email address.",
  },
];

export default function SupportPortalScreen() {
  const navigate = useNavigate();
  const [ticketRef, setTicketRef] = useState("RX-00248");

  const trackTicket = (e: FormEvent) => {
    e.preventDefault();
    const ref = ticketRef.trim() || "RX-00248";
    navigate(`/support/ticket/${encodeURIComponent(ref)}`);
  };

  return (
    <CustomerPortalLayout>
      {/* Hero banner */}
      <section className="bg-primary-navy text-on-primary-navy py-space-12 px-space-4 lg:px-space-8">
        <div className="max-w-3xl mx-auto text-center flex flex-col items-center gap-space-4">
          <span className="rounded-full bg-primary/25 text-pale-blue px-space-4 py-1 font-support text-support-sm">
            Northstar Electronics Customer Care
          </span>
          <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-primary-navy text-balance">
            How can we help you today?
          </h1>
          <p className="font-body text-body-lg text-pale-blue max-w-xl text-pretty">
            Submit a support request without creating an account, or check the live status of an existing ticket using your reference number.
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
                  Need help with an order, refund, damaged item, or invoice? Send us the details and receive a tracking link immediately.
                </p>
              </div>
            </div>
            <div>
              <Link
                to="/support/northstar-electronics/submit"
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
                <Search className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="flex flex-col gap-space-1">
                <h2 className="font-section text-section-heading text-on-card">Track an existing request</h2>
                <p className="font-body text-body-md text-secondary-text">
                  Already have a ticket reference like RX-00248? View agent replies, upload photos, and follow progress.
                </p>
              </div>
            </div>
            <form onSubmit={trackTicket} className="flex flex-col sm:flex-row gap-space-2">
              <Input
                type="text"
                placeholder="Ticket ID (e.g. RX-00248)"
                value={ticketRef}
                onChange={(e) => setTicketRef(e.target.value)}
                aria-label="Ticket reference number"
                className="flex-1 bg-surface"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center rounded bg-primary-navy text-on-primary-navy px-space-4 py-space-2 font-label text-label-lg hover:opacity-95 shrink-0"
              >
                Track status
              </button>
            </form>
          </article>
        </section>

        {/* FAQ */}
        <section className="rounded-md bg-card border border-border p-space-6 lg:p-space-8 flex flex-col gap-space-6">
          <div>
            <h2 className="font-section text-section-heading text-on-card">Frequently asked questions</h2>
            <p className="font-body text-body-md text-secondary-text">
              Quick answers to common Northstar Electronics orders and warranty questions.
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
                Email <span className="font-medium">support@northstarelectronics.com</span> · Mon–Fri, 9:00 AM – 6:00 PM EST
              </p>
            </div>
          </div>
          <span className="font-support text-support-sm text-on-subtle">Typical first response: under 30 mins</span>
        </section>
      </main>

      <footer className="bg-card border-t border-border py-space-6 px-space-4 lg:px-space-8">
        <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-space-2">
          <span className="font-support text-support-sm text-secondary-text">© 2026 Northstar Electronics. All rights reserved.</span>
          <span className="inline-flex items-center gap-space-1 font-support text-support-sm text-secondary-text">
            <span>Powered by</span>
            <span className="font-label text-primary-navy flex items-center gap-1"><Compass className="w-3.5 h-3.5" aria-hidden="true" />ResolveX</span>
          </span>
        </div>
      </footer>
    </CustomerPortalLayout>
  );
}
