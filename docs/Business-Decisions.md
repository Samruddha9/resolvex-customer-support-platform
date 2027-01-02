# ResolveX — Business Decisions

**Document Type:** Business & Product Decision Record  
**Project:** ResolveX — Customer Support & Issue Resolution Platform  
**Status:** Approved Decisions  
**Decision Owner:** Project Owner  
**Last Updated:** 1 January 2027

---

## 7. Phase 5 — Core Ticket Management Decisions

The following decisions govern Phase 5 Core Ticket Management, including:

- **Phase 5A — Ticket Management Database Foundation**
- **Phase 5B — Ticket Management Backend**
- **Phase 5C — Ticket Management Frontend Integration**

All decisions below were explicitly approved by the project owner. They are fixed unless the project owner separately authorizes a change.

### 7.1 Ticket Creation and Customer Relationship

**Status:** Approved

**Decision:**

Every ticket must belong to an existing customer record within the same business workspace.

- Both OWNER and AGENT can create tickets.
- Only active customers can receive new tickets.
- Archived customers cannot receive new tickets.
- A ticket's customer relationship is mandatory.
- Historical tickets remain accessible when their customer is archived.
- Customer and ticket relationships must remain within the authenticated business workspace.

**Reasoning:**

Tickets must be associated with actual business customer records rather than arbitrary customer names or free-text identities.

### 7.2 Ticket Reference Generation

**Status:** Approved

**Decision:**

Every ticket receives a human-readable reference generated sequentially within its business workspace.

**Format:**

`RX-00001`, `RX-00002`, `RX-00003`, and so on.

- The sequence starts independently for each business.
- References use a minimum of five digits and expand naturally beyond five digits.
- References must be unique within their business.
- Generation must be safe under concurrent ticket creation.
- Failed transactions must not leave incorrectly committed sequence changes.

The database ticket ID and human-readable reference serve different purposes. The database ID identifies the ticket in application routes and API operations; the RX reference is displayed to users.

### 7.3 Ticket Categories

**Status:** Approved

**Decision:**

Ticket category is optional.

The predefined categories are:

- General
- Technical
- Billing
- Account
- Other

No unrestricted custom category system is introduced during Phase 5.

### 7.4 Ticket Status Lifecycle

**Status:** Approved

**Decision:**

The approved ticket statuses are:

| Status | Meaning |
|---|---|
| OPEN | Ticket has been created and requires attention. |
| IN_PROGRESS | An agent is actively working on the ticket. |
| WAITING | Work is waiting for another action or information. |
| RESOLVED | The ticket has been marked as resolved. |

Resolved tickets may be reopened by changing their status to OPEN.

OWNER and AGENT can change ticket status.

No mandatory internal note is required to resolve a ticket.

### 7.5 Ticket Priority

**Status:** Approved

**Decision:**

The approved priorities are:

- LOW
- MEDIUM
- HIGH
- URGENT

New tickets default to MEDIUM priority unless another permitted value is explicitly supplied.

Both OWNER and AGENT can change ticket priority.

### 7.6 Ticket Assignment

**Status:** Approved

**Decision:**

Both OWNER and AGENT can assign, reassign and unassign tickets.

- Tickets may remain unassigned.
- Only active AGENT memberships within the same business can receive assignments.
- Agents may assign tickets to themselves.
- Agents may reassign tickets assigned to other agents.
- Deactivated agents cannot receive new assignments.
- Assignment changes must be validated against the authenticated business workspace.

An unassigned ticket must be represented explicitly rather than assigned to an arbitrary or inactive user.

### 7.7 Ticket Visibility and Permissions

**Status:** Approved

**Decision:**

Both OWNER and AGENT can access all tickets belonging to their own business workspace.

AGENT visibility is not restricted to only assigned tickets or unassigned tickets.

Every ticket query and mutation must be scoped to the authenticated membership's `businessId`.

Cross-workspace ticket access must not reveal whether another workspace's ticket exists.

Backend authorization remains authoritative.

### 7.8 Ticket Editing

**Status:** Approved

**Decision:**

Both OWNER and AGENT can edit the following ticket fields:

- Subject
- Description
- Category

Ticket status, priority and assignment must be changed through their dedicated operations rather than through the general ticket-edit operation.

Ticket deletion is not supported in Phase 5.

Historical ticket records must be preserved.

### 7.9 Internal Notes

**Status:** Approved

**Decision:**

Both OWNER and AGENT can add private internal notes to tickets.

- Internal notes are append-only.
- Notes cannot be edited or deleted.
- Notes are visible only to authorized workspace staff.
- Internal notes are never customer-facing.
- Notes must not be exposed through customer-facing interfaces or public ticket access.
- Note authorship and timestamps must be preserved.

A dedicated InternalNote record is used for ticket notes.

### 7.10 Ticket Audit Logging

**Status:** Approved

**Decision:**

Ticket actions reuse the existing AuditLog system.

Ticket audit events include:

- `TICKET_CREATED`
- `TICKET_UPDATED`
- `TICKET_ASSIGNED`
- `TICKET_STATUS_CHANGED`
- `TICKET_PRIORITY_CHANGED`
- `TICKET_NOTE_ADDED`

Audit metadata must be minimal and privacy-conscious.

- Ticket subject and description must not be copied into audit metadata.
- Internal note content must never be copied into audit metadata.
- PII and sensitive content must not be unnecessarily recorded.
- Relevant mutations and their audit records must be committed transactionally.

For ticket edits, the audit metadata records changed field names, not old or new field values.

### 7.11 Ticket Inbox Search, Filtering and Sorting

**Status:** Approved

**Decision:**

Ticket inbox operations use server-side search, filtering, sorting and pagination.

**Search fields:**

- Ticket reference
- Ticket subject
- Customer name
- Customer email

**Filters:**

- Status
- Priority
- Category
- Customer
- Assignee
- Unassigned tickets
- Creation date range

**Sorting:**

Sorting must use a server-approved whitelist of fields and directions.

Supported sorting fields:

- `createdAt`
- `updatedAt`
- `priority`
- `reference`

Both ascending and descending directions are supported.

The default sort is `updatedAt DESC`.

**Pagination:**

- Default page: 1.
- Default page size: 20.
- Maximum page size: 100.

The backend remains responsible for filtering, sorting and pagination. The frontend must not substitute client-side sample-data filtering for the real API.

### 7.12 Active Agent Listing

**Status:** Approved

**Decision:**

The application provides an authenticated, workspace-scoped listing of active AGENT memberships.

- Both OWNER and AGENT may access the listing.
- Only active AGENT memberships from the authenticated business are returned.
- The listing supports ticket assignment and agent identification in the frontend.
- It must not expose agents belonging to another business.

### 7.13 Ticket Details and Data Exposure

**Status:** Approved

**Decision:**

Ticket list responses and ticket detail responses expose explicit, safe DTOs.

Ticket list items include customer and assignee summaries.

Ticket details additionally include:

- Ticket description.
- Customer summary.
- Assignee summary.
- Creator summary.
- Internal notes with author information.

Internal notes are returned in chronological order, oldest first.

Only the information required by the approved ticket workflows should be exposed.

### 7.14 Customer Ticket Statistics and History

**Status:** Approved

**Decision:**

Phase 5 integrates real ticket information into existing Customer Management.

Customer details expose genuine ticket statistics, including:

- Total tickets.
- Open tickets.
- Resolved tickets.

Customer details also expose the last ticket interaction timestamp.

The last ticket interaction is calculated using the latest relevant ticket update or internal-note creation timestamp.

A separate paginated customer ticket-history endpoint provides historical tickets.

Customer ticket history includes the relevant ticket reference, subject, status, priority, category and update timestamp.

The customer profile must use real backend values rather than fabricated ticket counts or sample ticket records.

### 7.15 Archived Customer Restrictions

**Status:** Approved

**Decision:**

Archived customers cannot receive new tickets.

Historical tickets associated with archived customers remain preserved.

Existing customer authorization rules continue to apply when accessing archived customer records and their ticket history.

Ticket history must not be deleted or hidden merely because a customer is archived.

### 7.16 Ticket Mutation Concurrency

**Status:** Approved

**Decision:**

Ticket mutations must use transactional writes and appropriate state-conflict protection.

- Status and priority transitions must guard against conflicting state changes.
- Assignment changes must validate the ticket and assignee within the same business.
- Ticket editing must protect against conflicting writes.
- Audit records must remain consistent with committed mutations.
- A failed mutation must not partially commit its associated audit record.

For concurrent ticket edits, conditional updates protect the fields being changed. A conflict must be reported rather than silently overwriting a conflicting update.

### 7.17 Ticket Mutation Rate Limiting

**Status:** Approved

**Decision:**

Ticket mutation endpoints use a dedicated rate limiter of:

**60 requests per 15 minutes per IP address.**

The dedicated limiter applies to ticket mutation routes.

Read-only ticket endpoints are not additionally throttled by this dedicated ticket mutation limiter.

### 7.18 Ticket API Scope

**Status:** Approved

**Decision:**

Phase 5 provides the following backend operations:

| Operation | Endpoint |
|---|---|
| List tickets | `GET /api/v1/tickets` |
| Create ticket | `POST /api/v1/tickets` |
| Get ticket details | `GET /api/v1/tickets/:ticketId` |
| Edit ticket | `PATCH /api/v1/tickets/:ticketId` |
| Change status | `POST /api/v1/tickets/:ticketId/status` |
| Change priority | `POST /api/v1/tickets/:ticketId/priority` |
| Change assignment | `POST /api/v1/tickets/:ticketId/assignment` |
| Add internal note | `POST /api/v1/tickets/:ticketId/notes` |
| List active agents | `GET /api/v1/team/agents` |
| Customer ticket history | `GET /api/v1/customers/:customerId/tickets` |

All workspace-specific operations must use the authenticated membership as their authorization context.

### 7.19 Frontend Ticket Reference and Navigation

**Status:** Approved

**Decision:**

Ticket detail routes use the database ticket ID.

The human-readable RX reference is displayed in the interface.

The frontend must not use the human-readable reference as a substitute for the database ID in API operations or detail-route identifiers.

### 7.20 Ticket Creation Interface

**Status:** Approved

**Decision:**

The Create Ticket interface uses a searchable customer selector.

- Only active customers are available for new ticket creation.
- Customer name and email are searchable.
- The customer may be preselected using the `customerId` URL query parameter.
- Priority is omitted from the initial Create Ticket form.
- The backend applies the approved MEDIUM default.
- Successful creation displays feedback and returns the user to the ticket inbox.

### 7.21 Ticket Inbox Frontend Integration

**Status:** Approved

**Decision:**

The Ticket Inbox uses real backend data and server-side filtering.

- The URL is the source of truth for committed search, filter, sorting and pagination state.
- Browser Back and Forward navigation restores the corresponding inbox state.
- Search input is locally controlled while typing and committed after the approved debounce period.
- A customer deep-link query parameter is preserved and passed to the backend.
- Null ticket categories display as `—`.
- Date filters support Last 7 Days, Last 30 Days and All Time.
- All Time omits date parameters.
- Bulk-selection controls are excluded because no bulk-operation API exists.

### 7.22 Ticket Details Frontend Integration

**Status:** Approved

**Decision:**

The Ticket Details interface uses real ticket data and approved backend operations.

- Status, priority and assignment changes are applied through their respective APIs.
- Optimistic updates provide immediate feedback.
- Pending states prevent inappropriate duplicate interactions.
- Failed changes revert the displayed value and show an appropriate error.
- Ticket subject, description and category are editable through the approved edit operation.
- Internal-note composition remains available.
- Internal notes are displayed as a private staff-only thread.

The following fabricated or unavailable elements are excluded:

- Public Reply tab.
- Customer-facing reply composer.
- Fabricated SLA card.
- Fabricated activity timeline.
- Fabricated customer statistics.
- Unavailable canned responses.
- Unavailable attachment functionality.

Customer-facing replies and conversations belong to Phase 6. SLA functionality belongs to Phase 9.

### 7.23 Customer Management Frontend Integration

**Status:** Approved

**Decision:**

The existing approved Customer Management screen is preserved.

- Existing Total, Open and Resolved ticket statistics use real backend values.
- The Last interaction column remains `—` in the customer list because the list DTO does not provide that statistic.
- Customer ticket history displays five tickets per page.
- Ticket references are displayed as RX references.
- Customer ticket-history links use database ticket IDs.
- The New Ticket action carries the selected customer ID into the Create Ticket workflow.
- No unnecessary customer-screen redesign or additional backend changes are introduced.

### 7.24 Phase 5 Feature Boundaries

**Status:** Approved

**Decision:**

Phase 5 implements internal ticket management and its customer-profile integration.

The following features remain outside Phase 5:

| Feature | Planned phase |
|---|---|
| Customer-visible ticket replies and conversations | Phase 6 |
| Customer portal authentication and secure access | Phase 6 |
| Attachments and customer-facing communication | Phase 6 |
| Email notifications | Phase 7 |
| Socket.IO and realtime updates | Phase 7 |
| Notification retries and delivery workflows | Phase 7 |
| Dashboard analytics and reporting | Phase 8 |
| SLA policies and tracking | Phase 9 |
| Canned responses | Phase 9 |

No Phase 6 or later functionality is authorized merely by completing Phase 5.

### 7.25 Phase 5 Completion and Acceptance

**Status:** Approved — Complete

**Decision:**

Phase 5 is considered implemented and accepted after the completion and formal acceptance of:

- Phase 5A — Ticket Management Database Foundation.
- Phase 5B — Ticket Management Backend.
- Phase 5C — Ticket Management Frontend Integration.

The implementation and independent verification results include:

- Phase 5A database foundation and migration verification.
- Phase 5B backend test suite: 205/205 tests passed.
- Phase 5C frontend test suite: 194/194 tests passed.
- Frontend typecheck: clean.
- Frontend lint: 0 errors and 0 warnings.
- Frontend production build: successful.
- Independent implementation audits completed.
- No unresolved mandatory corrections at Phase 5C acceptance.

The six non-blocking Stage 5C-6 observations are recorded in `Phases.md` as deferred follow-up items. They do not prevent Phase 5 acceptance.

---

## 8. Phase 6 — Customer Portal and Communication Decisions

The following decisions govern Phase 6 Customer Portal and Communication, including:

- **Phase 6A — Customer Access Foundation** (access tokens, customer sessions, access-link management, exchange and logout)
- **Phase 6B — Public Submission and Portal Reads** (public ticket submission, idempotency, customer-safe reads)
- **Phase 6C — Conversation Replies** (customer and staff public replies and conversation reads)
- **Phase 6D — Attachments and Malware Scanning** (8-stage roadmap: database foundations, storage foundations, upload pipeline, malware scanning, secure downloads, frontend, final verification)
- **Phase 6E — Public Customer Submission Frontend** (public portal and submission UI)

Phase 6A and 6B decisions were approved through frozen stage contracts across multiple review rounds. Where the original contract numbered its decisions (the Phase 6B Implementation Contract contained 45 numbered decisions), this document consolidates them into readable entries and records the original decision numbers for traceability. For Phase 6B Decisions 9–32, the verbatim contract wording could not be recovered from preserved records; those decisions are documented here at contract level based on verified implementation evidence and audit records, and are explicitly marked as reconstructed wording rather than verbatim preservation.

All decisions below were explicitly approved by the project owner. They are fixed unless the project owner separately authorizes a change.

### Phase 6A — Customer Access Foundation Decisions

### 8.1 Customer Access Token and Session Models

**Status:** Approved

**Decision:**

Phase 6 introduces two dedicated database models for customer portal access:

- `CustomerAccessToken` — a ticket-specific secure access link. It stores only the SHA-256 `tokenHash` of the raw token (`tokenHash` is unique); the raw token is never persisted. It records `businessId`, `ticketId`, `customerId`, `status` (`ACTIVE`, `REVOKED`, `EXPIRED`), absolute `expiresAt`, `revokedAt`, `revokedByUserId`, audit-only `lastUsedAt`/`useCount`, `source`, `createdByUserId`, and `createdAt`, with cascade relations to Business, Ticket and Customer and SetNull relations for issuer/revoker users.
- `CustomerSession` — an authenticated customer session scoped to exactly one ticket, customer and business, and derived from one `accessTokenId`. It likewise stores only `tokenHash`, records `expiresAt`, `revokedAt`, `lastUsedAt`, `createdAt`, and cascades with its parent records.

`AuditLog` gains an optional `actorCustomerId` relation so customer-initiated events can be attributed without impersonating staff users.

**Reasoning:**

Customer access must be revocable, auditable and isolated per ticket without reusing staff sessions or exposing reusable credentials.

### 8.2 One Active Access Link per Ticket

**Status:** Approved

**Decision:**

At most one valid `ACTIVE` access link may exist per ticket. This is enforced at the database level by the partial unique index `CustomerAccessToken_one_active_per_ticket` on `("ticketId") WHERE "status" = 'ACTIVE'`, backed by transaction ordering in application code.

**Reasoning:**

Multiple concurrently valid links for one ticket would make revocation and session attribution ambiguous.

### 8.3 Access-Link Lifecycle: Issue, Reissue, Revoke and List

**Status:** Approved

**Contract decisions consolidated:** Phase 6A stage contracts for access-link management.

**Decision:**

Staff access-link management is provided under `/api/v1/tickets/:ticketId/access-links`:

- **Issue** (`POST /:ticketId/access-links`) creates a link only when no genuinely valid ACTIVE link exists; otherwise it returns `409 ACCESS_LINK_ACTIVE_EXISTS`. An expired-but-still-ACTIVE link must transition to `EXPIRED` before the check, and the transition must be concurrency-safe with the partial unique index.
- **Reissue** (`POST /:ticketId/access-links/reissue`) always creates a fresh link. If a previous ACTIVE link exists it is revoked together with every customer session derived from it, inside the same transaction; if the previous link has already expired or been revoked, a fresh link is still issued without failing.
- **Revoke** (`POST /:ticketId/access-links/:linkId/revoke`) revokes the selected ACTIVE link and all sessions derived from it atomically.
- **List** (`GET /:ticketId/access-links`) returns safe metadata only — never token hashes or previously generated raw tokens.

**Reasoning:**

Link rotation and revocation must be atomic so a revoked link can never leave live customer sessions behind.

### 8.4 Staff Authorization and Tenant Isolation for Access Links

**Status:** Approved

**Decision:**

Both OWNER and AGENT may issue, reissue, revoke and list access links through the existing staff authentication, membership and role guards. Every operation must be scoped to the authenticated membership's `businessId` and the verified parent ticket; cross-tenant or unknown tickets return 404 without revealing existence. Client-supplied business identifiers are never trusted.

**Reasoning:**

Access links are credential-issuance operations and require the same tenant isolation as all ticket mutations.

### 8.5 Access-Link and Session Lifetimes

**Status:** Approved

**Decision:**

Access links expire after 30 days and customer sessions after 7 days, both as **absolute** expiries measured from creation. There is no sliding renewal: using a link or session never extends its original expiry. `lastUsedAt` and `useCount` are audit-only fields.

**Reasoning:**

Absolute lifetimes bound the exposure window of portal credentials.

### 8.6 Secure Token Handling and Access URL

**Status:** Approved

**Decision:**

- Raw access tokens are generated with the existing cryptographically secure token utility and only their SHA-256 hashes are stored.
- The raw token is returned exactly once, in the successful issue/reissue response, as part of the access URL.
- The access URL is constructed as `${CLIENT_URL}/support/access?token=<raw-token>` using the existing configured frontend base URL; no additional URL configuration is introduced.
- Raw tokens, hashes and access URLs must never appear in logs, API error responses, audit metadata, or idempotency records.

**Reasoning:**

Hash-only storage limits the impact of database exposure, and single-disclosure URLs prevent credential replay from stored data.

### 8.7 Access-Link Sources and Staff-Created Ticket Issuance

**Status:** Approved — implemented

**Decision:**

`CustomerAccessToken.source` uses the `CustomerAccessSource` enum: `PORTAL_SUBMISSION`, `STAFF_CREATE`, `STAFF_ISSUED`, `STAFF_REISSUED`. The `STAFF_CREATE` value is preserved for the approved requirement that access links be automatically generated when staff create tickets.

**Implementation record:**

Automatic access-link issuance on staff-created tickets (`POST /api/v1/tickets`) is implemented as approved. Staff ticket creation atomically creates the ticket, its `TICKET_CREATED` audit entry, one `CustomerAccessToken` with `source: "STAFF_CREATE"` and `status: "ACTIVE"`, and the `CUSTOMER_ACCESS_ISSUED` audit entry inside a single database transaction (`server/src/modules/tickets/tickets.service.ts`). Only the SHA-256 token hash is persisted; the raw token never reaches the database. Audit metadata records only `{accessLinkId, source}` — no raw token, hash or URL. The one-time access URL is disclosed exactly once, in the ticket-creation 201 response (`{ticket, access: {url, expiresAt}}`); no GET or list endpoint exposes it. The partial unique index on active tokens per ticket remains the database backstop. This requirement is no longer outstanding.

**Reasoning:**

Every ticket that a customer may need to access must have a secure link regardless of how the ticket was created.

### 8.8 Concurrency and Lock Ordering

**Status:** Approved

**Decision:**

Customer-access write transactions follow a consistent lock order: the parent `Ticket` row is locked `FOR UPDATE` first (where needed), then the `CustomerAccessToken` row, then derived `CustomerSession` rows. Token exchange is the approved special case: it locks the `CustomerAccessToken` row and inserts the session without acquiring the Ticket lock, so it cannot deadlock with staff mutations.

Exchange and staff revoke/reissue serialize on the same access-link row: if exchange commits first, a later revoke invalidates the new session; if revoke commits first, exchange observes the revoked/expired state and creates nothing. Customer authentication revalidates the parent link on every request, and future customer mutations must revalidate and lock the associated link inside their write transaction.

The partial unique index remains as a database backstop; unexpected unique conflicts map to approved conflict responses without exposing constraint names, and retries are bounded.

**Reasoning:**

Deterministic lock ordering prevents deadlocks and guarantees that revocation is never bypassed by an in-flight exchange.

### 8.9 Customer Session Authentication and Parent Revalidation

**Status:** Approved

**Decision:**

Customer portal requests authenticate through a dedicated customer-session mechanism, separate from staff authentication:

- A dedicated `requireCustomerAuth` middleware resolves the session cookie, loads the `CustomerSession` with its `accessToken`, `ticket` and `customer`, and attaches a customer auth context.
- On **every** authenticated request the session must be unrevoked and unexpired, the parent `CustomerAccessToken` must exist, remain `ACTIVE` and unexpired, and the session↔token↔ticket↔customer↔business relationships must be fully consistent; any violation yields a generic 401.
- `requireCustomerTicketAccess` additionally binds the requested `:ticketId` to the session's ticket; mismatches return 404.
- Archived customers retain access: customer archival status is deliberately excluded from session validity. Archiving prevents new public submissions but does not revoke existing links or sessions; only normal expiry or explicit revocation ends access.

**Reasoning:**

Parent-token revalidation makes link revocation immediately effective for all derived sessions, and ticket scoping prevents cross-ticket access.

### 8.10 Customer Session Cookie

**Status:** Approved

**Decision:**

Customer sessions are carried in a dedicated cookie named `resolvex_customer_session` (configurable via `CUSTOMER_SESSION_COOKIE_NAME`) with:

- `HttpOnly`, `SameSite=Lax`, `Secure` in production.
- A ticket-scoped path `/api/v1/portal/tickets/:ticketId`, so sessions for different tickets are isolated and unrelated ticket sessions are unaffected by one ticket's logout.
- `maxAge` derived from the session's absolute expiry.

Staff session cookies and staff authentication are unchanged.

**Reasoning:**

Per-ticket cookie paths provide session isolation across tickets while keeping credentials out of JavaScript reach.

### 8.11 Access-Link Exchange

**Status:** Approved

**Decision:**

`POST /api/v1/portal/session/exchange` exchanges a raw access token for a customer session:

- The token is accepted exclusively in the JSON request body via a strict `{ token: string }` schema — never via query parameter, URL or route parameter.
- The endpoint is public (no staff or customer authentication) and is protected by the dedicated `customerExchangeLimiter` (10 requests per 15 minutes per IP) plus the existing global origin check.
- Inside one transaction the access-token row is locked `FOR UPDATE`, revalidated for existence, `ACTIVE` status and unexpired absolute expiry, and all ticket/customer/business relationships are verified; inconsistent relationships get the same generic invalid-link response as unknown tokens.
- Each successful exchange creates a **new independent** `CustomerSession` with a fresh 7-day absolute expiry; multiple sessions may coexist for one link (e.g. different devices), a new exchange never revokes existing sessions, and reusing the link never extends its 30-day expiry.
- `lastUsedAt` is updated and `useCount` incremented atomically with session creation; failed exchanges never increment usage.
- One `CUSTOMER_SESSION_CREATED` audit record is written with safe metadata only.
- The response is minimal: `{ ticketId, sessionExpiresAt }` plus the session cookie. Session token-hash collisions are handled with a bounded single retry.
- Archived customers may exchange valid existing links.

**Reasoning:**

Exchange converts a shareable link into a scoped, expiring session while preserving multi-device access and immediate revocation semantics.

### 8.12 Customer Logout

**Status:** Approved

**Decision:**

`POST /api/v1/portal/tickets/:ticketId/logout` provides tolerant, idempotent logout:

- It does **not** require `requireCustomerAuth` or `requireCustomerTicketAccess` — logout must succeed for expired, revoked, invalid or missing sessions.
- It uses a dedicated `customerLogoutLimiter` (30 requests per 15 minutes per IP), separate from the exchange limiter.
- It revokes only the presented session, and only when `session.ticketId` matches the requested ticket; it never revokes by `accessTokenId` and never affects sibling or other-ticket sessions.
- It always returns `204 No Content` and clears the ticket-scoped cookie, including for repeated, missing-cookie or invalid-cookie requests.

**Reasoning:**

Logout must be safe to retry and must never terminate unrelated customer sessions.

### 8.13 Customer-Facing Rate Limits

**Status:** Approved

**Decision:**

Approved Phase 6A rate limits (all per IP, 15-minute windows, sharing the existing 429 response):

- Access-link exchange: 10 requests (`customerExchangeLimiter`).
- Staff access-link mutations (issue/reissue/revoke): 30 requests (`accessLinkLimiter`).
- Customer logout: 30 requests (`customerLogoutLimiter`).

A 60-per-15-minute "customer portal" limiter was approved as a planning default during contract review, but portal read endpoints were subsequently contracted **without** a dedicated GET limiter (see 8.27–8.29); no dedicated customer-portal read limiter exists or is claimed.

**Reasoning:**

Credential-issuing and session endpoints receive stricter limits than ordinary reads.

### 8.14 Customer Access Audit Logging

**Status:** Approved

**Decision:**

Access-link and session lifecycle events reuse the existing `AuditLog` system with the approved actions:

- `CUSTOMER_ACCESS_ISSUED`, `CUSTOMER_ACCESS_REISSUED`, `CUSTOMER_ACCESS_REVOKED` — staff-initiated, `actorUserId` set.
- `CUSTOMER_SESSION_CREATED`, `CUSTOMER_SESSION_REVOKED` — customer-initiated where applicable, `actorCustomerId` set.

Audit metadata contains only approved identifiers and safe operational details (e.g. link/session IDs, ticket ID, source, revoked-session counts). Raw tokens, token hashes, access URLs, customer emails, names and message contents are never recorded.

**Reasoning:**

Credential lifecycle events must be auditable without creating a credential or PII leak through the audit trail.

### Phase 6B — Public Submission and Portal Reads Decisions

The Phase 6B Implementation Contract contained 45 numbered product decisions. Decisions 1–8 and 33–35 are preserved here with their original wording; Decisions 36–45 are preserved as clarified contract text; Decisions 9–32 are consolidated into the topical entries below at contract level — their verbatim wording could not be recovered from preserved records and is not reproduced.

### 8.15 Public Submission Endpoint and Business Resolution

**Status:** Approved

**Contract decisions consolidated:** Decision 2 (verbatim), Decision 13 (contract-level), Decision 36 (clarified), Decision 42 (clarified), Decision 43 (clarified, partial).

**Decision:**

- Public ticket submission uses `POST /api/v1/public/businesses/:businessSlug/tickets`.
- The business is resolved by its unique `slug`; the tenant context is derived entirely from the resolved business — `businessId` is never accepted from the request body.
- `Business.isActive Boolean @default(true)` was added; existing businesses default to active. Unknown **or** inactive businesses return the same generic `404` — "This business is unavailable." — so business existence is not revealed.
- Middleware order is fixed: global origin check → `publicSubmissionLimiter` → slug parameter validation → business resolution/active check → `Idempotency-Key` header validation → strict body validation → submission transaction.

**Reasoning:**

Slug-based public resolution lets customers submit without staff accounts while keeping tenant derivation server-side and non-enumerating.

### 8.16 Public Submission Request Fields

**Status:** Approved

**Contract decisions consolidated:** Decision 5 (verbatim).

**Decision:**

The public submission body accepts exactly:

- `name` — required.
- `email` — required.
- `subject` — required.
- `description` — required.
- `category` — optional.

Unknown or protected fields — including priority, assignee, status, and business/customer identifiers — are rejected. The server forces: priority `MEDIUM`, assignee `null`, status `OPEN`, and derives customer and business IDs itself.

**Reasoning:**

Public callers must not be able to influence triage fields or tenant identity.

### 8.17 Customer Matching and Archived Customer Handling

**Status:** Approved

**Contract decisions consolidated:** Decision 4 (verbatim), Decision 17 (contract-level), Decision 41 (clarified).

**Decision:**

- Customer email is normalized by trimming surrounding whitespace and converting to lowercase, then matched against customers **within the resolved business only** — the same email may exist in different businesses.
- An existing **active** customer is reused; a new customer is created when no match exists; the existing `[businessId, email]` uniqueness constraint plus bounded retry/re-match handles concurrent creation.
- A submission matching an **archived** customer is rejected with the generic `400` — "Unable to process this submission." — identical to other non-revealing submission failures, so archival cannot be probed.
- Inside the submission transaction, a matched existing customer row is locked with `SELECT … FOR UPDATE` and its archival status is rechecked, serializing against concurrent archive/restore operations.

**Reasoning:**

Email matching must be race-safe and must not leak customer archival state to the public.

### 8.18 Public Submission Rate Limiting

**Status:** Approved

**Contract decisions consolidated:** Decision 3 (verbatim), Decision 25 (contract-level).

**Decision:**

- A dedicated `publicSubmissionLimiter` allows 10 attempts per 15 minutes per IP, independent of the exchange, logout and staff limiters, returning the standard `429` response when exceeded.
- Invalid and duplicate (idempotent replay) attempts count toward the limiter — the limiter runs before header and body validation.

**Reasoning:**

Public unauthenticated submission is an abuse surface and must be throttled before any validation work.

### 8.19 Submission Audit Logging

**Status:** Approved

**Contract decisions consolidated:** Decision 8 (verbatim).

**Decision:**

Within the same database transaction as the submission, two audit records are created:

- `TICKET_CREATED` with `actorCustomerId` set to the matched/created customer.
- `CUSTOMER_ACCESS_ISSUED` with safe metadata and `CustomerAccessSource.PORTAL_SUBMISSION`.

No unnecessary audit data is added; metadata contains identifiers only — never raw tokens, URLs, bodies or PII.

**Reasoning:**

Submission and credential issuance must be attributable atomically with the writes they describe.

### 8.20 Customer-Facing Ticket DTO

**Status:** Approved

**Contract decisions consolidated:** Decision 6 (verbatim — owner-confirmed six fields), Decision 37 (clarified).

**Decision:**

Customer-facing ticket responses expose exactly six fields:

`{ reference, subject, category, status, createdAt, updatedAt }`

- The description is not a ticket field in customer responses; the original customer-authored description is represented by the initial public `Message` and is read through the messages endpoint.
- Database ticket IDs remain in authorized portal URLs and session scoping only; customer-facing response bodies expose the public `reference` and never expose `ticketId`, `businessId`, `customerId`, priority, assignee, internal notes, staff activity, audit data or internal metadata.

**Reasoning:**

Customers see a safe public projection; internal triage and identity fields never cross the portal boundary.

### 8.21 Message Model and Sender Identity

**Status:** Approved

**Contract decisions consolidated:** Decision 1 (verbatim), Decisions 9 and 27 (contract-level), Decision 38 (clarified), part of Decision 44 (clarified).

**Decision:**

- A dedicated `Message` model supports the immutable initial customer message and future customer/staff replies. `InternalNote` remains a strictly separate staff-only model.
- `MessageSenderType` is `CUSTOMER` or `STAFF`. A database CHECK constraint enforces exactly one sender identity: CUSTOMER messages carry `customerId` with `userId` null; STAFF messages carry `userId` with `customerId` null. `Message.userId` references `User.id`, not `Membership.id`.
- The model records `ticketId`, `senderType`, optional `customerId`/`userId`, `body` and `createdAt`, with indexes supporting ticket-scoped chronological reads.
- No reply functionality was implemented in Phase 6B; replies belong to Phase 6C.

**Reasoning:**

A single public-message model with enforced sender identity keeps the customer-visible conversation structurally separate from private staff notes.

### 8.22 PublicSubmissionIdempotency Model

**Status:** Approved

**Contract decisions consolidated:** Decisions 13–16 (contract-level reconstruction), Decision 23 (contract-level).

**Decision:**

A dedicated `PublicSubmissionIdempotency` model records each accepted submission key:

- Unique constraint `@@unique([businessId, keyHash])` scopes idempotency per business.
- It stores `keyHash` (SHA-256 of the client key — the raw key is never persisted), `requestHash` (SHA-256 of the canonical normalized payload), the created `ticketId`, and `expiresAt`.
- Indexes support expiry scanning and ticket lookup.
- Expired records remain reusable: an expired row may be claimed again rather than requiring deletion first (see 8.25).

**Reasoning:**

Server-side idempotency keyed by business prevents duplicate tickets from retried or double-submitted requests without storing client keys.

### 8.23 Idempotency-Key Header Contract

**Status:** Approved

**Contract decisions consolidated:** Decisions 28–32 (contract-level reconstruction).

**Decision:**

- Every public submission requires an `Idempotency-Key` header; a missing or malformed key is rejected with `400` before body validation.
- The key is case-sensitive and is never normalized; surrounding or interior whitespace is rejected rather than silently trimmed.
- Only the SHA-256 hash of the key is ever persisted or compared.

**Reasoning:**

A mandatory client-supplied key gives retries a stable identity while hash-only storage avoids credential retention.

### 8.24 Idempotency Payload Hashing

**Status:** Approved

**Contract decisions consolidated:** Decision 33 (verbatim), part of Decision 32 (contract-level).

**Decision:**

Before hashing, the request payload is normalized canonically:

- Trim surrounding whitespace from name, email, subject and description.
- Convert email to lowercase.
- Preserve the original letter casing of name, subject and description.
- Treat omitted `category` and explicit `null` category as equivalent.
- Include all five normalized fields in the payload hash.
- Exclude the idempotency key and business ID from the payload hash; business scope is enforced separately by the `[businessId, keyHash]` uniqueness.

**Reasoning:**

Semantic normalization ensures cosmetic differences (whitespace, email casing, null-vs-omitted category) do not defeat idempotent replay, while meaningful payload changes are detected as conflicts.

### 8.25 Idempotency Replay, Conflict, Expiry and Concurrency

**Status:** Approved

**Contract decisions consolidated:** Decision 16 (contract-level), Decision 23 (contract-level), Decision 35 (verbatim), Decision 40 (clarified).

**Decision:**

- A repeated request with the same business, key and payload hash returns the safe duplicate response `200 { duplicate: true, message: "This submission has already been processed." }` — it never returns the ticket or the access URL again.
- The same key with a different payload hash returns `409` — "This submission conflicts with an existing request."
- For simultaneous requests with the same business, key and payload: the first creates the submission and idempotency record in its transaction; the second waits on the uniqueness check, then replays the safe `200` response if the first committed, or proceeds to create if the first rolled back. Retries are bounded — no unlimited retry loops.
- Expired idempotency records are reused through a conditional atomic update (`UPDATE … WHERE expiresAt <= now`), never delete-and-insert; a concurrent claim that loses the race rolls back and retries within the bound.
- The raw access URL is never exposed through a duplicate response.

**Reasoning:**

Replay safety, conflict detection and bounded concurrency handling make public submission safe under retries, double-clicks and races.

### 8.26 Submission Transaction and Access-Token Creation

**Status:** Approved

**Contract decisions consolidated:** Decisions 19–22 (contract-level reconstruction), Decision 24 (contract-level), Decision 34 (verbatim), Decision 41 (clarified), Decision 45 (clarified).

**Decision:**

- The entire submission is one database transaction covering: idempotency pre-check, customer match/create (with `FOR UPDATE` lock and archival recheck), business-scoped ticket reference allocation, `Ticket` creation, the initial immutable CUSTOMER `Message` (body = submitted description), hashed `CustomerAccessToken` creation, both audit records, and the idempotency row. Any failure rolls back all writes.
- The public access token is created directly inside this transaction using the existing token utilities: stored hash-only, `source = PORTAL_SUBMISSION`, `ACTIVE` status, 30-day absolute expiry.
- The access URL is built with the existing `buildAccessUrl` utility and existing frontend base URL configuration; the raw URL appears only in the first successful `201` response and never in logs, audit metadata or idempotency records. No additional frontend URL setting is introduced.
- The `201` response returns the six-field public ticket DTO plus `{ access: { url, expiresAt } }`; it never creates a customer session and never sends email.

**Reasoning:**

Atomicity guarantees a submission either fully exists (ticket + message + link + audits + idempotency) or not at all, and single-disclosure of the access URL prevents credential leakage.

### 8.27 Portal Read Authentication and Ticket Scoping

**Status:** Approved

**Contract decisions consolidated:** Decision 18 (contract-level), Decision 37 (clarified), part of Decision 39 (clarified).

**Decision:**

- Customer portal reads live under `/api/v1/portal/tickets/:ticketId` and `/api/v1/portal/tickets/:ticketId/messages`.
- Every request reuses the existing customer authentication chain: `requireCustomerAuth` (which revalidates the parent `CustomerAccessToken` per 8.9) → ticket parameter validation → `requireCustomerTicketAccess` (session↔ticket binding; mismatch → 404).
- Database ticket IDs are used for routing and session scoping only; response bodies expose the public `reference`.
- No new rate limiter was added to the read endpoints; the existing exchange and logout limiters are unchanged. (See 8.13 for the superseded portal-read limiter note.)
- Staff authentication and authorization are untouched.

**Reasoning:**

Portal reads inherit the accepted Phase 6A session guarantees without weakening them or adding unapproved surface.

### 8.28 Portal Ticket Read Response

**Status:** Approved

**Contract decisions consolidated:** Decision 6 (verbatim, read-side application), Decision 37 (clarified).

**Decision:**

`GET /api/v1/portal/tickets/:ticketId` returns the customer-safe ticket DTO — exactly `{ reference, subject, category, status, createdAt, updatedAt }` — reusing the shared public-ticket mapper. It never includes description (served via the initial message), ticket/business/customer IDs, priority, assignee, internal notes, audit data or staff metadata.

**Reasoning:**

One shared safe DTO guarantees identical privacy boundaries for submission responses and portal reads.

### 8.29 Portal Message Read Response and Cursor Pagination

**Status:** Approved

**Contract decisions consolidated:** Decision 7 (verbatim), Decision 39 (clarified), part of Decisions 19–22 (contract-level).

**Decision:**

`GET /api/v1/portal/tickets/:ticketId/messages` returns:

`{ messages: [{ id, body, senderType, createdAt }], pagination: { nextCursor, hasMore } }`

- Only `Message` records with `senderType` `CUSTOMER` or `STAFF`; `InternalNote` records can never appear. Sender names, emails, `customerId`, `userId`, `ticketId` and other private fields are never exposed.
- Ordering is strictly oldest-first: `createdAt ASC, id ASC`.
- Pagination is keyset-based on `(createdAt, id)` — never offset. Query parameters are strictly validated: `limit` (integer, default 20, minimum 1, maximum 50) and optional `cursor`; unknown parameters, invalid limits and malformed cursors return `400 VALIDATION_ERROR`.
- The cursor is an opaque Base64URL-encoded JSON `{ createdAt, id }`, decoded and validated before use, and every query is pinned to the authenticated session's ticket so a cursor can never cross ticket scope.
- `hasMore` is determined by fetching `limit + 1` rows; `nextCursor` is generated from the last returned message only when another page exists, otherwise `null`. Empty collections return `{ messages: [], pagination: { nextCursor: null, hasMore: false } }`.

**Reasoning:**

A stable, scope-pinned keyset contract gives customers complete, duplicate-free conversation history without exposing internals.

### 8.30 Customer Portal Read Privacy Boundary

**Status:** Approved

**Contract decisions consolidated:** part of Decisions 26–27 coverage (contract-level), supporting Decisions 6, 7, 18 and 37.

**Decision:**

All customer-facing portal responses are built from explicit safe DTOs. Internal-only data — ticket description-as-field, priority, assignee identity, internal notes, audit records, staff emails/IDs, customer emails, business/customer/ticket internal IDs — is structurally excluded rather than filtered after the fact. Customer responses must not be distinguishable in a way that reveals whether an archived customer, unavailable business or unauthorized ticket exists (see 8.31).

**Reasoning:**

Structural DTO separation is the only reliable guarantee that internal ticket data cannot leak through the public portal.

### 8.31 Error Response Contract

**Status:** Approved

**Contract decisions consolidated:** Decision 26 (contract-level), Decision 43 (clarified).

**Decision:**

Phase 6B public-surface errors use fixed, non-revealing responses:

- Unknown or inactive business: `404` — "This business is unavailable."
- Archived customer match: `400` — "Unable to process this submission."
- Invalid body or idempotency header: `400` validation error.
- Same idempotency key with a different payload: `409` — "This submission conflicts with an existing request."
- Rate limit exceeded: `429` using the existing standard response.
- Invalid/revoked/expired access link or session: generic `401` responses that do not distinguish the failure cause.
- Unauthorized or cross-ticket portal access: `404`.

**Reasoning:**

Uniform error shapes prevent the public surface from becoming an enumeration oracle for businesses, customers, tickets or credentials.

### 8.32 Foreign Keys, Indexes and Database Constraints

**Status:** Approved

**Contract decisions consolidated:** Decisions 10–12 (contract-level reconstruction), Decision 44 (clarified).

**Decision:**

Approved referential behavior for the Phase 6B schema:

- `Message` → `Ticket`: CASCADE; `Message` → `Customer`: RESTRICT; `Message` → `User`: RESTRICT.
- `PublicSubmissionIdempotency` → `Ticket`: CASCADE; `PublicSubmissionIdempotency` → `Business`: RESTRICT.
- `CustomerAccessToken`/`CustomerSession` cascade with Business, Ticket and Customer; issuer/revoker user relations use SetNull.
- The `Message` sender-identity CHECK constraint, `[ticketId, createdAt, id]` message ordering index, `[businessId, keyHash]` idempotency uniqueness, `tokenHash` uniqueness, and the one-active-link partial unique index are all enforced in the migration.
- No composite foreign keys or other unapproved raw SQL constraints were introduced.

**Reasoning:**

Delete behavior preserves audit-relevant customer/user records while allowing ticket-scoped data to cascade correctly, and database-level constraints backstop application invariants.

### 8.33 Deferred Phase 6B Boundaries

**Status:** Approved

**Decision:**

The following are explicitly outside Phase 6B and remain deferred:

- Customer and staff replies/conversation functionality — Phase 6C.
- Attachments and malware scanning — Phase 6D.
- Customer portal and submission frontend — Phase 6E.
- Email delivery and notifications, Socket.IO — Phase 7.
- Dashboard sample-value replacement — final work before Local MVP publication.
- Password reset, payment integrations and unrelated features.
- Unrequested refactoring or cleanup.

Phase 6B must not pull future-phase work into its scope.

**Reasoning:**

Frozen phase boundaries prevent scope creep and preserve the staged audit trail.

### 8.34 Phase 6C Conversation Implementation

**Status:** Approved — Implemented

**Decision:**

Public ticket conversations use the shared `Message` model with `senderType` `CUSTOMER` or `STAFF`. `InternalNote` remains a strictly separate staff-only model and is never exposed through any customer or public-message endpoint.

- Customer conversation endpoints live under `/api/v1/portal/tickets/:ticketId/messages` and require the ticket-scoped customer session established by access-link exchange. Staff conversation endpoints live under `/api/v1/tickets/:ticketId/messages` and require OWNER or AGENT workspace membership.
- Both sides share the same contract: oldest-first keyset pagination on `(createdAt, id)` with an opaque Base64URL cursor, default limit 20 (1–50), and a four-field message DTO (`id`, `body`, `senderType`, `createdAt`) that exposes no sender IDs, emails or other PII.
- Reply bodies are strict `{body}` objects: trimmed, 1–10,000 characters, unknown properties rejected. Customer replies are limited to 10 per 15 minutes per IP; staff replies use the shared ticket limiter (60 per 15 minutes per IP).
- Each accepted reply atomically creates the message, bumps only `Ticket.updatedAt`, and writes one `MESSAGE_CREATED` audit entry with the correct customer or staff actor. Replies never change status, priority, category or assignment, are allowed on every ticket status, carry no idempotency, and never create or modify internal notes.
- The customer portal exchanges access-link tokens at `/support/access?token=…` for a ticket-scoped session cookie, then renders the conversation at `/support/ticket/:ticketId`. The staff ticket detail screen shows the public conversation separately from the private internal-notes thread.

**Explicitly deferred:** attachments and malware scanning, email/notification delivery, Socket.IO or any realtime behavior, and a CLOSED ticket status.

---

### 8.35 Phase 6D — Attachments and Malware Scanning Contract Governance

**Status:** Contract approved — Phase 6D.1 closed; no implementation stage authorized.

**Decision:**

The project owner explicitly approved the consolidated Phase 6D implementation contract on 28 December 2026. The exact owner approval statement is recorded verbatim:

> I approve `Phase-6D-Implementation-Contract_DRAFT_v0.4_2026-12-28.md` as the authoritative consolidated Phase 6D implementation contract. Record this exact version as `APPROVED—AUTHORITATIVE`, dated 2026-12-28, preserving complete approval statement and immutable approval history. Close Phase 6D.1 per D172. This does NOT authorize implementation. Stage 6D.2 remains unauthorized until Devin prepares a separate exact Stage 6D.2 implementation contract under D175, owner reviews and explicitly approves it under D160/D177. Existing open items/recommendations/owner decisions/evidence/audit/stage boundaries remain. No repo/DB/migration/dependency/implementation/test/Git/deployment authorized.

**Approval record:**

- **Document:** `Phase-6D-Implementation-Contract_DRAFT_v0.4_2026-12-28.md` (version 0.4)
- **Recorded status:** `APPROVED—AUTHORITATIVE`
- **Approval date:** 2026-12-28
- **Prior versions preserved:** draft v0.1, v0.2, v0.3 and all review findings remain unchanged; this approval applies only to v0.4 as named above.
- **Source register:** preliminary Decisions 1–226 register (`ResolveX_Preliminary_Decisions_1-226_Register_REV2026-12-28.xlsx`), including owner-approved clarifications D219–D226 and the D153/D165 provenance clarification.

**Phase 6D.1 closure:** Phase 6D.1 (authoritative contract consolidation and approval) is formally closed under Decision D172, effective 2026-12-28.

**Stage boundaries (unchanged):**

- **Stage 6D.2 is NOT AUTHORIZED.** Approval of the consolidated Phase 6D contract does not authorize any implementation stage.
- Under Decision D175, Devin may prepare a **separate** Stage 6D.2 implementation contract for owner review; that contract must satisfy Decision D176.
- Owner approval of that separate Stage 6D.2 contract is required under Decisions D160/D177 before any 6D.2 implementation may begin.
- Each subsequent stage (6D.3–6D.8) requires its own exact implementation contract, explicit owner approval, independent audit, and formal owner acceptance.
- All open items, recommendations, owner decisions, evidence requirements, audit requirements, and stage boundaries recorded in the approved contract remain in effect and are not resolved by this approval record.

### 8.36 Phase 6D — Owner-Approved Eight-Stage Roadmap Amendment

**Status:** Owner-approved roadmap amendment — documentation only; no implementation authorized.

**Decision:**

On 30 December 2026 the project owner explicitly approved the following exact eight-stage Phase 6D roadmap as the controlling roadmap for Phase 6D:

1. **6D.1 — Freeze Requirements**
2. **6D.2 — Database Foundations**
3. **6D.3 — Storage Foundations**
4. **6D.4 — Upload Pipeline**
5. **6D.5 — Malware Scanning**
6. **6D.6 — Secure Downloads**
7. **6D.7 — Frontend**
8. **6D.8 — Final Verification**

**Authority and supersession:**

- This roadmap is owner-approved and supersedes conflicting Phase 6D stage numbering, stage names, and work allocation recorded in the consolidated Phase 6D Implementation Contract v0.4 / decision D136 — in particular the v0.4/D136 allocation that assigned the scanner/malware worker to stage 6D.4 and backend APIs to stage 6D.5.
- The supersession is **limited to roadmap allocation only**. The consolidated contract v0.4 (`APPROVED—AUTHORITATIVE`, 2026-12-28), decision D136, and all historical contract artifacts are preserved unchanged as historical records; they are not destructively rewritten.
- The accepted Stage 6D.2 implementation contract (v1.10) and accepted Stage 6D.3 implementation contract (v1.3) remain accepted. Stage 6D.2 and 6D.3 technical requirements, acceptance status, and deferred observations are unchanged by this amendment.
- All technical requirements, security constraints, open items, recommendations, and deferred observations recorded in the approved contracts remain in effect and are not resolved by this roadmap amendment.

**Technical gates preserved (unchanged):**

- OI-1 quota remains open; quota-consuming upload commits remain blocked pending owner decision.
- Multipart parser approval remains outstanding.
- `file-type`, `yauzl`, and XML parser approvals remain outstanding; DOCX/ZIP/XML validation remains fail-closed pending explicit approval.
- Storage provider enablement remains gated by configuration inputs and conformance requirements (including the ST-17 platform gate).
- OI-2 `capacity()` remains excluded pending owner approval.
- OI-19 owner decisions D1–D6 (including D4 Option B) remain preserved.
- All other open items and deferred observations in the approved contracts remain preserved.

**Authorization boundary:**

- This amendment records roadmap allocation only. It does **not** authorize Stage 6D.4 or any other implementation stage. Each stage still requires its own exact implementation contract, explicit owner approval, independent audit, and formal owner acceptance, consistent with Decisions D160/D175/D176/D177 and the stage-boundary rules in §8.35.

---

### 8.37 Phase 6D Stages 6D.4–6D.8 — Implementation and Acceptance Record

**Status:** Implemented, independently audited and owner-accepted — consolidated record effective 1 January 2027.

**Scope completed under the §8.36 roadmap:**

- **6D.4 — Upload Pipeline:** multipart upload staging and persistence, quota enforcement, content-type/magic-byte/structural validation (`server/src/lib/validation/`), filename handling and attachment lifecycle records.
- **6D.5 — Malware Scanning:** scan worker (`server/src/workers/`), advisory-lock candidate claiming with leases and SC7 recovery, health monitor and degradation gating, scanner TLS client (`server/src/integrations/scanner/`).
- **6D.6 — Secure Downloads:** scan-gated download authorization (`download.service.ts` requires `CLEAN`/`CLEAN`; INFECTED/ERROR/DELETE_PENDING blocked), portal-safe attachment DTOs that structurally exclude internal-note attachments, download audit.
- **6D.7 — Frontend:** staff and customer attachment staging, upload progress, listing and download UI integrated into ticket conversations.
- **6D.8 — Final Verification:** attachment cleanup driver, expiry sweeper, storage conformance/listing tests and cross-stage verification.

**Contract artifacts on file (drafts preserved outside the repository):** Stage 6D.4 implementation contract draft v0.1; Stage 6D.5 drafts v0.1–v0.4; Stage 6D.6 drafts v0.1–v0.7; Stage 6D.8 drafts v0.1–v1.2 (v1.2 draft status remains an open observation, G-9). No separate Stage 6D.7 contract artifact was located in the preserved records.

**Record-keeping note (honest gap):** individual per-stage owner-approval instruments for 6D.4–6D.8 are not individually preserved in this repository's decision record. Each stage was implemented under owner-authorized work, independently audited, and the consolidated Phase 6 acceptance was issued by the project owner effective 1 January 2027 (§8.39). This entry records acceptance without inventing contract versions or approval texts that cannot be verified. The preserved technical gates from §8.36 (OI-1 quota, multipart parser approval, `file-type`/`yauzl`/XML parser approvals, storage provider enablement inputs and conformance, OI-2 `capacity()`, OI-19 D1–D6) remain unchanged unless explicitly resolved elsewhere.

---

### 8.38 Phase 6E — Public Customer Submission Frontend

**Status:** Implemented, independently audited (including re-audit of the idempotency-key fix) and owner-accepted — effective 1 January 2027.

**Scope:** replaced the public submission demo stub with a working customer-facing flow at `/support/:businessSlug/submit` integrated with `POST /api/v1/public/businesses/:businessSlug/tickets`. Includes client-side validation mirroring the backend schema (name ≤120, email ≤254, subject ≤200, description ≤10000, optional category GENERAL/TECHNICAL/BILLING/ACCOUNT/OTHER), loading and error states, per-payload idempotency-key caching (`Map<signature, key>`) preserving keys across identical retries and A→B→A reverts, one-time access-URL display with copy/open actions (transient UI state only — never persisted or logged), duplicate-200 handling without fabricating an access URL, and the secure `/support/access?token=…` exchange into ticket tracking. Explicit exclusions honored: no order/reference field, no initial-submission attachments, no reference-based lookup, no backend API expansion, no email/realtime features.

**Record-keeping note:** Phase 6E was executed under direct owner-authorized scope; no standalone Phase 6E contract artifact is preserved in the repository record. Acceptance is recorded here effective 1 January 2027 without inventing contract details.

**Retained observation:** O-2 — the idempotency key cache is in-memory (`useRef`) and resets on unmount/remount; retained as non-blocking (G-11).

---

### 8.39 Phase 6 — Consolidated Final Verification and Owner Acceptance

**Status:** Phase 6 formally complete — **PASS WITH NON-BLOCKING OBSERVATIONS** — owner-accepted effective 1 January 2027.

**Accepted scope:** 6A Secure Customer Access; 6B Public Submission and Portal Reads; 6C Customer Conversations; 6D.1–6D.8 Attachments, Storage, Scanning, Secure Downloads and Frontend Integration; 6E Public Customer Submission Frontend.

**Final verification evidence (executed 1 January 2027, read-only):**

- `npx prisma validate`: schema valid.
- Server `tsc --noEmit` and `tsc` build: clean.
- Server `vitest run`: **900 passed, 3 skipped** (54 files passed, 1 file skipped). The 3 skips are the environment-gated real ClamAV integration tests (`scanner-clamav.test.ts`, C-T27), not ordinary failures.
- Client `vitest run`: **282 passed** (28 files).
- Client `eslint .` and `tsc --noEmit && vite build`: clean.
- `npx playwright test` (full suite): **66/66 passed, zero retries**; global cleanup verified (0 remaining test users/businesses).

**Cross-stage journeys verified:** staff-created ticket → atomic access-link issuance → token exchange → portal conversation; public submission → customer match/create → atomic ticket/message/audit/token/idempotency → exchange → tracking; attachment upload → scan lifecycle → gated download with internal-note exclusion; cross-tenant and revoked/expired-token isolation.

**Outstanding observations and production gates G-1 through G-16** remain open and are preserved unchanged in `docs/Phases.md` (Phase 6 Outstanding Observations and Production Gates). Items G-1 (real ClamAV C-T27), G-3 (TLS), G-5 (production topology), G-6 (ST-17 storage-root platform behavior), G-7 (storage root/quota configuration) and G-8 (live worker/cleanup verification) are production-deployment gates; none is a Phase 6 implementation-completion blocker. **Implementation acceptance does not mean production readiness has been fully verified.**

**Deferred (unchanged):** email notifications, Socket.IO/realtime updates, CLOSED ticket status — later phases only.

### 8.40 Phase 7A S3 — Email Delivery System Contract and Owner Decisions

**Status:** Contract frozen and owner-accepted. Baseline commit `c6a063d`. S3a implementation requires separate explicit owner authorization; approval of this administrative checkpoint does not authorize implementation; push requires separate authorization.

**Authoritative contract:** `docs/phase-7a-s3-email-delivery-contract.md` contains the complete frozen technical contract (verified repository facts, bearer-token lifecycle, delivery-attempt protocol, lock graph, idempotency rules, privacy/retention matrix, stage plan, acceptance criteria). This section records the business decisions only.

**Frozen decisions preserved:** verification requirements per email kind; essential classification never bypasses ownership verification; `NON_ESSENTIAL` suppression scope; 90-day delivery/attempt/webhook-event retention; at-least-once delivery semantics; irreversible business deletion; deactivated-business suppression; fencing-token worker-ownership semantics; access-link essentiality (7A-08).

**Owner decisions approved for Phase 7A S3:**

1. **D-A1 — Attempt lifecycle:** `IN_FLIGHT` is added to `EmailAttemptOutcome` (schema migration approved). Every provider call must have a previously committed `IN_FLIGHT` attempt row; abandoned rows are indeterminate intent records, never rewritten.
2. **D-B1 — Null-email customers:** customers without an email address cannot exchange customer portal access tokens.
3. **D-B3 — Webhook retention and suppression:** `EmailWebhookEvent` rows are retained 90 days then purged; `EmailSuppression` rows are exempt from time-based purge and survive business deletion.
4. **D-B4 — Suppression hash strategy:** `EmailSuppression.emailHash` uses platform-wide keyed HMAC-SHA-256 over the normalized email, with versioned key management, restricted secure key storage, rotation with old-key retention, gapless migration, and cross-business and post-business-deletion matching (key management implemented at S3e).
5. **D-B5 — Contract checkpoint:** approved for the local administrative checkpoint commit (Option A — this document set). The checkpoint commit does not authorize implementation.
6. **D-C1 — Replacement-token source:** a dedicated `EMAIL_VERIFICATION_REPLACEMENT` value is added to `CustomerAccessSource` (schema enum migration approved).
7. **D-C2 — Public submission response:** the response keeps an `access` object with `url: null`, `expiresAt`, and `delivery: "email"` when the credential is delivered by email only; no usable bearer credential is ever returned. Duplicate replay returns exactly `{ "duplicate": true, "message": "This submission has already been processed." }` with no ticket or access object. The public submission frontend must handle `url: null`.
8. **D-E1 — Replacement eligibility:** verification-time replacement credentials are created for tickets that have at least one historical `CustomerAccessToken` row — exactly one replacement per eligible ticket per verification generation, regardless of prior token status.

**Core security rule:** public ticket submission must never disclose a usable bearer credential, regardless of whether the matched customer is new, existing-unverified, or existing-verified. Raw access credentials are delivered only through the verified mailbox (or the authenticated staff channel after verification). Verification atomically revokes pre-verification credentials and issues replacement credentials per eligible ticket.

---

### 8.41 Phase 7A S3d — Remaining Email Delivery Wiring Decisions

**Status:** Owner-approved 2027-01-02. Implements contract Rev 2.7 §14. S3a/S3b/S3c remain accepted; no prior decisions reopened.

1. **D1 — Activity delivery architecture:** activity `EmailDelivery` records are created inside `processOutboxClaimTx` alongside notification fan-out, reusing existing recipient resolution and `EmailDelivery.notificationId`; no request-handler email sends; no duplicated recipient resolution.
2. **D2 — Staff recipient verification:** genuine verification required. Staff emails are marked verified only on proven mailbox possession (successful invitation acceptance). Registration alone never verifies; no bare-`recipientEmail` bypass except the TEAM_INVITATION exception; staff-activity and `PASSWORD_RESET` deliveries remain subject to the `recipientVerified` gate.
3. **D3 — Staff reply event:** `STAFF_MESSAGE_CREATED` added to `OutboxEventType` via additive migration; staff replies emit it atomically; it drives `CUSTOMER_STAFF_REPLY` only (no staff notifications).
4. **D4 — Staff verification flow deferred:** `STAFF_EMAIL_VERIFICATION` producer/flow deferred; production template registered only; no deliveries of that kind until a genuine mechanism exists.
5. **D5 — Templates:** one versioned production template per remaining `EmailKind`; S3c templates unchanged; allowlisted minimal `templateData`.
6. **D6 — Staff activity recipients:** reuse notification recipient resolution exactly — ACTIVE OWNERs + current assignee, actor excluded.
7. **TEAM_INVITATION-only bootstrap exception:** `TEAM_INVITATION` may be sent to the supplied invitation address with `recipientUserId = null` when no `User` exists (user id when one does). Raw token only via `EmailDeliverySecret`; rotation-safe idempotency keys; acceptance proves mailbox possession. No other kind is excepted.

**Frozen contract reference:** `docs/phase-7a-s3-email-delivery-contract.md` Rev 2.7 §14.

---

### 8.42 Phase 7A S3e — Webhooks & Suppression Decisions

**Status:** Owner-approved 2027-01-02. Implements contract Rev 3.1 §15 (Rev 3.0 Option-B + Rev 2.9/2.8 clarifications + Rev 3.1 audit F-1/F-2 clarifications same date; clarifications, not new decisions). S3a–S3d remain accepted; no prior decisions reopened. S3f owns execution of the 90-day `EmailWebhookEvent` purge; S3e persists events only.

1. **D1 — Processing architecture:** `POST /api/v1/webhooks/resend` verifies the signature on the raw body, persists one `EmailWebhookEvent` (`providerEventId` = `svix-id`, `ON CONFLICT` dedup), and returns 2xx without performing suppression writes. A dedicated claimed worker (claim/fencing/lease/retry mirroring the S3b protocols already provisioned on `EmailWebhookEvent`) performs suppression processing asynchronously; exhausted events end `FAILED` visibly.
2. **D2 — Webhook authentication:** Resend/Svix verification is mandatory before trusting payload fields — `svix-id`/`svix-timestamp`/`svix-signature` headers, signed content `${id}.${timestamp}.${rawBody}`, HMAC-SHA256 with the base64-decoded `whsec_` secret, any-`v1` signature match, bounded timestamp tolerance, constant-time compare. Raw body via `express.raw` ahead of `express.json`; `RESEND_WEBHOOK_SECRET` unset ⇒ 503 fail-closed; no per-IP rate limiter (signature is the abuse boundary); identical auth-failure responses (no oracle).
3. **D3 — Event policy:** `email.bounced` is evaluated by bounce classification — **Permanent** ⇒ `BOUNCE` suppression; **Transient** and **Undetermined** (incl. absent/unrecognized classification, fail-safe) ⇒ no permanent suppression; `email.complained` ⇒ `COMPLAINT` suppression; `delivered`/`sent`/`delivery_delayed`/`opened`/`clicked`/`failed`/`received` and unknown types ⇒ recorded, no suppression. `SuppressionReason` remains `BOUNCE`/`COMPLAINT` only; unsubscribes are out of scope. **Rev 3.1 (audit F-1):** the bounce-classification field is read from the authenticated payload **at ingestion** (the only point it exists — payload persistence and new columns are prohibited); the decision persists via initial status (`RECEIVED`=qualifying, `IGNORED`=non-qualifying) and the worker maps stored `eventType`→reason. All Rev 3.0 classification outcomes unchanged.
4. **D4 — No delivery-status reconciliation:** webhooks never mutate `EmailDelivery.status`/attempts/claim fields; suppression-only enforcement for future sends.
5. **D5 — Suppression write lifecycle:** hash via `currentSuppressionHash` (current key version), `INSERT ... ON CONFLICT ("emailHash") DO NOTHING`; active conflict = no-op (first-writer-wins); lifted conflict = reactivate (clear `liftedAt`, new `reason`/`sourceEventId`/`createdAt`); `scope=NON_ESSENTIAL`; `sourceEventId` links the webhook event; missing/malformed hash keyring ⇒ fail closed (`FAILED`), never plaintext or unverifiable hashes. **Rev 3.1 (audit F-2):** delivery-linked writes always use the current key version at processing time; delivery-unlinked events may use the internally-computed ingest hash — permitted only because it was generated after successful webhook authentication; sender-supplied hashes are never trusted; historical versions must remain available; all-version lookups mandatory; missing historical keys fail closed. Narrow D5/D7 clarification, not a suppression-policy change.
6. **D6 — Authorized manual lifting:** lifting is a manual operational DB action — **no public/staff endpoint** in S3e. Because `emailHash @unique` is per hash *value*, the lift MUST cover every retained key version: normalize the email, compute `suppressionLookupHashes` across all `EMAIL_HASH_KEYS` versions, and `UPDATE` all matching `liftedAt IS NULL` rows in one transaction (partial lifts prohibited). A subsequently processed independent qualifying event may reactivate per D5; replayed/duplicate webhook events can never reactivate (providerEventId dedup + terminal event status + atomic finalize, §15.5 step 6). Platform-wide by design. **Rev 3.0 (Option B, owner-approved):** a genuinely new qualifying event committing concurrently with or after the lift may create/reactivate suppression — intentional conservative behavior, not a partial lift; no advisory lock required; operator may re-lift after the concurrent event completes.
7. **D7 — Hash key rotation:** write path uses `EMAIL_HASH_KEY_CURRENT` only; read path (`suppressionLookupHashes`) evaluates every configured `EMAIL_HASH_KEYS` version; old versions retained (append-only keyring); hashes under removed versions become unmatchable — documented operational invariant; platform-wide keyring survives business deletion (D-B4).
8. **D8 — All-version lookup & concurrency:** every suppression check must evaluate all configured key versions; concurrent duplicate webhooks collapse via `providerEventId @unique`; concurrent suppression writes yield exactly one row via `emailHash @unique` + `ON CONFLICT`; claim fencing prevents double-processing; suppression committed after a delivery's Op2 prepare cannot stop that in-flight send (accepted §5 race); webhook processing locks are disjoint from the frozen §8 lock graph.

**Schema/migration:** no new tables/columns; one additive `CREATE INDEX` on `EmailDelivery."providerMessageId"` permitted for webhook→delivery resolution.

**Frozen contract reference:** `docs/phase-7a-s3-email-delivery-contract.md` Rev 3.1 §15.

---

### 8.43 Phase 7A S3f — Retention, Anonymization & Hardening Decisions

**Status:** Owner-approved 2027-01-02. Implements contract Rev 3.2 §16. S3a–S3e (incl. Rev 3.1 F-1/F-2 clarifications and Rev 3.0 Option-B) remain accepted and frozen; no prior decisions reopened. **This approval freezes decisions only — S3f implementation is NOT authorized.**

1. **D-S3f-1 — Anonymization trigger:** anonymization is exposed only as an operator-invoked internal function — no public endpoint, no tenant-facing UI, no automatic customer/user deletion integration. The field-level anonymization runs as one atomic transaction per §7, is safely repeatable, and records an operational audit event without retaining erased personal information. Future erasure workflows may invoke it.
2. **D-S3f-2 — Purge eligibility:** `EmailDelivery` purges only terminal deliveries (`SENT`/`FAILED_PERMANENT`/`SUPPRESSED`) strictly older than 90 days, excluding `legalHold=true` and live-claimed rows — abandoned non-terminal rows are never purged for age. `EmailWebhookEvent` purges all persisted statuses strictly older than 90 days (`receivedAt` cutoff), excluding live-leased events; the boundary is unconditional for eligible events.
3. **D-S3f-3 — Attempt retention:** attempts older than 90 days (`createdAt` cutoff) purge independently when the parent delivery is absent or not under legal hold; `legalHold=true` deliveries retain their attempts; delivery deletion still cascades attempts.
4. **D-S3f-4 — Redaction format:** `recipientEmail`→`anonymized:<deliveryId>` — deterministic non-email sentinel; never a hash of the original; never produces an `EmailSuppression` entry.
5. **D-S3f-5 — Hardening scope (exact):** (1) `anonymizedAt` protection in webhook suppression resolution — never hash a redacted `recipientEmail`, fall back to authenticated ingestion `emailHash` (Rev 3.1 F-2 trust boundary preserved), unresolvable ⇒ `IGNORED` without suppression; (2) structured retention/anonymization operational logging; (3) safe bounded batch processing and recovery; (4) regression/concurrency tests. Excluded: monitoring infrastructure, dashboards, alerting, unrelated refactoring.
6. **D-S3f-6 — Sweeper placement/config:** email retention sweeper runs in the API process per the S2d precedent; dedicated transaction-scoped advisory lock **`6_421_008`** (notification key `6_421_007` not reused); batch 500, max 20 batches/cycle, default interval 300s via `EMAIL_RETENTION_SWEEP_INTERVAL_MS`.

**Cross-cutting (frozen, unchanged):** strictly-older-than-90-days via UTC wall-digit comparison; cutoffs `createdAt`/`receivedAt`/`createdAt`; `EmailSuppression` never time-purged; `legalHold` covers purge and attempt retention; business-deletion cascade, webhook-event SetNull links, and `sourceEventId` SetNull preserved; suppression survives event purge and business deletion; all-version lookup, historical key retention, and Option-B lift semantics preserved; no weakening of fencing/retries/idempotency/auth.

**Frozen contract reference:** `docs/phase-7a-s3-email-delivery-contract.md` Rev 3.2 §16.

---

## 9. Implementation Priorities

The following priorities reflect the project owner's approved direction:

1. Security and data protection.
2. Strict multi-tenant workspace isolation.
3. Reliable authentication and session management.
4. Maintainable and modular architecture.
5. Practical user experience.
6. Automated testing and quality assurance.
7. Avoiding unnecessary infrastructure and complexity.

---

## 10. Collaboration Guidelines

Anyone contributing to ResolveX should follow these principles:

- Read the approved project documentation before implementing features.
- Respect the decisions recorded in this document.
- Do not independently change approved architectural or business decisions.
- Discuss proposed changes with the project owner before implementation.
- Avoid introducing dependencies without approval.
- Maintain existing product scope and design consistency.
- Do not perform unauthorized database, Git or deployment operations.
- Ensure new functionality follows the project's security and testing requirements.

---

## 11. Decision Change Management

These decisions represent the approved direction of ResolveX as of the date recorded above.

They are not permanent technical limitations. They may evolve when genuine business or technical requirements justify a change.

However, any proposed change must:

1. Explain the reason for the change.
2. Identify its impact on existing functionality and architecture.
3. Explain any migration or compatibility requirements.
4. Receive explicit approval from the project owner.
5. Be reflected in the relevant project documentation.

---

## 12. Final Statement

ResolveX is being developed as a practical, secure and maintainable customer support platform for small and medium-sized businesses.

The decisions documented here represent the project owner's direction for building the product with a strong balance of usability, security, maintainability and realistic development scope.

**Product decisions should guide implementation, not the other way around.**

---

**Document maintained by:** ResolveX Project Owner  
**Document status:** Approved