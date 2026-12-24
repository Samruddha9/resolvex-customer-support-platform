import { useState, type FormEvent } from "react";
import { Paperclip, Send } from "lucide-react";
import { CustomerPortalLayout } from "../../layouts/CustomerPortalLayout";
import { StatusBadge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Textarea } from "../../components/ui/controls";
import type { ScreenProps } from "../../app/router";

interface ThreadMessage {
  id: string;
  author: string;
  role?: string;
  time: string;
  body: string;
  isAgent?: boolean;
  attachment?: string;
}

const initialMessages: ThreadMessage[] = [
  {
    id: "m1",
    author: "You (Sarah Johnson)",
    time: "Dec 20, 8:14 AM",
    body: "Hi Northstar team, I placed an order (#NE-88491) for a wireless studio headset this morning. When I click the confirmation link in my email, it says the order reference cannot be found. Can you confirm if my order went through?",
    attachment: "receipt_NE88491.pdf (214 KB)",
  },
  {
    id: "m2",
    author: "Priya · Northstar Support",
    role: undefined,
    time: "Dec 20, 8:28 AM",
    body: "Hi Sarah, thanks for reaching out! Your order #NE-88491 is confirmed and paid. There was a brief sync delay with our tracking portal, which has now been resolved. Could you try refreshing your order link and let me know if it loads for you?",
    isAgent: true,
  },
];

export default function TicketTrackingScreen({ params }: ScreenProps) {
  const reference = params.accessToken ?? "RX-00248";
  const [reply, setReply] = useState("");
  const [messages, setMessages] = useState<ThreadMessage[]>(initialMessages);

  const onSend = (e: FormEvent) => {
    e.preventDefault();
    const body = reply.trim();
    if (!body) return;
    setMessages((prev) => [
      ...prev,
      { id: `m-${prev.length}`, author: "You (Sarah Johnson)", time: "Just now", body },
    ]);
    setReply("");
  };

  return (
    <CustomerPortalLayout headerMode="back" backLabel="Support home" subtitle="Ticket Tracker" containerClass="max-w-4xl">
      <main className="flex-1 max-w-4xl w-full mx-auto px-space-4 lg:px-space-8 py-space-8 flex flex-col gap-space-6">
        {/* Ticket summary — customer-visible fields only */}
        <section className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
          <div className="flex flex-wrap items-center justify-between gap-space-2">
            <div className="flex items-center gap-space-2">
              <span className="rounded bg-subtle px-space-2 py-1 font-body text-body-medium text-primary-navy tabular-nums">{reference}</span>
              <StatusBadge status="open" />
            </div>
            <span className="font-support text-support-md text-secondary-text tabular-nums">Submitted Dec 20, 2026</span>
          </div>
          <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-card">Unable to access my order</h1>
          <div className="flex flex-wrap items-center gap-space-6 pt-space-2 border-t border-border font-support text-support-md text-secondary-text">
            <span>Category: <strong className="text-on-card font-medium">Order Access</strong></span>
            <span>Order Ref: <strong className="text-on-card font-medium tabular-nums">#NE-88491</strong></span>
            <span>Handling team: <strong className="text-on-card font-medium">Northstar Support</strong></span>
          </div>
        </section>

        {/* Customer-visible conversation — no internal notes */}
        <section className="flex flex-col gap-space-4" aria-label="Conversation">
          {messages.map((m) => (
            <article
              key={m.id}
              className={`rounded-md p-space-6 flex flex-col gap-space-4 ${m.isAgent ? "bg-pale-blue/35 border border-pale-blue" : "bg-card border border-border"}`}
            >
              <header className="flex items-center justify-between gap-space-2">
                <div className="flex items-center gap-space-2">
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center font-support text-support-sm ${m.isAgent ? "bg-primary-navy text-on-primary-navy" : "bg-pale-blue text-on-pale-blue"}`}>
                    {m.isAgent ? "NE" : "SJ"}
                  </div>
                  <span className="font-body text-body-medium text-on-card">{m.author}</span>
                </div>
                <span className={`font-support text-support-sm tabular-nums ${m.isAgent ? "text-on-pale-blue" : "text-secondary-text"}`}>{m.time}</span>
              </header>
              <p className="font-body text-body-md text-on-card max-w-prose text-pretty">{m.body}</p>
              {m.attachment && (
                <div className="flex items-center gap-space-2 pt-space-2 border-t border-border">
                  <span className="inline-flex items-center gap-space-2 rounded border border-border bg-surface px-space-2 py-1 font-support text-support-sm text-on-surface">
                    <Paperclip className="w-3.5 h-3.5 text-secondary-text" aria-hidden="true" />
                    <span>{m.attachment}</span>
                  </span>
                </div>
              )}
            </article>
          ))}
        </section>

        {/* Reply composer */}
        <section className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
          <h2 className="font-card text-card-heading text-on-card">Send a reply</h2>
          <form onSubmit={onSend} className="flex flex-col gap-space-4">
            <Textarea
              rows={4}
              placeholder="Write a message to Northstar Support..."
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              className="bg-surface"
            />
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
              <Button variant="secondary" disabled title="File attachments are coming soon">
                <Paperclip className="w-4 h-4 text-secondary-text" aria-hidden="true" />
                <span>Upload attachment</span>
                <span className="font-support text-support-sm">(soon)</span>
              </Button>
              <Button type="submit">
                <Send className="w-4 h-4" aria-hidden="true" />
                <span>Send reply</span>
              </Button>
            </div>
          </form>
        </section>

        {/* Ticket update history */}
        <section className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
          <h2 className="font-card text-card-heading text-on-card">Ticket updates</h2>
          <ul className="flex flex-col gap-space-2 font-support text-support-md text-secondary-text">
            <li className="flex items-center justify-between"><span>Northstar Support replied to your request</span><span className="tabular-nums">Dec 20, 8:28 AM</span></li>
            <li className="flex items-center justify-between"><span>Request received and assigned reference {reference}</span><span className="tabular-nums">Dec 20, 8:14 AM</span></li>
          </ul>
        </section>
      </main>

      <footer className="bg-card border-t border-border py-space-6 px-space-4 lg:px-space-8">
        <div className="max-w-4xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-space-2">
          <span className="font-support text-support-sm text-secondary-text">Secure ticket link for Sarah Johnson · Northstar Electronics</span>
          <span className="font-support text-support-sm text-secondary-text">Powered by <span className="font-label text-primary-navy">ResolveX</span></span>
        </div>
      </footer>
    </CustomerPortalLayout>
  );
}
