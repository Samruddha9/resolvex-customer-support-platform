import { describe, it, expect, beforeEach } from "vitest";
import {
  renderEmailTemplate,
  registerEmailTemplate,
  clearEmailTemplates,
  EmailTemplateError,
  TEST_FIXTURE_TEMPLATE,
  TEST_FIXTURE_ACCESS_LINK_TEMPLATE,
  CUSTOMER_EMAIL_VERIFICATION_TEMPLATE,
  CUSTOMER_ACCESS_LINK_TEMPLATE,
  CUSTOMER_TICKET_CONFIRMATION_TEMPLATE,
  PASSWORD_RESET_TEMPLATE,
  TEAM_INVITATION_TEMPLATE,
  STAFF_EMAIL_VERIFICATION_TEMPLATE,
  STAFF_TICKET_CREATED_TEMPLATE,
  STAFF_CUSTOMER_REPLY_TEMPLATE,
  STAFF_ASSIGNMENT_TEMPLATE,
  STAFF_STATUS_CHANGE_TEMPLATE,
  CUSTOMER_STAFF_REPLY_TEMPLATE,
  CUSTOMER_TICKET_RESOLVED_TEMPLATE,
  CUSTOMER_TICKET_REOPENED_TEMPLATE,
} from "../../src/workers/email-templates";

/**
 * Phase 7A S3b — template registry contract tests (owner D3).
 * Deterministic renderers, version pinning, secret injection boundary.
 */

beforeEach(() => {
  // Registry is module-global; fixtures are re-registered eagerly at
  // import. Clear + re-register to isolate per-test mutations.
  clearEmailTemplates();
  registerEmailTemplate(TEST_FIXTURE_TEMPLATE);
  registerEmailTemplate(TEST_FIXTURE_ACCESS_LINK_TEMPLATE);
});

describe("S3b email template registry", () => {
  it("renders the fixture deterministically", () => {
    const data = { heading: "Hello", body: "World", reference: "RX-1" };
    const a = renderEmailTemplate(
      "test-fixture-notification",
      "v1",
      data,
      null
    );
    const b = renderEmailTemplate(
      "test-fixture-notification",
      "v1",
      data,
      null
    );
    expect(a.rendered).toEqual(b.rendered);
    expect(a.rendered.subject).toBe("[ResolveX test] Hello");
    expect(a.rendered.text).toContain("World");
    expect(a.rendered.text).toContain("RX-1");
    expect(a.rendered.html).toContain("<strong>Hello</strong>");
  });

  it("escapes HTML in template data", () => {
    const r = renderEmailTemplate(
      "test-fixture-notification",
      "v1",
      { heading: "<script>alert(1)</script>", body: "a & b" },
      null
    );
    expect(r.rendered.html).not.toContain("<script>");
    expect(r.rendered.html).toContain("&lt;script&gt;");
    expect(r.rendered.html).toContain("a &amp; b");
    // Text body stays raw — escaping is HTML-only.
    expect(r.rendered.text).toContain("<script>");
  });

  it("rejects unknown templateId", () => {
    expect(() =>
      renderEmailTemplate("nope", "v1", {}, null)
    ).toThrow(EmailTemplateError);
  });

  it("enforces version pinning — pinned v1 never renders v2", () => {
    expect(() =>
      renderEmailTemplate("test-fixture-notification", "v2", {}, null)
    ).toThrow(/version mismatch/);
  });

  it("rejects non-object templateData", () => {
    for (const bad of [null, "str", 42, ["a"], undefined]) {
      expect(() =>
        renderEmailTemplate("test-fixture-notification", "v1", bad, null)
      ).toThrow(/templateData must be an object/);
    }
  });

  it("missing data fields fall back deterministically", () => {
    const r = renderEmailTemplate(
      "test-fixture-notification",
      "v1",
      {},
      null
    );
    expect(r.rendered.subject).toBe("[ResolveX test] Notification");
  });

  it("access-link fixture embeds the decrypted secret only in scope", () => {
    const r = renderEmailTemplate(
      "test-fixture-access-link",
      "v1",
      { heading: "Your link", body: "Click below" },
      "raw-token-123"
    );
    expect(r.rendered.text).toContain("token=raw-token-123");
    // Secret never appears in the subject.
    expect(r.rendered.subject).not.toContain("raw-token-123");
  });

  it("null secret renders without a token", () => {
    const r = renderEmailTemplate(
      "test-fixture-access-link",
      "v1",
      {},
      null
    );
    expect(r.rendered.text).toContain("token=");
  });

  it("duplicate templateId registration is rejected", () => {
    expect(() => registerEmailTemplate(TEST_FIXTURE_TEMPLATE)).toThrow(
      /duplicate/
    );
  });
});

/**
 * Phase 7A S3c (owner D1) — the three production templates. Registered
 * per-test because beforeEach clears the module-global registry.
 */
describe("S3c production templates", () => {
  beforeEach(() => {
    registerEmailTemplate(CUSTOMER_EMAIL_VERIFICATION_TEMPLATE);
    registerEmailTemplate(CUSTOMER_ACCESS_LINK_TEMPLATE);
    registerEmailTemplate(CUSTOMER_TICKET_CONFIRMATION_TEMPLATE);
  });

  const DATA = {
    businessName: "Acme <Support>",
    businessSlug: "acme-support",
    reference: "RX-0042",
  };

  it("customer-email-verification renders deterministically with the secret only in the link", () => {
    const a = renderEmailTemplate(
      "customer-email-verification",
      "v1",
      DATA,
      "verify-secret-1"
    );
    const b = renderEmailTemplate(
      "customer-email-verification",
      "v1",
      DATA,
      "verify-secret-1"
    );
    expect(a.rendered).toEqual(b.rendered);
    expect(a.rendered.subject).toContain("Verify your email");
    expect(a.rendered.text).toContain("token=verify-secret-1");
    expect(a.rendered.html).toContain("token=verify-secret-1");
    expect(a.rendered.subject).not.toContain("verify-secret-1");
    // Scoped portal URL with the business slug segment.
    expect(a.rendered.text).toContain("/support/acme-support/verify-email?token=");
  });

  it("customer-access-link renders the ticket-scoped portal URL", () => {
    const r = renderEmailTemplate(
      "customer-access-link",
      "v1",
      DATA,
      "access-secret-9"
    );
    expect(r.rendered.text).toContain("/support/access?token=access-secret-9");
    expect(r.rendered.text).toContain("RX-0042");
    expect(r.rendered.subject).not.toContain("access-secret-9");
  });

  it("customer-ticket-confirmation carries no credential", () => {
    const r = renderEmailTemplate(
      "customer-ticket-confirmation",
      "v1",
      DATA,
      "should-not-appear"
    );
    expect(r.rendered.text).not.toContain("should-not-appear");
    expect(r.rendered.text).not.toContain("token=");
    expect(r.rendered.subject).toContain("RX-0042");
  });

  it("escapes HTML in whitelisted template data", () => {
    const r = renderEmailTemplate(
      "customer-access-link",
      "v1",
      { businessName: "<img src=x onerror=alert(1)>", reference: "RX-<b>" },
      "tok"
    );
    expect(r.rendered.html).not.toContain("<img");
    expect(r.rendered.html).not.toContain("<b>");
    expect(r.rendered.html).toContain("&lt;img");
  });

  it("enforces version pinning on production templates", () => {
    expect(() =>
      renderEmailTemplate("customer-access-link", "v2", DATA, "tok")
    ).toThrow(/version mismatch/);
  });
});

/**
 * Phase 7A S3d (owner D5) — the ten remaining production templates.
 * One versioned v1 template per remaining EmailKind; the three S3c
 * templates are unchanged and covered above.
 */
describe("S3d production templates", () => {
  beforeEach(() => {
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
  });

  const ACTIVITY_DATA = {
    businessName: "Acme <Support>",
    businessSlug: "acme-support",
    reference: "RX-<0042>",
    ticketId: "tkt_123",
    fromStatus: "OPEN",
    toStatus: "RESOLVED",
  };

  const ACTIVITY_KINDS: Array<[string, Record<string, unknown>, string | null]> = [
    ["staff-ticket-created", ACTIVITY_DATA, null],
    ["staff-customer-reply", ACTIVITY_DATA, null],
    ["staff-assignment", ACTIVITY_DATA, null],
    ["staff-status-change", ACTIVITY_DATA, null],
    ["customer-staff-reply", ACTIVITY_DATA, null],
    ["customer-ticket-resolved", ACTIVITY_DATA, null],
    ["customer-ticket-reopened", ACTIVITY_DATA, null],
    ["team-invitation", { businessName: "Acme" }, "invite-secret-1"],
    ["staff-email-verification", { businessName: "Acme" }, "staff-secret-1"],
  ];

  it("every remaining EmailKind has a registered v1 production template", () => {
    const ids = [
      "password-reset",
      "team-invitation",
      "staff-email-verification",
      "staff-ticket-created",
      "staff-customer-reply",
      "staff-assignment",
      "staff-status-change",
      "customer-staff-reply",
      "customer-ticket-resolved",
      "customer-ticket-reopened",
    ];
    for (const id of ids) {
      const r = renderEmailTemplate(id, "v1", {}, null);
      expect(r.definition.templateVersion).toBe("v1");
    }
  });

  it("activity templates render deterministically, escape HTML, carry no secret", () => {
    for (const [id, data] of ACTIVITY_KINDS.slice(0, 7)) {
      const a = renderEmailTemplate(id, "v1", data, "leak-check");
      const b = renderEmailTemplate(id, "v1", data, "leak-check");
      expect(a.rendered).toEqual(b.rendered);
      expect(JSON.stringify(a.rendered)).not.toContain("leak-check");
      expect(a.rendered.html).not.toContain("<0042>");
      expect(a.rendered.html).toContain("&lt;");
    }
  });

  it("credential templates place the secret only inside the link", () => {
    for (const [id, data, secret] of ACTIVITY_KINDS.slice(7)) {
      const r = renderEmailTemplate(id, "v1", data, secret);
      expect(r.rendered.text).toContain(`token=${secret}`);
      expect(r.rendered.subject).not.toContain(secret!);
      expect(r.rendered.html).toContain("token=");
    }
    const reset = renderEmailTemplate("password-reset", "v1", {}, "pw-secret");
    expect(reset.rendered.text).toContain("/reset-password?token=pw-secret");
  });

  it("staff ticket links point at the dashboard route; customer links at the portal", () => {
    const staff = renderEmailTemplate(
      "staff-ticket-created",
      "v1",
      ACTIVITY_DATA,
      null
    );
    expect(staff.rendered.text).toContain("/tickets/tkt_123");
    const customer = renderEmailTemplate(
      "customer-staff-reply",
      "v1",
      ACTIVITY_DATA,
      null
    );
    expect(customer.rendered.text).toContain("/support/acme-support");
    expect(customer.rendered.text).not.toContain("/tickets/");
  });

  it("enforces version pinning on S3d templates", () => {
    expect(() =>
      renderEmailTemplate("staff-ticket-created", "v2", {}, null)
    ).toThrow(/version mismatch/);
  });
});
