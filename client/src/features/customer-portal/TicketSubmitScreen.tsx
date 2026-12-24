import { useState, type FormEvent } from "react";
import { CheckCircle2, Paperclip, Send, ShieldCheck } from "lucide-react";
import { CustomerPortalLayout } from "../../layouts/CustomerPortalLayout";
import { Link } from "../../app/navigation";
import { Button } from "../../components/ui/Button";
import { Input, Select, Textarea } from "../../components/ui/controls";
export default function TicketSubmitScreen() {
  const [submitted, setSubmitted] = useState(false);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    // Phase 2: frontend-only demo — ticket creation backend arrives in Phase 5/6.
    setSubmitted(true);
  };

  return (
    <CustomerPortalLayout headerMode="back" backLabel="Back to portal" subtitle="Support Center">
      <main className="flex-1 max-w-2xl w-full mx-auto px-space-4 lg:px-space-8 py-space-8 flex flex-col gap-space-6">
        <header className="flex flex-col gap-space-1">
          <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Submit a support request</h1>
          <p className="font-body text-body-md text-secondary-text">
            No account required. Fill out the form below and we will email your secure tracking link.
          </p>
        </header>

        {submitted && (
          <div className="rounded-md border border-status-resolved bg-status-resolved-bg p-space-6 flex flex-col gap-space-2" role="status">
            <div className="flex items-center gap-space-2">
              <CheckCircle2 className="w-5 h-5 text-status-resolved-text" aria-hidden="true" />
              <h2 className="font-card text-card-heading text-status-resolved-text">Request received — Reference RX-00249</h2>
            </div>
            <p className="font-body text-body-md text-status-resolved-text">
              We sent a confirmation email with your secure tracking link to{" "}
              <span className="font-medium">sarah.johnson@gmail.com</span>. Bookmark your reference number{" "}
              <span className="font-medium tabular-nums">RX-00249</span> to check replies anytime.
            </p>
            <div className="pt-space-2">
              <Link to="/support/ticket/RX-00249" className="inline-flex items-center gap-space-1 font-label text-label-lg text-status-resolved-text underline">
                View your ticket status
              </Link>
            </div>
          </div>
        )}

        <form className="rounded-md bg-card border border-border p-space-6 lg:p-space-8 flex flex-col gap-space-4" onSubmit={onSubmit}>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-space-4">
            <label className="flex flex-col gap-space-1">
              <span className="font-body text-body-medium text-on-card">Full name</span>
              <Input type="text" placeholder="Sarah Johnson" required />
            </label>
            <label className="flex flex-col gap-space-1">
              <span className="font-body text-body-medium text-on-card">Email address</span>
              <Input type="email" placeholder="sarah.johnson@gmail.com" required />
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-space-4">
            <label className="flex flex-col gap-space-1">
              <span className="font-body text-body-medium text-on-card">Category</span>
              <Select required defaultValue="">
                <option value="" disabled>Choose a topic</option>
                <option>Order Access</option>
                <option>Refunds &amp; Billing</option>
                <option>Shipping &amp; Damage</option>
                <option>Invoices</option>
              </Select>
            </label>
            <label className="flex flex-col gap-space-1">
              <span className="font-body text-body-medium text-on-card">Order / reference number <span className="text-secondary-text font-normal">(optional)</span></span>
              <Input type="text" placeholder="e.g. NE-88491" />
            </label>
          </div>

          <label className="flex flex-col gap-space-1">
            <span className="font-body text-body-medium text-on-card">Subject</span>
            <Input type="text" placeholder="Short summary of what you need help with" required />
          </label>

          <label className="flex flex-col gap-space-1">
            <span className="font-body text-body-medium text-on-card">Issue description</span>
            <Textarea rows={5} placeholder="Describe what happened and how we can help..." required />
          </label>

          <div className="rounded border border-dashed border-border-strong bg-surface p-space-4 flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
            <div className="flex items-center gap-space-2">
              <Paperclip className="w-5 h-5 text-secondary-text shrink-0" aria-hidden="true" />
              <div>
                <p className="font-body text-body-medium text-on-surface">Upload supporting files <span className="text-secondary-text font-normal">(optional)</span></p>
                <p className="font-support text-support-sm text-secondary-text">Photos of packaging, receipts, or screenshots (max 10 MB)</p>
              </div>
            </div>
            <Button variant="secondary" size="sm" className="shrink-0" disabled title="File attachments are coming soon">
              Choose file <span className="font-support text-support-sm">(soon)</span>
            </Button>
          </div>

          <div className="flex items-start gap-space-2 rounded bg-subtle p-space-4">
            <ShieldCheck className="w-4 h-4 text-primary shrink-0 mt-0.5" aria-hidden="true" />
            <p className="font-support text-support-md text-on-subtle">
              Your details are used solely to resolve this request with Northstar Electronics and are protected under our privacy policy.
            </p>
          </div>

          <Button type="submit" size="lg" className="w-full">
            <span>Submit request</span>
            <Send className="w-4 h-4" aria-hidden="true" />
          </Button>
        </form>
      </main>

      <footer className="bg-card border-t border-border py-space-6 px-space-4 lg:px-space-8">
        <div className="max-w-2xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-space-2">
          <span className="font-support text-support-sm text-secondary-text">Northstar Electronics Support · support@northstarelectronics.com</span>
          <span className="font-support text-support-sm text-secondary-text">Powered by <span className="font-label text-primary-navy">ResolveX</span></span>
        </div>
      </footer>
    </CustomerPortalLayout>
  );
}
