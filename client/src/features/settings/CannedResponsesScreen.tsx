import { useMemo, useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { Modal } from "../../components/ui/Modal";
import { Button } from "../../components/ui/Button";
import { Input, Select, Textarea } from "../../components/ui/controls";
import { sampleCannedResponses } from "../../data/sample";
const categories = ["All categories", "Orders & Shipping", "Refunds & Billing", "General"];

export default function CannedResponsesScreen() {
  const [templates, setTemplates] = useState(sampleCannedResponses);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All categories");
  const [selectedId, setSelectedId] = useState(sampleCannedResponses[0].id);
  const [title, setTitle] = useState(sampleCannedResponses[0].title);
  const [body, setBody] = useState(sampleCannedResponses[0].body);
  const [saved, setSaved] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return templates.filter(
      (r) =>
        (category === "All categories" || r.category === category) &&
        (!q || `${r.title} ${r.preview}`.toLowerCase().includes(q))
    );
  }, [templates, query, category]);

  const selected = templates.find((r) => r.id === selectedId) ?? templates[0];

  const pick = (id: string) => {
    const r = templates.find((x) => x.id === id);
    if (!r) return;
    setSelectedId(id);
    setTitle(r.title);
    setBody(r.body);
    setSaved(false);
  };

  const removeSelected = () => {
    const next = templates.filter((r) => r.id !== selected?.id);
    setTemplates(next);
    setConfirmDelete(false);
    if (next.length > 0) pick(next[0].id);
    else {
      setSelectedId("");
      setTitle("");
      setBody("");
    }
  };

  return (
    <DashboardLayout title="Canned Responses" showNotifications={false} navSections={["workspace", "tools"]}>
      <div className="max-w-[1440px] w-full mx-auto flex flex-col gap-space-6">
        <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
          <div>
            <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Canned Responses</h1>
            <p className="font-body text-body-md text-secondary-text">Create and manage reusable reply templates to help agents respond consistently.</p>
          </div>
          <button type="button" disabled title="Creating templates is coming soon" className="inline-flex items-center gap-space-2 rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg opacity-60 cursor-not-allowed">
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Create template</span>
            <span className="font-support text-support-sm">(soon)</span>
          </button>
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-12 gap-space-6 items-start">
          <div className="lg:col-span-6 flex flex-col gap-space-4">
            <div className="flex flex-col sm:flex-row gap-space-2">
              <div className="relative flex-1 flex items-center">
                <Search className="w-4 h-4 text-secondary-text absolute left-space-4 pointer-events-none" aria-hidden="true" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search templates..."
                  aria-label="Search templates"
                  className="w-full rounded border border-border bg-card pl-10 pr-space-4 py-space-2 font-body text-body-md text-on-card focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
              </div>
              <Select aria-label="Filter by category" value={category} onChange={(e) => setCategory(e.target.value)} className="sm:w-56">
                {categories.map((c) => <option key={c}>{c}</option>)}
              </Select>
            </div>

            <div className="rounded-md bg-card border border-border divide-y divide-border overflow-hidden">
              {list.map((r) => {
                const isSel = r.id === selected?.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => pick(r.id)}
                    className={`w-full text-left p-space-4 flex flex-col gap-space-1 cursor-pointer ${isSel ? "bg-pale-blue/30" : "hover:bg-surface"}`}
                  >
                    <div className="flex items-center justify-between gap-space-2">
                      <span className="font-card text-card-heading text-on-card">{r.title}</span>
                      <span className={`rounded-full px-space-2 py-0.5 font-support text-support-sm shrink-0 ${isSel ? "bg-card border border-border text-secondary-text" : "bg-subtle text-on-subtle"}`}>{r.category}</span>
                    </div>
                    <p className="font-body text-body-md text-on-card line-clamp-2">{r.preview}</p>
                  </button>
                );
              })}
              {list.length === 0 && (
                <p className="p-space-6 text-center font-body text-body-md text-secondary-text">No templates match your filters.</p>
              )}
            </div>
          </div>

          <div className="lg:col-span-6 rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
            <div className="flex items-center justify-between pb-space-4 border-b border-border">
              <h2 className="font-section text-section-heading text-on-card">Edit template</h2>
              <button
                type="button"
                disabled={!selected}
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-space-1 rounded border border-border px-space-2 py-1 font-support text-support-sm text-status-urgent-text hover:bg-status-urgent-bg disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Delete</span>
              </button>
            </div>

            {!selected ? (
              <p className="font-body text-body-md text-secondary-text text-center py-space-8">No templates yet. Template creation is coming soon.</p>
            ) : (
            <>
            <label className="flex flex-col gap-space-1">
              <span className="font-body text-body-medium text-on-card">Template title</span>
              <Input type="text" value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>

            <label className="flex flex-col gap-space-1">
              <span className="font-body text-body-medium text-on-card">Category</span>
              <Select value={selected.category}>
                {categories.slice(1).map((c) => <option key={c}>{c}</option>)}
              </Select>
            </label>

            <label className="flex flex-col gap-space-1">
              <span className="font-body text-body-medium text-on-card">Response body</span>
              <Textarea rows={6} value={body} onChange={(e) => setBody(e.target.value)} className="bg-surface" />
            </label>

            <div className="flex items-center justify-end gap-space-2 pt-space-2">
              <button type="button" onClick={() => pick(selected.id)} className="rounded border border-border bg-card px-space-4 py-space-2 font-label text-label-lg text-on-card hover:bg-subtle">Discard</button>
              <button type="button" onClick={() => setSaved(true)} className="rounded bg-primary text-on-primary px-space-6 py-space-2 font-label text-label-lg hover:bg-primary-hover">
                {saved ? "Saved" : "Save template"}
              </button>
            </div>
            </>
            )}
          </div>
        </section>
      </div>

      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete template"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="danger" onClick={removeSelected}>Delete</Button>
          </>
        }
      >
        <p className="font-body text-body-md text-on-card">
          Delete the template <span className="font-medium">{selected?.title}</span>? This only affects this demo session — templates are not stored permanently yet.
        </p>
      </Modal>
    </DashboardLayout>
  );
}
