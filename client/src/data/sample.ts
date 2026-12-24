// ResolveX — frontend demonstration data.
// All records below are fictional sample data for UI development only.
// They are NOT real business data and will be replaced by API responses
// when backend features are implemented in later phases.

import type { TicketStatus, Priority } from "../components/ui/Badge";

export interface SampleTicket {
  id: string;
  reference: string;
  subject: string;
  customer: string;
  email: string;
  status: TicketStatus;
  priority: Priority;
  assignee: string | null;
  createdAt: string;
  updatedAt: string;
  category: string;
}

export const sampleTickets: SampleTicket[] = [
  {
    id: "RX-00248",
    reference: "RX-00248",
    subject: "Unable to access my order",
    customer: "Sarah Johnson",
    email: "sarah.johnson@gmail.com",
    status: "open",
    priority: "urgent",
    assignee: "Priya Sharma",
    createdAt: "Dec 20",
    updatedAt: "8 mins ago",
    category: "Order Access",
  },
  {
    id: "RX-00247",
    reference: "RX-00247",
    subject: "Refund request for cancelled order",
    customer: "Rahul Mehta",
    email: "rahul.mehta@outlook.com",
    status: "in-progress",
    priority: "high",
    assignee: "Priya Sharma",
    createdAt: "Dec 20",
    updatedAt: "24 mins ago",
    category: "Refunds & Billing",
  },
  {
    id: "RX-00246",
    reference: "RX-00246",
    subject: "Product arrived damaged",
    customer: "Emily Davis",
    email: "emily.davis@me.com",
    status: "waiting",
    priority: "urgent",
    assignee: "Jordan Lee",
    createdAt: "Dec 19",
    updatedAt: "1 hr ago",
    category: "Shipping & Damage",
  },
  {
    id: "RX-00245",
    reference: "RX-00245",
    subject: "Request for invoice copy",
    customer: "Sarah Johnson",
    email: "sarah.johnson@gmail.com",
    status: "resolved",
    priority: "low",
    assignee: "Alex Morgan",
    createdAt: "Dec 19",
    updatedAt: "3 hrs ago",
    category: "Invoices",
  },
  {
    id: "RX-00244",
    reference: "RX-00244",
    subject: "Delivery status not updated",
    customer: "Rahul Mehta",
    email: "rahul.mehta@outlook.com",
    status: "open",
    priority: "medium",
    assignee: null,
    createdAt: "Dec 18",
    updatedAt: "5 hrs ago",
    category: "Shipping & Damage",
  },
  {
    id: "RX-00243",
    reference: "RX-00243",
    subject: "Warranty claim for laptop battery",
    customer: "Kapil Patil",
    email: "kapil.patil@example.com",
    status: "in-progress",
    priority: "high",
    assignee: "Shweta Singh",
    createdAt: "Dec 18",
    updatedAt: "Yesterday",
    category: "Warranty",
  },
];

export interface SampleCustomer {
  id: string;
  name: string;
  email: string;
  phone: string;
  tickets: number;
  lastContact: string;
}

export const sampleCustomers: SampleCustomer[] = [
  { id: "c1", name: "Sarah Johnson", email: "sarah.johnson@gmail.com", phone: "+1 415 555 0132", tickets: 4, lastContact: "8 mins ago" },
  { id: "c2", name: "Rahul Mehta", email: "rahul.mehta@outlook.com", phone: "+91 97650 77889", tickets: 3, lastContact: "24 mins ago" },
  { id: "c3", name: "Emily Davis", email: "emily.davis@me.com", phone: "+1 206 555 0177", tickets: 2, lastContact: "1 hr ago" },
];

export interface SampleAgent {
  id: string;
  name: string;
  email: string;
  role: "Owner" | "Agent";
  status: "Active" | "Invite pending" | "Deactivated";
  assigned: number;
}

export const sampleAgents: SampleAgent[] = [
  { id: "a1", name: "Alex Morgan", email: "alex.morgan@northstarelectronics.com", role: "Owner", status: "Active", assigned: 8 },
  { id: "a2", name: "Priya Sharma", email: "priya.sharma@northstarelectronics.com", role: "Agent", status: "Active", assigned: 16 },
  { id: "a3", name: "Jordan Lee", email: "jordan.lee@northstarelectronics.com", role: "Agent", status: "Active", assigned: 14 },
  { id: "a4", name: "Nadia Khan", email: "nadia.khan@northstarelectronics.com", role: "Agent", status: "Invite pending", assigned: 0 },
];

export interface SampleNotification {
  id: string;
  title: string;
  message: string;
  time: string;
  unread: boolean;
  kind: "ticket" | "reply" | "sla" | "system";
}

export const sampleNotifications: SampleNotification[] = [
  { id: "n1", title: "New ticket RX-00248", message: "Sarah Johnson reported an order access issue.", time: "12 min ago", unread: true, kind: "ticket" },
  { id: "n2", title: "Customer replied on RX-00246", message: "Emily Davis added photos of the damaged product.", time: "1 hr ago", unread: true, kind: "reply" },
  { id: "n3", title: "SLA warning on RX-00247", message: "First response due within 4 hours.", time: "3 hrs ago", unread: true, kind: "sla" },
  { id: "n4", title: "Ticket RX-00245 resolved", message: "Alex Morgan marked the invoice request resolved.", time: "Yesterday", unread: false, kind: "ticket" },
];

export interface SampleCannedResponse {
  id: string;
  title: string;
  category: string;
  body: string;
  preview: string;
}

export const sampleCannedResponses: SampleCannedResponse[] = [
  {
    id: "r1",
    title: "Order status update",
    category: "Orders & Shipping",
    preview: "Hi {{customer_name}}, your order {{order_id}} is currently in transit and expected to arrive by...",
    body: "Hi {{customer_name}},\n\nThanks for reaching out to Northstar Electronics! Your order {{order_id}} is confirmed and currently in transit. You can track live delivery updates directly from your confirmation link.\n\nPlease let us know if you have any questions!",
  },
  {
    id: "r2",
    title: "Refund request acknowledgement",
    category: "Refunds & Billing",
    preview: "We have received your refund request for order {{order_id}} and initiated processing...",
    body: "Hi {{customer_name}},\n\nWe have received your refund request for order {{order_id}} and initiated processing. Refunds typically reflect within 5–7 business days, depending on your bank.\n\nWe'll notify you as soon as it completes.",
  },
  {
    id: "r3",
    title: "Request for additional information",
    category: "General",
    preview: "Could you please share a photo of the packaging label or your order confirmation number?",
    body: "Hi {{customer_name}},\n\nCould you please share a photo of the packaging label or your order confirmation number? This will help our team resolve your request faster.",
  },
  {
    id: "r4",
    title: "Issue resolution confirmation",
    category: "General",
    preview: "Glad we could get this sorted for you! We are marking this ticket as resolved—reply anytime if you need more help.",
    body: "Hi {{customer_name}},\n\nGlad we could get this sorted for you! We are marking this ticket as resolved—reply anytime if you need more help.",
  },
];

export interface SlaPolicy {
  priority: Priority;
  firstResponse: string;
  resolution: string;
  enabled: boolean;
}

export const sampleSlaPolicies: SlaPolicy[] = [
  { priority: "urgent", firstResponse: "15 mins", resolution: "2 hours", enabled: true },
  { priority: "high", firstResponse: "30 mins", resolution: "4 hours", enabled: true },
  { priority: "medium", firstResponse: "2 hours", resolution: "1 business day", enabled: true },
  { priority: "low", firstResponse: "4 hours", resolution: "2 business days", enabled: true },
];

export const sampleMessages = [
  { id: "m1", author: "customer", name: "Sarah Johnson", time: "Today, 9:14 AM", body: "Hi, I placed order #NE-10482 last week but the tracking page says I don't have access. Can you help me view my order?", attachment: null },
  { id: "m2", author: "agent", name: "Priya Sharma", time: "Today, 9:42 AM", body: "Hi Sarah, sorry for the trouble. Could you confirm the email address used at checkout? I will check the order status on our side.", attachment: null },
  { id: "m3", author: "internal", name: "Priya Sharma", time: "Today, 9:45 AM", body: "Order verified in OMS — customer account email differs from checkout email. Escalate to billing if still blocked after merge.", attachment: null },
];

// Chart sample data — clearly demonstration data for Recharts.
export const ticketTrendData = [
  { day: "Mon", created: 12, resolved: 9 },
  { day: "Tue", created: 18, resolved: 14 },
  { day: "Wed", created: 15, resolved: 16 },
  { day: "Thu", created: 22, resolved: 18 },
  { day: "Fri", created: 19, resolved: 21 },
  { day: "Sat", created: 8, resolved: 10 },
  { day: "Sun", created: 6, resolved: 7 },
];

export const weeklyTrendData = [
  { week: "Week 1", created: 58, resolved: 62 },
  { week: "Week 2", created: 71, resolved: 66 },
  { week: "Week 3", created: 64, resolved: 70 },
  { week: "Week 4", created: 78, resolved: 74 },
];

export const statusDistributionData = [
  { name: "Resolved", value: 187, color: "#16A34A" },
  { name: "Open", value: 42, color: "#2563EB" },
  { name: "In Progress", value: 19, color: "#7C3AED" },
];

export const priorityVolumeData = [
  { name: "Urgent", value: 18, fill: "#DC2626" },
  { name: "High", value: 54, fill: "#D97706" },
  { name: "Medium", value: 112, fill: "#2563EB" },
  { name: "Low", value: 64, fill: "#64748B" },
];

export const agentWorkloadData = [
  { name: "Shweta Singh", open: 8, resolved: 21 },
  { name: "Kritika Sharma", open: 6, resolved: 18 },
  { name: "Pavan Joshi", open: 4, resolved: 15 },
  { name: "Alex Morgan", open: 2, resolved: 9 },
];

export const responseTimeData = [
  { week: "W1", firstResponse: 3.2, resolution: 18.5 },
  { week: "W2", firstResponse: 2.8, resolution: 16.2 },
  { week: "W3", firstResponse: 2.4, resolution: 14.8 },
  { week: "W4", firstResponse: 2.1, resolution: 13.6 },
];
