import { useState, type FormEvent } from "react";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { PriorityBadge } from "../../components/ui/Badge";
import type { Priority } from "../../components/ui/Badge";
import { Select } from "../../components/ui/controls";
import { sampleSlaPolicies } from "../../data/sample";
const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const inputClass =
  "w-full rounded border border-border bg-card px-space-4 py-space-2 font-body text-body-md text-on-card focus:border-primary focus:outline-none focus:ring-2 focus:ring-pale-blue";
const cellInputClass =
  "rounded border border-border bg-card px-space-2 py-1 font-body text-body-md tabular-nums focus:border-primary focus:outline-none focus:ring-2 focus:ring-pale-blue";

export default function SlaSettingsScreen() {
  const [activeDays, setActiveDays] = useState<Set<string>>(new Set(["Mon", "Tue", "Wed", "Thu", "Fri"]));
  const [escalationWarning, setEscalationWarning] = useState(true);
  const [notifyOwner, setNotifyOwner] = useState(true);
  const [saved, setSaved] = useState(false);

  const toggleDay = (d: string) =>
    setActiveDays((prev) => {
      const next = new Set(prev);
      if (next.has(d)) next.delete(d);
      else next.add(d);
      return next;
    });

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2500);
  };

  return (
    <DashboardLayout
      title="SLA & Escalation Settings"
      showNotifications={false}
      navSections={["workspace", "administration"]}
    >
      <div className="max-w-4xl w-full mx-auto flex flex-col gap-space-6">
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
          <div>
            <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">SLA &amp; Escalation Settings</h1>
            <p className="font-body text-body-md text-secondary-text">Set clear response and resolution targets based on your business hours and ticket priority.</p>
          </div>
          <button type="submit" form="sla-form" className="rounded bg-primary text-on-primary px-space-6 py-space-2 font-label text-label-lg hover:bg-primary-hover shrink-0">
            {saved ? "Saved" : "Save changes"}
          </button>
        </header>

        <form id="sla-form" onSubmit={submit} className="contents">
          <section className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
            <div>
              <h2 className="font-card text-card-heading text-on-card">Business hours</h2>
              <p className="font-support text-support-md text-secondary-text">SLA timers pause outside your configured support schedule.</p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-space-4">
              <label className="flex flex-col gap-space-1">
                <span className="font-body text-body-medium text-on-card">Business timezone</span>
                <Select defaultValue="America/New_York (EST)">
                  <option>America/New_York (EST)</option>
                  <option>America/Los_Angeles (PST)</option>
                  <option>Europe/London (GMT)</option>
                </Select>
              </label>
              <label className="flex flex-col gap-space-1">
                <span className="font-body text-body-medium text-on-card">Working hours start</span>
                <input type="time" defaultValue="09:00" className={inputClass} />
              </label>
              <label className="flex flex-col gap-space-1">
                <span className="font-body text-body-medium text-on-card">Working hours end</span>
                <input type="time" defaultValue="18:00" className={inputClass} />
              </label>
            </div>
            <div className="flex flex-col gap-space-2 pt-space-2">
              <span className="font-body text-body-medium text-on-card">Working days</span>
              <div className="flex flex-wrap gap-space-2" role="group" aria-label="Working days">
                {days.map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={activeDays.has(d)}
                    onClick={() => toggleDay(d)}
                    className={`rounded px-space-4 py-1.5 font-support text-support-sm ${activeDays.has(d) ? "bg-primary text-on-primary" : "bg-subtle text-on-subtle"}`}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="rounded-md bg-card border border-border overflow-hidden">
            <div className="px-space-6 py-space-4 border-b border-border">
              <h2 className="font-card text-card-heading text-on-card">Priority-based SLA targets</h2>
              <p className="font-support text-support-md text-secondary-text">Define maximum first-response and resolution times for each priority level.</p>
            </div>
            <table className="w-full text-left border-collapse">
              <thead className="bg-subtle border-b border-border">
                <tr>
                  <th scope="col" className="px-space-6 py-space-2 font-support text-support-sm text-on-subtle">Priority</th>
                  <th scope="col" className="px-space-4 py-space-2 font-support text-support-sm text-on-subtle">First-response target</th>
                  <th scope="col" className="px-space-6 py-space-2 font-support text-support-sm text-on-subtle">Resolution target</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {sampleSlaPolicies.map((p) => (
                  <tr key={p.priority}>
                    <td className="px-space-6 py-space-4"><PriorityBadge priority={p.priority as Priority} /></td>
                    <td className="px-space-4 py-space-4"><input type="text" defaultValue={p.firstResponse} aria-label={`${p.priority} first response`} className={`${cellInputClass} w-32`} /></td>
                    <td className="px-space-6 py-space-4"><input type="text" defaultValue={p.resolution} aria-label={`${p.priority} resolution`} className={`${cellInputClass} ${p.resolution.length > 10 ? "w-36" : "w-32"}`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
            <h2 className="font-card text-card-heading text-on-card">Escalation &amp; breach notifications</h2>
            <label className="flex items-center justify-between gap-space-4 py-space-2 cursor-pointer">
              <div>
                <p className="font-body text-body-medium text-on-card">Escalation warning</p>
                <p className="font-support text-support-md text-secondary-text">Alert the assigned agent 30 minutes before an SLA deadline approaches.</p>
              </div>
              <input type="checkbox" checked={escalationWarning} onChange={(e) => setEscalationWarning(e.target.checked)} className="rounded border-border-strong text-primary focus:ring-primary w-5 h-5" />
            </label>
            <label className="flex items-center justify-between gap-space-4 py-space-2 border-t border-border cursor-pointer">
              <div>
                <p className="font-body text-body-medium text-on-card">Notify workspace owner on SLA breach</p>
                <p className="font-support text-support-md text-secondary-text">Send an immediate in-app and email alert to Alex Morgan when any ticket misses its target.</p>
              </div>
              <input type="checkbox" checked={notifyOwner} onChange={(e) => setNotifyOwner(e.target.checked)} className="rounded border-border-strong text-primary focus:ring-primary w-5 h-5" />
            </label>
          </section>
        </form>
      </div>
    </DashboardLayout>
  );
}
