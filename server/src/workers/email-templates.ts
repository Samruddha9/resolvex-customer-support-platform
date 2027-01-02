/**
 * Phase 7A S3b — email template registry and deterministic render boundary
 * (owner decision D3 / contract §10 S3b).
 *
 * S3b scope: registry contracts, renderer, version pinning and
 * deterministic TEST FIXTURES only. Production per-kind templates and
 * delivery wiring are S3d — the registry is populated by template
 * definitions added alongside their writers.
 *
 * Contract rules enforced here:
 * - templateId + templateVersion are recorded on EmailDelivery at
 *   creation; rendering REQUIRES an exact version match — a delivery
 *   pinned to v1 never silently renders v2.
 * - Renderers are pure/deterministic: same (templateId, version,
 *   templateData, secret) ⇒ identical output. No clocks, no randomness,
 *   no I/O.
 * - templateData is a whitelisted JSON bag; renderers read only declared
 *   fields. Internal notes, message bodies and other users' data are
 *   never template inputs (contract privacy boundary).
 * - `secret` carries the decrypted EmailDeliverySecret plaintext (e.g.
 *   a raw access token) for kinds that embed credentials — it exists
 *   only in call scope, is never logged, and is never written back.
 */

import { env } from "../config/env";

export interface RenderedEmail {
  subject: string;
  html?: string;
  text?: string;
}

export interface EmailTemplateDefinition {
  /** Stable template identifier recorded on EmailDelivery.templateId. */
  readonly templateId: string;
  /** Immutable version recorded on EmailDelivery.templateVersion. */
  readonly templateVersion: string;
  /** EmailKind this template serves (schema EmailKind value). */
  readonly kind: string;
  /**
   * Deterministic renderer. `data` is the delivery's templateData JSON;
   * `secret` is the decrypted bearer credential when the delivery has an
   * EmailDeliverySecret (null otherwise).
   */
  render(data: Record<string, unknown>, secret: string | null): RenderedEmail;
}

/** Thrown for unknown templates, version mismatches and malformed data —
 *  deterministic, never retried (maps to FAILED_PERMANENT). */
export class EmailTemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailTemplateError";
  }
}

// ---------------------------------------------------------------------------
// Test fixtures (D3) — deterministic, no production use
// ---------------------------------------------------------------------------

function fixtureData(
  data: Record<string, unknown>
): { heading: string; body: string; reference: string | null } {
  const str = (k: string): string | null => {
    const v = data[k];
    return typeof v === "string" && v.length > 0 ? v : null;
  };
  return {
    heading: str("heading") ?? "Notification",
    body: str("body") ?? "",
    reference: str("reference"),
  };
}

/**
 * TEST_FIXTURE_V1 — deterministic fixture proving the registry/render
 * boundary end-to-end in S3b tests. NOT a production template; S3d
 * replaces it with per-kind templates.
 */
export const TEST_FIXTURE_TEMPLATE: EmailTemplateDefinition = {
  templateId: "test-fixture-notification",
  templateVersion: "v1",
  kind: "STAFF_TICKET_CREATED",
  render(data) {
    const d = fixtureData(data);
    const subject = `[ResolveX test] ${d.heading}`;
    const lines = [
      d.heading,
      "",
      d.body,
      ...(d.reference ? ["", `Reference: ${d.reference}`] : []),
    ];
    return {
      subject,
      text: lines.join("\n"),
      html: `<p><strong>${escapeHtml(d.heading)}</strong></p><p>${escapeHtml(
        d.body
      ).replace(/\n/g, "<br>")}</p>${
        d.reference ? `<p>Reference: ${escapeHtml(d.reference)}</p>` : ""
      }`,
    };
  },
};

/**
 * TEST_FIXTURE_ACCESS_LINK_V1 — fixture for credential-bearing
 * deliveries: embeds the decrypted secret into a deterministic link.
 * Proves the secret-injection path without shipping production markup.
 */
export const TEST_FIXTURE_ACCESS_LINK_TEMPLATE: EmailTemplateDefinition = {
  templateId: "test-fixture-access-link",
  templateVersion: "v1",
  kind: "CUSTOMER_ACCESS_LINK",
  render(data, secret) {
    const d = fixtureData(data);
    const token = secret ?? "";
    const url = `https://test.invalid/access?token=${encodeURIComponent(token)}`;
    return {
      subject: `[ResolveX test] ${d.heading}`,
      text: `${d.heading}\n\n${d.body}\n\nAccess link: ${url}`,
      html: `<p><strong>${escapeHtml(d.heading)}</strong></p><p>${escapeHtml(
        d.body
      )}</p><p><a href="${escapeHtml(url)}">Access link</a></p>`,
    };
  },
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ---------------------------------------------------------------------------
// Production templates (S3c, owner D1) — exactly three kinds
// ---------------------------------------------------------------------------

/** Whitelisted templateData fields shared by the S3c templates. */
interface CustomerEmailData {
  businessName: string;
  businessSlug: string | null;
  reference: string | null;
}

function customerEmailData(
  data: Record<string, unknown>
): CustomerEmailData {
  const str = (k: string): string | null => {
    const v = data[k];
    return typeof v === "string" && v.length > 0 ? v : null;
  };
  return {
    businessName: str("businessName") ?? "ResolveX Support",
    businessSlug: str("businessSlug"),
    reference: str("reference"),
  };
}

function portalBaseUrl(): string {
  return env.clientUrl.replace(/\/+$/, "");
}

/**
 * CUSTOMER_EMAIL_VERIFICATION v1 — delivers the raw verification token
 * exclusively via the encrypted-secret channel; the rendered link is
 * the only place it appears.
 */
export const CUSTOMER_EMAIL_VERIFICATION_TEMPLATE: EmailTemplateDefinition = {
  templateId: "customer-email-verification",
  templateVersion: "v1",
  kind: "CUSTOMER_EMAIL_VERIFICATION",
  render(data, secret) {
    const d = customerEmailData(data);
    const token = secret ?? "";
    const slugPath = d.businessSlug
      ? `/${encodeURIComponent(d.businessSlug)}`
      : "";
    const url = `${portalBaseUrl()}/support${slugPath}/verify-email?token=${encodeURIComponent(token)}`;
    const subject = `Verify your email — ${d.businessName}`;
    const text = [
      `Verify your email address for ${d.businessName}.`,
      "",
      `Open this link to verify your email (expires in 24 hours):`,
      url,
      "",
      "If you did not request this, you can ignore this email.",
    ].join("\n");
    const html = [
      `<p>Verify your email address for <strong>${escapeHtml(d.businessName)}</strong>.</p>`,
      `<p><a href="${escapeHtml(url)}">Verify your email</a> (link expires in 24 hours)</p>`,
      `<p>If you did not request this, you can ignore this email.</p>`,
    ].join("");
    return { subject, text, html };
  },
};

/**
 * CUSTOMER_ACCESS_LINK v1 — delivers a ticket-scoped portal credential
 * via the encrypted-secret channel.
 */
export const CUSTOMER_ACCESS_LINK_TEMPLATE: EmailTemplateDefinition = {
  templateId: "customer-access-link",
  templateVersion: "v1",
  kind: "CUSTOMER_ACCESS_LINK",
  render(data, secret) {
    const d = customerEmailData(data);
    const token = secret ?? "";
    const url = `${portalBaseUrl()}/support/access?token=${encodeURIComponent(token)}`;
    const ref = d.reference ? ` for ticket ${d.reference}` : "";
    const subject = `Your support access link${ref} — ${d.businessName}`;
    const text = [
      `Here is your secure access link${ref} for ${d.businessName}.`,
      "",
      `Open this link to view your ticket (expires in 30 days):`,
      url,
      "",
      "If you did not expect this email, you can ignore it.",
    ].join("\n");
    const html = [
      `<p>Here is your secure access link${escapeHtml(ref)} for <strong>${escapeHtml(d.businessName)}</strong>.</p>`,
      `<p><a href="${escapeHtml(url)}">Open your ticket</a> (link expires in 30 days)</p>`,
      `<p>If you did not expect this email, you can ignore it.</p>`,
    ].join("");
    return { subject, text, html };
  },
};

/**
 * CUSTOMER_TICKET_CONFIRMATION v1 — no credential; confirms receipt.
 */
export const CUSTOMER_TICKET_CONFIRMATION_TEMPLATE: EmailTemplateDefinition = {
  templateId: "customer-ticket-confirmation",
  templateVersion: "v1",
  kind: "CUSTOMER_TICKET_CONFIRMATION",
  render(data) {
    const d = customerEmailData(data);
    const ref = d.reference ? ` (${d.reference})` : "";
    const subject = `We received your request${ref} — ${d.businessName}`;
    const text = [
      `Thanks — we received your support request${ref} for ${d.businessName}.`,
      "",
      "Our team will reply to this email address. Keep this email for your records.",
    ].join("\n");
    const html = [
      `<p>Thanks — we received your support request${escapeHtml(ref)} for <strong>${escapeHtml(d.businessName)}</strong>.</p>`,
      `<p>Our team will reply to this email address. Keep this email for your records.</p>`,
    ].join("");
    return { subject, text, html };
  },
};

// ---------------------------------------------------------------------------
// Production templates (S3d, owner D5) — remaining kinds, v1 each
// ---------------------------------------------------------------------------

/** Allowlisted activity/credential templateData fields (S3d). */
interface ActivityEmailData {
  businessName: string;
  businessSlug: string | null;
  reference: string | null;
  ticketId: string | null;
  fromStatus: string | null;
  toStatus: string | null;
}

function activityEmailData(
  data: Record<string, unknown>
): ActivityEmailData {
  const str = (k: string): string | null => {
    const v = data[k];
    return typeof v === "string" && v.length > 0 ? v : null;
  };
  return {
    businessName: str("businessName") ?? "ResolveX Support",
    businessSlug: str("businessSlug"),
    reference: str("reference"),
    ticketId: str("ticketId"),
    fromStatus: str("fromStatus"),
    toStatus: str("toStatus"),
  };
}

function appUrl(): string {
  return env.clientUrl.replace(/\/+$/, "");
}

function staffTicketUrl(ticketId: string | null): string | null {
  return ticketId ? `${appUrl()}/tickets/${encodeURIComponent(ticketId)}` : null;
}

function customerPortalUrl(businessSlug: string | null): string | null {
  if (!businessSlug) return null;
  return `${appUrl()}/support/${encodeURIComponent(businessSlug)}`;
}

function credentialShell(args: {
  subject: string;
  lead: string;
  url: string;
  linkLabel: string;
  expiryNote: string;
}): RenderedEmail {
  const text = [
    args.lead,
    "",
    `${args.linkLabel}: ${args.url}`,
    "",
    args.expiryNote,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(args.lead)}</p>`,
    `<p><a href="${escapeHtml(args.url)}">${escapeHtml(args.linkLabel)}</a></p>`,
    `<p>${escapeHtml(args.expiryNote)}</p>`,
  ].join("");
  return { subject: args.subject, text, html };
}

/** PASSWORD_RESET v1 — platform-scoped; secret carries the raw token. */
export const PASSWORD_RESET_TEMPLATE: EmailTemplateDefinition = {
  templateId: "password-reset",
  templateVersion: "v1",
  kind: "PASSWORD_RESET",
  render(_data, secret) {
    const token = secret ?? "";
    const url = `${appUrl()}/reset-password?token=${encodeURIComponent(token)}`;
    return credentialShell({
      subject: "Reset your ResolveX password",
      lead: "We received a request to reset your ResolveX password.",
      url,
      linkLabel: "Reset password",
      expiryNote: "This link expires soon. If you did not request a reset, you can ignore this email.",
    });
  },
};

/** TEAM_INVITATION v1 — bootstrap exception kind; secret carries token. */
export const TEAM_INVITATION_TEMPLATE: EmailTemplateDefinition = {
  templateId: "team-invitation",
  templateVersion: "v1",
  kind: "TEAM_INVITATION",
  render(data, secret) {
    const d = activityEmailData(data);
    const token = secret ?? "";
    const url = `${appUrl()}/accept-invitation?token=${encodeURIComponent(token)}`;
    return credentialShell({
      subject: `You've been invited to ${d.businessName} on ResolveX`,
      lead: `You have been invited to join ${d.businessName} on ResolveX.`,
      url,
      linkLabel: "Accept invitation",
      expiryNote: "This invitation link expires soon. If you were not expecting it, you can ignore this email.",
    });
  },
};

/**
 * STAFF_EMAIL_VERIFICATION v1 — TEMPLATE ONLY (owner D4: producer/flow
 * deferred). Rendered link targets the future staff verification route;
 * no writer produces this kind yet.
 */
export const STAFF_EMAIL_VERIFICATION_TEMPLATE: EmailTemplateDefinition = {
  templateId: "staff-email-verification",
  templateVersion: "v1",
  kind: "STAFF_EMAIL_VERIFICATION",
  render(data, secret) {
    const d = activityEmailData(data);
    const token = secret ?? "";
    const url = `${appUrl()}/verify-email?token=${encodeURIComponent(token)}`;
    return credentialShell({
      subject: `Verify your ResolveX email — ${d.businessName}`,
      lead: `Verify your email address for ${d.businessName} on ResolveX.`,
      url,
      linkLabel: "Verify email",
      expiryNote: "This verification link expires soon. If you did not request it, you can ignore this email.",
    });
  },
};

function staffActivityShell(args: {
  subject: string;
  lead: string;
  data: ActivityEmailData;
}): RenderedEmail {
  const url = staffTicketUrl(args.data.ticketId);
  const ref = args.data.reference ? ` (${args.data.reference})` : "";
  const text = [
    `${args.lead}${ref}`,
    "",
    ...(url ? [`View ticket: ${url}`] : []),
  ].join("\n");
  const html = [
    `<p>${escapeHtml(args.lead)}${escapeHtml(ref)}</p>`,
    ...(url
      ? [`<p><a href="${escapeHtml(url)}">View ticket</a></p>`]
      : []),
  ].join("");
  return { subject: args.subject, text, html };
}

/** STAFF_TICKET_CREATED v1 — new ticket needs staff attention. */
export const STAFF_TICKET_CREATED_TEMPLATE: EmailTemplateDefinition = {
  templateId: "staff-ticket-created",
  templateVersion: "v1",
  kind: "STAFF_TICKET_CREATED",
  render(data) {
    const d = activityEmailData(data);
    const ref = d.reference ?? "a new ticket";
    return staffActivityShell({
      subject: `New ticket ${ref} — ${d.businessName}`,
      lead: `A new support ticket ${ref} was created for ${d.businessName}.`,
      data: d,
    });
  },
};

/** STAFF_CUSTOMER_REPLY v1 — customer replied on a ticket. */
export const STAFF_CUSTOMER_REPLY_TEMPLATE: EmailTemplateDefinition = {
  templateId: "staff-customer-reply",
  templateVersion: "v1",
  kind: "STAFF_CUSTOMER_REPLY",
  render(data) {
    const d = activityEmailData(data);
    const ref = d.reference ? ` ${d.reference}` : "a ticket";
    return staffActivityShell({
      subject: `New customer reply on ${ref} — ${d.businessName}`,
      lead: `The customer replied on ticket${ref} for ${d.businessName}.`,
      data: d,
    });
  },
};

/** STAFF_ASSIGNMENT v1 — ticket assignment changed. */
export const STAFF_ASSIGNMENT_TEMPLATE: EmailTemplateDefinition = {
  templateId: "staff-assignment",
  templateVersion: "v1",
  kind: "STAFF_ASSIGNMENT",
  render(data) {
    const d = activityEmailData(data);
    const ref = d.reference ? ` ${d.reference}` : "a ticket";
    return staffActivityShell({
      subject: `Ticket assignment updated${ref} — ${d.businessName}`,
      lead: `The assignment for ticket${ref} in ${d.businessName} was updated.`,
      data: d,
    });
  },
};

/** STAFF_STATUS_CHANGE v1 — ticket status transition. */
export const STAFF_STATUS_CHANGE_TEMPLATE: EmailTemplateDefinition = {
  templateId: "staff-status-change",
  templateVersion: "v1",
  kind: "STAFF_STATUS_CHANGE",
  render(data) {
    const d = activityEmailData(data);
    const ref = d.reference ? ` ${d.reference}` : "a ticket";
    const transition =
      d.fromStatus && d.toStatus
        ? ` (${d.fromStatus} → ${d.toStatus})`
        : "";
    return staffActivityShell({
      subject: `Ticket status changed${ref} — ${d.businessName}`,
      lead: `The status of ticket${ref} in ${d.businessName} changed${transition}.`,
      data: d,
    });
  },
};

function customerActivityShell(args: {
  subject: string;
  paragraphs: string[];
  data: ActivityEmailData;
}): RenderedEmail {
  const url = customerPortalUrl(args.data.businessSlug);
  const text = [
    ...args.paragraphs,
    "",
    ...(url ? [`Open the portal: ${url}`] : []),
  ].join("\n");
  const html = [
    ...args.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`),
    ...(url ? [`<p><a href="${escapeHtml(url)}">Open the portal</a></p>`] : []),
  ].join("");
  return { subject: args.subject, text, html };
}

/** CUSTOMER_STAFF_REPLY v1 — staff replied on the customer's ticket. */
export const CUSTOMER_STAFF_REPLY_TEMPLATE: EmailTemplateDefinition = {
  templateId: "customer-staff-reply",
  templateVersion: "v1",
  kind: "CUSTOMER_STAFF_REPLY",
  render(data) {
    const d = activityEmailData(data);
    const ref = d.reference ? ` (${d.reference})` : "";
    return customerActivityShell({
      subject: `New reply on your request${ref} — ${d.businessName}`,
      paragraphs: [
        `The ${d.businessName} support team replied to your request${ref}.`,
        "Sign in to your customer portal to read the reply.",
      ],
      data: d,
    });
  },
};

/** CUSTOMER_TICKET_RESOLVED v1 — ticket transitioned to RESOLVED. */
export const CUSTOMER_TICKET_RESOLVED_TEMPLATE: EmailTemplateDefinition = {
  templateId: "customer-ticket-resolved",
  templateVersion: "v1",
  kind: "CUSTOMER_TICKET_RESOLVED",
  render(data) {
    const d = activityEmailData(data);
    const ref = d.reference ? ` (${d.reference})` : "";
    return customerActivityShell({
      subject: `Your request${ref} was resolved — ${d.businessName}`,
      paragraphs: [
        `Your support request${ref} for ${d.businessName} was marked as resolved.`,
        "If you still need help, reply from your customer portal and the ticket will reopen.",
      ],
      data: d,
    });
  },
};

/** CUSTOMER_TICKET_REOPENED v1 — ticket left RESOLVED. */
export const CUSTOMER_TICKET_REOPENED_TEMPLATE: EmailTemplateDefinition = {
  templateId: "customer-ticket-reopened",
  templateVersion: "v1",
  kind: "CUSTOMER_TICKET_REOPENED",
  render(data) {
    const d = activityEmailData(data);
    const ref = d.reference ? ` (${d.reference})` : "";
    return customerActivityShell({
      subject: `Your request${ref} was reopened — ${d.businessName}`,
      paragraphs: [
        `Your support request${ref} for ${d.businessName} was reopened.`,
        "Our team will continue working on it.",
      ],
      data: d,
    });
  },
};

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

const REGISTRY = new Map<string, EmailTemplateDefinition>();

/** Register a template definition. Throws on duplicate templateId. */
export function registerEmailTemplate(def: EmailTemplateDefinition): void {
  if (REGISTRY.has(def.templateId)) {
    throw new EmailTemplateError(
      `duplicate email template ${JSON.stringify(def.templateId)}`
    );
  }
  REGISTRY.set(def.templateId, def);
}

/** Test/fixture hook — clears the registry (tests only). */
export function clearEmailTemplates(): void {
  REGISTRY.clear();
}

// S3b fixtures are registered eagerly so the engine is exercisable
// end-to-end before S3d production templates exist.
registerEmailTemplate(TEST_FIXTURE_TEMPLATE);
registerEmailTemplate(TEST_FIXTURE_ACCESS_LINK_TEMPLATE);
registerEmailTemplate(CUSTOMER_EMAIL_VERIFICATION_TEMPLATE);
registerEmailTemplate(CUSTOMER_ACCESS_LINK_TEMPLATE);
registerEmailTemplate(CUSTOMER_TICKET_CONFIRMATION_TEMPLATE);
// S3d production templates (owner D5) — one per remaining EmailKind.
registerEmailTemplate(PASSWORD_RESET_TEMPLATE);
registerEmailTemplate(TEAM_INVITATION_TEMPLATE);
registerEmailTemplate(STAFF_EMAIL_VERIFICATION_TEMPLATE);
registerEmailTemplate(STAFF_TICKET_CREATED_TEMPLATE);
registerEmailTemplate(STAFF_CUSTOMER_REPLY_TEMPLATE);
registerEmailTemplate(STAFF_ASSIGNMENT_TEMPLATE);
registerEmailTemplate(STAFF_STATUS_CHANGE_TEMPLATE);
registerEmailTemplate(CUSTOMER_STAFF_REPLY_TEMPLATE);
registerEmailTemplate(CUSTOMER_TICKET_RESOLVED_TEMPLATE);
registerEmailTemplate(CUSTOMER_TICKET_REOPENED_TEMPLATE);

export interface ResolvedTemplate {
  definition: EmailTemplateDefinition;
  rendered: RenderedEmail;
}

/**
 * Resolve + render a delivery's pinned template. Throws EmailTemplateError
 * on unknown templateId, version mismatch, or non-object templateData —
 * all deterministic (never retried).
 */
export function renderEmailTemplate(
  templateId: string,
  templateVersion: string,
  templateData: unknown,
  secret: string | null
): ResolvedTemplate {
  const def = REGISTRY.get(templateId);
  if (!def) {
    throw new EmailTemplateError(
      `unknown email template ${JSON.stringify(templateId)}`
    );
  }
  if (def.templateVersion !== templateVersion) {
    throw new EmailTemplateError(
      `template ${JSON.stringify(templateId)} version mismatch: ` +
        `pinned ${JSON.stringify(templateVersion)}, ` +
        `registered ${JSON.stringify(def.templateVersion)}`
    );
  }
  const data =
    templateData !== null &&
    typeof templateData === "object" &&
    !Array.isArray(templateData)
      ? (templateData as Record<string, unknown>)
      : (() => {
          throw new EmailTemplateError("templateData must be an object");
        })();
  return { definition: def, rendered: def.render(data, secret) };
}
