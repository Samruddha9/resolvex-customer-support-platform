import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { Link } from "../../app/navigation";
import { StatusPill } from "../../components/ui/Badge";
import { sampleCustomers, sampleTickets } from "../../data/sample";
const avatarTones = ["bg-primary text-on-primary", "bg-subtle text-on-subtle", "bg-status-progress-bg text-status-progress-text"];

export default function CustomerManagementScreen() {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(sampleCustomers[0].id);

  const customers = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sampleCustomers;
    return sampleCustomers.filter((c) => `${c.name} ${c.email}`.toLowerCase().includes(q));
  }, [query]);

  const selected = customers.find((c) => c.id === selectedId) ?? customers[0] ?? sampleCustomers[0];
  const history = useMemo(
    () => sampleTickets.filter((t) => t.customer === selected.name),
    [selected]
  );
  const openCount = history.filter((t) => t.status !== "resolved").length;
  const resolvedCount = history.length - openCount;
  const initials = selected.name.split(" ").map((w) => w[0]).join("");

  return (
    <DashboardLayout title="Customers" showNotifications={false}>
      <div className="max-w-[1440px] w-full mx-auto flex flex-col gap-space-6">
        <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
          <div>
            <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Customer Directory</h1>
            <p className="font-body text-body-md text-secondary-text">View customer profiles, contact details, and complete support history.</p>
          </div>
          <div className="relative flex items-center w-full sm:w-72">
            <Search className="w-4 h-4 text-secondary-text absolute left-space-4 pointer-events-none" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search customers by name or email..."
              aria-label="Search customers"
              className="w-full rounded border border-border bg-card pl-10 pr-space-4 py-space-2 font-body text-body-md text-on-card focus:border-primary focus:outline-none focus:ring-2 focus:ring-pale-blue"
            />
          </div>
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-12 gap-space-6 items-start">
          <div className="lg:col-span-7 rounded-md bg-card border border-border overflow-hidden overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-subtle border-b border-border">
                <tr>
                  <th scope="col" className="px-space-4 py-space-2 font-support text-support-sm text-on-subtle">Customer</th>
                  <th scope="col" className="px-space-4 py-space-2 font-support text-support-sm text-on-subtle">Email</th>
                  <th scope="col" className="px-space-2 py-space-2 font-support text-support-sm text-on-subtle text-right">Tickets</th>
                  <th scope="col" className="px-space-4 py-space-2 font-support text-support-sm text-on-subtle">Last interaction</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {customers.map((c, i) => {
                  const isSel = c.id === selected.id;
                  const ci = c.name.split(" ").map((w) => w[0]).join("");
                  return (
                    <tr key={c.id} aria-selected={isSel} onClick={() => setSelectedId(c.id)} className={`${isSel ? "bg-pale-blue/30" : "hover:bg-surface"} cursor-pointer`}>
                      <td className="px-space-4 py-space-4">
                        <div className="flex items-center gap-space-2">
                          <span className={`w-8 h-8 rounded-full flex items-center justify-center font-support text-support-sm shrink-0 ${avatarTones[i % avatarTones.length]}`}>{ci}</span>
                          <span className="font-body text-body-medium text-on-card">{c.name}</span>
                        </div>
                      </td>
                      <td className="px-space-4 py-space-4 font-body text-body-md text-on-card">{c.email}</td>
                      <td className="px-space-2 py-space-4 font-body text-body-medium text-on-card text-right tabular-nums">{c.tickets}</td>
                      <td className="px-space-4 py-space-4 font-support text-support-md text-on-card tabular-nums">{c.lastContact}</td>
                    </tr>
                  );
                })}
                {customers.length === 0 && (
                  <tr><td colSpan={4} className="px-space-6 py-space-8 text-center font-body text-body-md text-secondary-text">No customers match your search.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          <aside className="lg:col-span-5 rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-6">
            <div className="flex items-start justify-between gap-space-4 pb-space-4 border-b border-border">
              <div className="flex items-center gap-space-4">
                <div className="w-12 h-12 rounded-full bg-primary text-on-primary flex items-center justify-center font-card text-card-heading">{initials}</div>
                <div>
                  <h2 className="font-section text-section-heading text-on-card">{selected.name}</h2>
                  <p className="font-body text-body-md text-secondary-text">{selected.email}</p>
                </div>
              </div>
              <Link to="/tickets/new" className="rounded border border-border bg-card px-space-2 py-1 font-support text-support-sm text-on-card hover:bg-subtle">New ticket</Link>
            </div>

            <div className="grid grid-cols-3 gap-space-4">
              <div className="rounded bg-subtle p-space-2 text-center">
                <span className="font-support text-support-sm text-on-subtle">Total tickets</span>
                <p className="font-card text-card-heading text-on-subtle tabular-nums">{selected.tickets}</p>
              </div>
              <div className="rounded bg-subtle p-space-2 text-center">
                <span className="font-support text-support-sm text-on-subtle">Open</span>
                <p className="font-card text-card-heading text-primary tabular-nums">{openCount}</p>
              </div>
              <div className="rounded bg-subtle p-space-2 text-center">
                <span className="font-support text-support-sm text-on-subtle">Resolved</span>
                <p className="font-card text-card-heading text-status-resolved-text tabular-nums">{resolvedCount}</p>
              </div>
            </div>

            <div className="flex flex-col gap-space-2">
              <h3 className="font-card text-card-heading text-on-card">Ticket history</h3>
              <div className="divide-y divide-border border border-border rounded">
                {history.map((t) => (
                  <Link key={t.reference} to={`/tickets/${t.reference}`} className="p-space-4 flex items-center justify-between gap-space-2 hover:bg-surface">
                    <div>
                      <p className="font-body text-body-medium text-on-card"><span className="text-primary tabular-nums">{t.reference}</span> · {t.subject}</p>
                      <span className="font-support text-support-sm text-secondary-text tabular-nums">{t.createdAt}, 2026</span>
                    </div>
                    <StatusPill status={t.status} />
                  </Link>
                ))}
                {history.length === 0 && (
                  <p className="p-space-4 font-body text-body-md text-secondary-text">No tickets for this customer yet.</p>
                )}
              </div>
            </div>
          </aside>
        </section>
      </div>
    </DashboardLayout>
  );
}
