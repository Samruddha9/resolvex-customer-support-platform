import { useState } from "react";
import { Compass } from "lucide-react";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { Link } from "../../app/navigation";
import { Input, Select } from "../../components/ui/controls";
const field = "flex flex-col gap-space-1";
const label = "font-body text-body-medium text-on-card";

export default function WorkspaceSettingsScreen() {
  const [emailNotifs, setEmailNotifs] = useState(true);
  const [faqEnabled, setFaqEnabled] = useState(true);
  const [saved, setSaved] = useState(false);

  return (
    <DashboardLayout title="Workspace Settings" showNotifications={false} navSections={["workspace", "administration"]}>
      <div className="max-w-4xl w-full mx-auto flex flex-col gap-space-6">
        <header>
          <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Workspace Settings</h1>
          <p className="font-body text-body-md text-secondary-text">Configure your Northstar Electronics profile, customer portal branding, and regional defaults.</p>
        </header>

        <section className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
          <h2 className="font-card text-card-heading text-on-card">Business profile</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-space-4">
            <label className={field}>
              <span className={label}>Business name</span>
              <Input type="text" defaultValue="Northstar Electronics" />
            </label>
            <label className={field}>
              <span className={label}>Business type</span>
              <Select defaultValue="Online Retail / E-commerce">
                <option>Online Retail / E-commerce</option>
                <option>Professional Services</option>
                <option>Software &amp; Digital Products</option>
              </Select>
            </label>
            <label className={field}>
              <span className={label}>Support email</span>
              <Input type="email" defaultValue="support@northstarelectronics.com" />
            </label>
            <label className={field}>
              <span className={label}>Business phone</span>
              <Input type="tel" defaultValue="+1 (555) 234-8910" className="tabular-nums" />
            </label>
          </div>
        </section>

        <section className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-card text-card-heading text-on-card">Public portal branding</h2>
              <p className="font-support text-support-md text-secondary-text">Customize how your customer-facing support portal appears.</p>
            </div>
            <Link to="/support/northstar-electronics" className="font-support text-support-sm text-primary hover:underline">Preview portal</Link>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-space-4 items-center">
            <div className="flex items-center gap-space-4">
              <div className="w-12 h-12 rounded bg-primary-navy text-on-primary-navy flex items-center justify-center shrink-0">
                <Compass className="w-6 h-6" aria-hidden="true" />
              </div>
              <div>
                <p className="font-body text-body-medium text-on-card">Portal logo</p>
                <button type="button" disabled title="Logo upload is coming soon" className="font-support text-support-sm text-secondary-text cursor-not-allowed">
                  Upload new logo <span className="text-secondary-text">(soon)</span>
                </button>
              </div>
            </div>
            <label className={field}>
              <span className={label}>Primary brand accent</span>
              <div className="flex items-center gap-space-2">
                <span className="w-8 h-8 rounded bg-primary border border-border shrink-0" />
                <Input type="text" defaultValue="#2563EB" className="tabular-nums" />
              </div>
            </label>
          </div>
        </section>

        <section className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
          <h2 className="font-card text-card-heading text-on-card">Regional &amp; workspace preferences</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-space-4">
            <label className={field}>
              <span className={label}>Timezone</span>
              <Select defaultValue="America/New_York">
                <option>America/New_York</option>
                <option>America/Chicago</option>
                <option>Europe/London</option>
              </Select>
            </label>
            <label className={field}>
              <span className={label}>Date format</span>
              <Select defaultValue="MMM DD, YYYY">
                <option>MMM DD, YYYY</option>
                <option>DD/MM/YYYY</option>
                <option>YYYY-MM-DD</option>
              </Select>
            </label>
            <label className={field}>
              <span className={label}>Default ticket priority</span>
              <Select defaultValue="medium">
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </Select>
            </label>
          </div>

          <div className="pt-space-4 border-t border-border flex flex-col gap-space-2">
            <label className="flex items-center justify-between py-space-1 cursor-pointer">
              <span className="font-body text-body-md text-on-card">Send email notifications for new customer tickets</span>
              <input type="checkbox" checked={emailNotifs} onChange={(e) => setEmailNotifs(e.target.checked)} className="rounded border-border-strong text-primary focus:ring-primary w-5 h-5" />
            </label>
            <label className="flex items-center justify-between py-space-1 cursor-pointer">
              <span className="font-body text-body-md text-on-card">Enable FAQ &amp; knowledge base section on public portal</span>
              <input type="checkbox" checked={faqEnabled} onChange={(e) => setFaqEnabled(e.target.checked)} className="rounded border-border-strong text-primary focus:ring-primary w-5 h-5" />
            </label>
          </div>
        </section>

        <div className="flex items-center justify-end gap-space-2 pb-space-8">
          <Link to="/dashboard" className="rounded border border-border bg-card px-space-4 py-space-2 font-label text-label-lg text-on-card hover:bg-subtle">Cancel</Link>
          <button type="button" onClick={() => setSaved(true)} className="rounded bg-primary text-on-primary px-space-6 py-space-2 font-label text-label-lg hover:bg-primary-hover">
            {saved ? "Saved" : "Save changes"}
          </button>
        </div>
      </div>
    </DashboardLayout>
  );
}
