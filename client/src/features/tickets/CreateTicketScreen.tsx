import { useState, type FormEvent } from "react";
import { ArrowLeft, Check, Upload } from "lucide-react";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { Link, useNavigate } from "../../app/navigation";
import { Input, Select, Textarea } from "../../components/ui/controls";
const labelClass = "flex flex-col gap-space-1 font-body text-body-medium text-on-card";

export default function CreateTicketScreen() {
  const navigate = useNavigate();
  const [submitted, setSubmitted] = useState(false);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubmitted(true);
    window.setTimeout(() => navigate("/tickets"), 1200);
  };

  const header = (
    <header className="h-16 bg-card border-b border-border px-space-4 lg:px-space-8 flex items-center justify-between gap-space-4 sticky top-0 z-20">
      <div className="flex items-center gap-space-4">
        <Link to="/tickets" className="inline-flex items-center gap-space-1 rounded border border-border px-space-2 py-1 font-body text-body-medium text-on-card hover:bg-subtle">
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Back</span>
        </Link>
        <span className="font-card text-card-heading text-on-card">Create Ticket</span>
      </div>
      <div className="flex items-center gap-space-2">
        <div className="w-8 h-8 rounded-full bg-primary-navy text-on-primary-navy flex items-center justify-center font-support text-support-sm">AM</div>
        <span className="hidden sm:inline font-body text-body-medium text-on-card">Alex Morgan</span>
      </div>
    </header>
  );

  return (
    <DashboardLayout headerContent={header} navSections={["workspace", "people"]}>
      <div className="max-w-3xl w-full mx-auto flex flex-col gap-space-6">
        <header>
          <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Create support ticket</h1>
          <p className="font-body text-body-md text-secondary-text">Log a new customer issue manually on behalf of a caller or email inquiry.</p>
        </header>

        {submitted ? (
          <div className="rounded-md bg-card border border-border p-space-8 flex flex-col items-center gap-space-3 text-center" role="status">
            <span className="w-12 h-12 rounded-full bg-status-resolved-bg text-status-resolved-text flex items-center justify-center"><Check className="w-6 h-6" aria-hidden="true" /></span>
            <h2 className="font-card text-card-heading text-on-card">Ticket created</h2>
            <p className="font-body text-body-md text-secondary-text">Redirecting you to the ticket inbox…</p>
          </div>
        ) : (
        <form className="rounded-md bg-card border border-border p-space-6 lg:p-space-8 flex flex-col gap-space-6" onSubmit={onSubmit}>
          <div className="flex flex-col gap-space-4 pb-space-6 border-b border-border">
            <div className="flex items-center justify-between">
              <h2 className="font-card text-card-heading text-on-card">Customer details</h2>
              <span className="font-support text-support-sm text-secondary-text">Select existing or enter new</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-space-4">
              <label className={labelClass}>
                <span>Customer name</span>
                <Input type="text" placeholder="e.g. Sarah Johnson" required />
              </label>
              <label className={labelClass}>
                <span>Customer email</span>
                <Input type="email" placeholder="sarah.johnson@gmail.com" required />
              </label>
            </div>
          </div>

          <div className="flex flex-col gap-space-4">
            <h2 className="font-card text-card-heading text-on-card">Issue details</h2>
            <label className={labelClass}>
              <span>Ticket subject</span>
              <Input type="text" placeholder="Brief summary of the customer's issue" required />
            </label>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-space-4">
              <label className={labelClass}>
                <span>Category</span>
                <Select>
                  <option>Order Access</option>
                  <option>Refunds &amp; Billing</option>
                  <option>Shipping &amp; Damage</option>
                  <option>Invoices</option>
                </Select>
              </label>
              <label className={labelClass}>
                <span>Priority</span>
                <Select defaultValue="medium">
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </Select>
              </label>
              <label className={labelClass}>
                <span>Assign agent <span className="text-secondary-text font-normal">(optional)</span></span>
                <Select>
                  <option>Unassigned</option>
                  <option>Priya Sharma</option>
                  <option>Jordan Lee</option>
                  <option>Alex Morgan</option>
                </Select>
              </label>
            </div>

            <label className={labelClass}>
              <span>Description</span>
              <Textarea rows={5} placeholder="Include order numbers, error messages, or steps already discussed with the customer..." required />
            </label>

            <div className="rounded border border-dashed border-border-strong bg-surface p-space-4 flex items-center justify-between gap-space-4">
              <div className="flex items-center gap-space-2">
                <Upload className="w-5 h-5 text-secondary-text" aria-hidden="true" />
                <div>
                  <p className="font-body text-body-medium text-on-surface">Attach supporting files <span className="text-secondary-text font-normal">(optional)</span></p>
                  <p className="font-support text-support-sm text-secondary-text">PDF, PNG, or JPG up to 10 MB</p>
                </div>
              </div>
              <button type="button" disabled title="File attachments are coming soon" className="rounded border border-border bg-card px-space-4 py-space-2 font-label text-label-lg text-secondary-text cursor-not-allowed opacity-60">
                Browse files <span className="font-support text-support-sm">(soon)</span>
              </button>
            </div>
          </div>

          <div className="pt-space-4 border-t border-border flex items-center justify-end gap-space-2">
            <Link to="/tickets" className="rounded border border-border bg-card px-space-4 py-space-2 font-label text-label-lg text-on-card hover:bg-subtle">Cancel</Link>
            <button type="submit" className="inline-flex items-center gap-space-2 rounded bg-primary text-on-primary px-space-6 py-space-2 font-label text-label-lg hover:bg-primary-hover">
              <Check className="w-4 h-4" aria-hidden="true" />
              <span>Create ticket</span>
            </button>
          </div>
        </form>
        )}
      </div>
    </DashboardLayout>
  );
}
