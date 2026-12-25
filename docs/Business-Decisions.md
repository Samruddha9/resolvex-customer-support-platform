# ResolveX — Business Decisions

**Document Type:** Business & Product Decision Record  
**Project:** ResolveX — Customer Support & Issue Resolution Platform  
**Status:** Approved Decisions  
**Decision Owner:** Project Owner  
**Last Updated:** 25 December 2026

---

## 1. Purpose

This document records the important business, product, design and architectural direction decisions made by the project owner during ResolveX development, organized chronologically by development phase.

Its purpose is to give developers, collaborators, contributors and future maintainers a clear understanding of the decisions that guide the project.

These decisions are intentional and should not be changed, replaced or interpreted differently without the project owner's approval.

This document complements the Product Requirements Document (PRD.md), Architecture.md, Rules.md, Phases.md and Design.md.

---

## 2. Phase 1 — Project Foundation Decisions

The following technology and infrastructure decisions were approved during Phase 1 (Project Foundation):

### Decision 01 — Architecture: Modular Monolith

**Status:** Approved

ResolveX will be built as a **modular monolith** — a single deployable backend composed of well-separated domain modules.

### Decision 02 — Frontend: React 19 + TypeScript

**Status:** Approved

The customer-facing and internal applications use **React 19 with TypeScript**.

### Decision 03 — Backend: Node.js + Express + TypeScript

**Status:** Approved

The backend uses **Node.js with Express and TypeScript**.

### Decision 04 — Database: PostgreSQL

**Status:** Approved

ResolveX uses **PostgreSQL** as its relational database.

### Decision 05 — ORM: Prisma ORM 6.19.3

**Status:** Approved

Database access is handled through **Prisma ORM, pinned at version 6.19.3**.

### Decision 06 — Styling: Tailwind CSS 4

**Status:** Approved

The frontend is styled with **Tailwind CSS 4**.

### Decision 07 — API Prefix: `/api/v1`

**Status:** Approved

All backend API endpoints are served under the **`/api/v1`** prefix.

### Decision 08 — Local Development Database

**Status:** Approved

Local development uses a **local PostgreSQL** instance.

### Decision 09 — Prisma 7 Upgrade Deferred

**Status:** Approved

An audit of upgrading from Prisma 6.19.3 to Prisma 7.10.1 concluded the upgrade should be **deferred**. ResolveX continues on **Prisma 6.19.3** and the decision will be reassessed before production deployment.

**Reasoning:**

- The identified npm audit findings are devDependency-only and not reachable from runtime code.
- Prisma 7.10.1 did not resolve the flagged `effect` advisory and introduced an additional `mysql2` finding.
- The migration cost (ESM conversion, driver adapters, generator changes) was not justified at that stage.

### Decision 10 — Git Operations Require Authorization

**Status:** Approved

**Git operations require explicit authorization.** Local commits, branches and remote pushes each require separate approval from the project owner.

---

## 3. Phase 2 — Product Design & Frontend Decisions

The following product design and frontend decisions were approved during Phase 2 (Design Integration & Frontend Foundation):

### Decision 01 — Stitch Designs Are the Source of Truth

**Status:** Approved

The **Google Stitch exports are the source of the original designs for all 18 ResolveX screens**. Implementation must preserve the approved visual designs.

### Decision 02 — Visual Direction: Modern Professional

**Status:** Approved

The approved visual direction is **Modern Professional**.

### Decision 03 — Default Theme: Light

**Status:** Approved

The default theme is **Light**.

### Decision 04 — Primary Design Colors

**Status:** Approved

| Token | Color |
|---|---|
| Deep navy | `#10243A` |
| Primary blue | `#2563EB` |
| Soft blue | `#60A5FA` |
| Pale blue | `#DBEAFE` |

### Decision 05 — Typography: Inter

**Status:** Approved

The approved typeface is **Inter**, loaded locally via `@fontsource/inter`.

### Decision 06 — Icons: Lucide

**Status:** Approved

Icons use **Lucide**, implemented through the `lucide-react` package.

### Decision 07 — Accessibility Target: WCAG 2.2 AA

**Status:** Approved

The frontend targets **WCAG 2.2 AA** accessibility.

### Decision 08 — Component-Based UI Architecture

**Status:** Approved

The UI is built with a **reusable component-based architecture** — shared layouts, UI primitives and feature screens rather than duplicated markup.

### Decision 09 — Custom History API Navigation

**Status:** Approved

Navigation uses a **custom browser History API router**. **React Router must not be introduced.**

### Decision 10 — Real Charts with Recharts

**Status:** Approved

Data visualizations use **real Recharts components** (not static images), initially powered by clearly separated sample data.

### Decision 11 — One Connected React Application

**Status:** Approved

**All 18 screens belong to one connected React application** — not 18 separate applications.

### Decision 12 — Stitch-to-React Conversion

**Status:** Approved

Stitch HTML/CSS designs are **converted into reusable React/TypeScript components while preserving the approved visual designs**.

### Decision 13 — Simulated Behavior Separation

**Status:** Approved

**Frontend-only simulated behavior must be clearly separated from future backend integration**, so screens can be connected to real APIs without redesign.

---

## 4. Phase 3 — Authentication & Workspace Decisions

The following authentication, session and workspace decisions were approved for Phase 3 (Authentication & Workspace Management):

### Decision 01 — Database-Backed Session Management

**Status:** Approved

**Decision:**

ResolveX will use database-backed session management through a dedicated PostgreSQL `Session` model.

**Reasoning:**

- Sessions can be revoked immediately.
- Sessions survive application restarts.
- The approach supports multiple backend instances.
- It avoids introducing Redis infrastructure.
- It provides straightforward integration with Prisma.

**Implementation direction:**

- Generate cryptographically secure random session tokens.
- Store only SHA-256 token hashes in the database.
- Send the original token through an HTTP-only cookie.
- Revoke the session during logout.

### Decision 02 — Development-Only Password Reset Delivery

**Status:** Approved

**Decision:**

The complete forgot-password and password-reset functionality will be implemented during Phase 3, but real email delivery will be deferred to a later phase.

**Reasoning:**

This allows password-reset functionality to be developed and tested without introducing an email service prematurely.

**Implementation direction:**

- Generate secure, random, time-limited reset tokens.
- Store only token hashes in PostgreSQL.
- Make reset links available through a development-only mechanism.
- Never expose reset tokens through production API responses or application logs.
- Introduce actual email delivery in a later phase.

### Decision 03 — Fixed Seven-Day Session Expiry

**Status:** Approved

**Decision:**

Every authentication session will have a fixed expiry of seven days.

**Reasoning:**

- Predictable session lifecycle.
- Simpler implementation and testing.
- Reduced complexity compared with sliding session expiry.

Users must authenticate again after their session expires.

### Decision 04 — Environment-Based Secure Cookie Configuration

**Status:** Approved

**Decision:**

The session cookie's `Secure` attribute will depend on the application environment.

| Environment | Secure attribute |
|---|---|
| Local development over HTTP | Disabled |
| Production over HTTPS | Enabled |

**Additional security requirements:**

- HTTP-only cookies.
- SameSite=Lax.
- Appropriate cookie path and expiry.
- Server-side session validation and revocation.

### Decision 05 — Approved Technology Dependencies

**Status:** Approved

The following packages are approved for their respective responsibilities:

| Dependency | Purpose |
|---|---|
| argon2 | Password hashing |
| cookie-parser | Cookie parsing |
| cors | Cross-origin request handling |
| express-rate-limit | API rate limiting |
| zod | Input validation |
| vitest | Automated testing |
| supertest | Backend API testing |
| @playwright/test | Browser-based end-to-end testing |

**Decision principle:**

Dependencies should serve a clear technical purpose. Unnecessary packages and unrelated dependency upgrades should be avoided.

### Decision 06 — Automatic Workspace Slug Generation

**Status:** Approved

**Decision:**

ResolveX will automatically generate a unique workspace slug from the registered business name.

**Example:**

Business name: `Northstar Electronics`

Generated slug: `northstar-electronics`

If the slug already exists, the system will generate a unique alternative, such as:

- northstar-electronics
- northstar-electronics-2
- northstar-electronics-3

**Reasoning:**

Business owners should not need to understand URL formatting or manually configure their workspace URL during registration.

Slug uniqueness must be enforced by the database and handled safely during concurrent registrations.

### Decision 07 — Team Invitations Deferred to Phase 4

**Status:** Approved

**Decision:**

The complete team invitation feature will not be implemented during Phase 3.

It will be introduced in Phase 4, according to the approved development roadmap.

**Reasoning:**

Phase 3 should concentrate on authentication, initial workspace creation and authorization foundations.

Team invitations require additional functionality, including invitation generation, secure tokens, expiry, acceptance, revocation and delivery.

Deferring this feature keeps Phase 3 focused.

### Decision 08 — Multiple Workspace Membership Support

**Status:** Approved

**Decision:**

A single ResolveX user account may belong to multiple business workspaces through the Membership relationship.

**Implementation direction:**

- One User can have multiple Membership records.
- Each Membership belongs to one Business.
- A user's role is associated with their membership in a particular workspace.
- Users may have different roles in different workspaces.
- Only active memberships grant workspace access.
- Backend authorization must verify membership for every workspace-specific operation.

**Phase 3 behaviour:**

The application will initially select the first active workspace membership after authentication.

A dedicated workspace switcher may be introduced in a later phase.

### Decision 09 — Password Policy

**Status:** Approved

**Decision:**

ResolveX will use a straightforward password policy without unnecessarily complicated character-combination requirements.

| Requirement | Approved rule |
|---|---|
| Minimum length | 8 characters |
| Maximum length | 128 characters |
| Mandatory uppercase | No |
| Mandatory lowercase | No |
| Mandatory number | No |
| Mandatory special character | No |

**Additional requirements:**

- Reject empty or whitespace-only passwords.
- Use Argon2id for password hashing.
- Never store plain-text passwords.
- Never expose password hashes through API responses.

**Reasoning:**

The objective is to maintain practical password usability while applying strong password-storage and authentication security.

### Decision 10 — Password Reset Delivery

**Status:** Approved

**Decision:**

The password-reset URL will be returned through the API response only in development and test environments.

- Reset tokens and reset URLs must never be exposed in production responses.
- Raw reset tokens must never be written to application logs.

**Reasoning:**

This preserves the development-only reset delivery direction (Decision 02) while defining the exact environment boundary for exposing reset information.

### Decision 11 — Password Reset Expiry

**Status:** Approved

**Decision:**

Password reset tokens expire after **30 minutes**.

- Tokens are single-use.
- Issuing a new reset token invalidates all previous unused tokens for that user.

### Decision 12 — Reset Password Interface

**Status:** Approved

**Decision:**

A `/reset-password` route will be added to the frontend.

- The route reuses the existing authentication layout and approved design system.
- No additional Google Stitch design will be created.
- The original 18-screen design scope will not be expanded.

### Decision 13 — Automatic Login After Registration

**Status:** Approved

**Decision:**

Successful registration automatically authenticates the newly created owner.

- The backend creates the session and sets the session cookie during registration.
- The user does not need to log in separately after registering.

### Decision 14 — Keep Me Signed In

**Status:** Approved

**Decision:**

The **Keep me signed in** checkbox is removed from the login screen.

- Session duration remains fixed at seven days.
- Sliding session expiry is not introduced.

### Decision 15 — Separate Testing Database

**Status:** Approved

**Decision:**

A dedicated PostgreSQL database named `resolvex_test` will be created and used for automated testing.

- Integration tests must never run against the development database.
- Test database configuration must be explicitly separated from development configuration.

### Decision 16 — Argon2 Dependency

**Status:** Approved

**Decision:**

The already approved `argon2` package is used for Argon2id password hashing.

- `@node-rs/argon2` or another fallback package must not be introduced without separate approval.
- The approved package must be verified to install and work in the Windows development environment.

### Decision 17 — Deterministic Workspace Selection

**Status:** Approved

**Decision:**

The application initially selects the **oldest active membership** for an authenticated user, using **membership ID as a tie-breaker**.

- Workspace switching UI remains deferred to a later phase.
- This refines the "first active membership" behaviour in Decision 08.

### Decision 18 — Session Relationship

**Status:** Approved

**Decision:**

Sessions are **user-scoped, not business-scoped**.

- No Business-to-Session Prisma relation will be created.
- A user's active membership determines the initial workspace context.

### Decision 19 — Prisma Relationship Correctness

**Status:** Approved

**Decision:**

Prisma list relations must not be optional, and all Prisma relationship definitions must remain valid.

- No unnecessary relationships or models will be introduced.
- The Prisma schema stays on version 6.19.3 (see Phase 1, Decision 09).

### Decision 20 — Password Reset Atomicity

**Status:** Approved

**Decision:**

Password update, reset-token consumption and session revocation must be performed safely within a database transaction.

- Existing user sessions must be revoked after a successful password reset.

---

## 5. Phase 4 — Team Management Decisions

The following decisions govern Phase 4 Team Management, including Phase 4A (backend implementation) and Phase 4B (frontend integration), under the approved ResolveX Phase 4 Team Management Contract v1.0.

### Decision 01 — Team Management Scope

**Status:** Approved

**Decision:**

Phase 4 implements persistent, tenant-isolated team management through two coordinated stages:

- **Phase 4A — Backend:** Implements the team management API, business rules, authorization, invitation lifecycle, membership lifecycle and audit logging.
- **Phase 4B — Frontend:** Integrates the approved team management workflows with the backend APIs, including the team overview, invitation acceptance and owner-only team management actions.

**Included:**

- Owner-only workspace team overview.
- AGENT invitation creation, resend, and revocation.
- Public invitation acceptance for new signup and existing accounts.
- Agent membership activation and deactivation.
- Frontend integration of the approved team management workflows.
- Minimal audit logging for sensitive team operations.

**Excluded:**

- Production invitation email delivery (development/test invitation URLs only).
- Owner invitations and ownership transfer.
- Workspace switching.
- Account email changes.
- Permanent member deletion.
- Agent access to the team directory.
- Role-change endpoints (no permitted role transition exists while owners are immutable and invitations are AGENT-only).
- Customer management, ticket management, and workload metrics.
- Unrelated dashboard, sidebar, navigation, or application redesign.

### Decision 02 — Invitation Lifecycle

**Status:** Approved

**Decision:**

Team invitations are AGENT-only, expire after seven days, and are single-use.

- Cryptographically secure random tokens; only SHA-256 hashes are stored.
- Resending an invitation generates a new token and invalidates the previous one.
- Only pending, unexpired invitations can be resent or revoked.
- Duplicate active pending invitations for the same workspace and email are rejected deterministically (`409`).
- Expired, revoked, consumed, or invalid tokens are rejected on acceptance.
- Acceptance is atomic and protected against concurrent replay.

### Decision 03 — Invitation Acceptance

**Status:** Approved

**Decision:**

Invitation acceptance is a public, rate-limited token route that supports two modes:

- **Existing account:** the invited email must already have an account and the correct password must be supplied.
- **Signup:** a new account is created with the invited email.

Successful acceptance creates the workspace membership, consumes the invitation, writes an audit record, creates a session, sets the session cookie, and returns the standard auth payload — all within one transaction.

The authenticated session continues to use the oldest-active-membership rule (Phase 3, Decision 17). A user accepting an invitation into an additional workspace keeps their existing workspace as the initial session context until workspace switching is implemented.

### Decision 04 — Membership Lifecycle

**Status:** Approved

**Decision:**

Membership status is managed per workspace and independently of global user account status.

- Owners can activate and deactivate AGENT memberships.
- Owner memberships are immutable through team management, which structurally preserves the last-active-owner invariant.
- Deactivated memberships lose workspace access on the next authenticated request; global sessions remain valid.
- Membership changes in one business do not affect memberships in other businesses.
- Permanent member deletion is excluded.

### Decision 05 — Tenant Isolation

**Status:** Approved

**Decision:**

The server derives workspace context exclusively from the authenticated membership (`req.membership.businessId`). Client-supplied business identifiers are never accepted as authorization context.

Every team operation verifies that the target membership or invitation belongs to the authenticated workspace. Cross-tenant targets return `404` rather than exposing existence.

### Decision 06 — Audit Logging

**Status:** Approved

**Decision:**

A minimal `AuditLog` model is introduced now, scoped to sensitive team operations: invitation creation, resend, revocation, and acceptance, plus member activation and deactivation.

Audit records are written inside the same transaction as the mutation they describe. Metadata contains only safe operational fields — never tokens, token hashes, passwords, or session secrets.

### Decision 07 — Safe Response DTOs

**Status:** Approved

**Decision:**

Team endpoints return explicit DTOs containing only safe fields (membership/invitation IDs, names, emails, roles, statuses, timestamps). Password hashes, session tokens, token hashes, and pending keys are never exposed. Agent access to the team directory is denied.

### Decision 08 — Invitation Creation and Role Restrictions

**Status:** Approved

**Decision:**

Only workspace Owners can create team invitations.

- Invitations can only be created with the **AGENT** role.
- The Owner supplies the invitee's email address.
- The backend determines the invitation role; the frontend must not allow the Owner to select another role.
- The frontend identifies the role as **Support Agent**.
- The invitee's email must be valid and contain no more than 254 characters.
- Duplicate pending invitations and invitations for users who already have a membership are rejected according to the backend business rules.
- Owners can resend or revoke eligible pending invitations.

### Decision 09 — Invitation URL Availability and Handling

**Status:** Approved

**Decision:**

The frontend displays and provides a copy action for an invitation URL only when the backend includes `invitationUrl` in its response.

- The invitation URL may be available in development and test environments.
- The backend may omit the invitation URL in production.
- When the URL is omitted, the frontend displays a generic invitation success message without promising that an email has been delivered.
- Successful copying must provide visible inline feedback.
- Raw invitation tokens must never be logged or persisted in frontend application storage.

### Decision 10 — Invitation Resend and Revocation UX

**Status:** Approved

**Decision:**

Invitation resend and revocation use different confirmation behaviour.

- **Resend:** No confirmation modal is required. The Owner can resend a pending invitation directly.
- Resending generates a new token, invalidates the previous token and extends the invitation expiry by seven days.
- **Revoke:** A confirmation modal is required before revoking a pending invitation.
- Successfully revoked invitations disappear from the pending invitations list after the team overview is refreshed.

Only eligible pending invitations expose resend and revoke actions.

### Decision 11 — Membership Action Restrictions

**Status:** Approved

**Decision:**

Membership actions are restricted to AGENT memberships.

- **Activate:** Owners can activate deactivated AGENT memberships directly, without a confirmation modal.
- **Deactivate:** Owners must confirm the action before deactivating an active AGENT membership.
- The deactivation confirmation must explain that the agent will lose access to the current workspace.
- Owner memberships must never expose activate or deactivate actions.
- Activation and deactivation affect only the membership in the current workspace, not the user's global account or memberships in other workspaces.

### Decision 12 — Mutation Feedback and State Consistency

**Status:** Approved

**Decision:**

All team management mutations must provide clear feedback and keep the displayed team data consistent with the backend.

- Display success and error feedback inline within the team management interface.
- Disable the relevant action or submission control while its operation is in progress.
- Prevent duplicate submissions while a mutation is processing.
- Refresh the team overview after a successful mutation.
- When a state-conflict response occurs, refresh the team overview and display an appropriate explanatory message.
- Handle validation, authorization, not-found, conflict, rate-limit, network and server errors appropriately.
- Do not introduce a separate toast notification dependency for these workflows.

### Decision 13 — Team Management Design Consistency

**Status:** Approved

**Decision:**

The Stage 4B team management interface must follow the previously approved ResolveX design direction.

- Preserve the approved Modern Professional visual direction and Light default theme.
- Use the existing design system, layouts and reusable UI components wherever appropriate.
- Maintain consistency with the approved typography, colors, spacing, icons and accessibility target.
- Use inline feedback rather than introducing a new toast notification system.
- Avoid unnecessary redesign or new dependencies.
- Unrelated dashboard, sidebar, navigation and application-wide redesigns are outside the Stage 4B scope.

---

## 6. Phase 4 — Customer Management Decisions

The following decisions govern Phase 4 Customer Management (backend and frontend), under the approved ResolveX Customer Management contract. These decisions were approved by the project owner and are fixed.

### Decision 01 — Customer Record Fields

**Status:** Approved

**Decision:**

A customer is a business contact record, separate from an application User account.

Each customer record contains:

- `name` — required.
- `email` — optional.
- `phone` — optional.
- `company` — optional.
- `notes` — optional, internal-only.

### Decision 02 — Required and Optional Fields

**Status:** Approved

**Decision:**

Only the customer name is mandatory. Email and phone are optional. Name-only customer creation must be supported.

### Decision 03 — Email Uniqueness

**Status:** Approved

**Decision:**

Email addresses must be unique within a business workspace when provided.

- Normalize email addresses by trimming whitespace and converting them to lowercase before comparison and persistence.
- Duplicate emails must return a clear conflict response (`409 CUSTOMER_EMAIL_EXISTS`).
- Different workspaces may have customers with the same email.
- The database must enforce uniqueness to protect against concurrent duplicate creation.

### Decision 04 — Customer Search

**Status:** Approved

**Decision:**

Support server-side search by customer name and email using case-insensitive partial matching.

- The initial search scope must not include phone, company, or notes.
- Preserve the approved Screen 12 search placeholder: `Search customers by name or email...`

### Decision 05 — Pagination

**Status:** Approved

**Decision:**

Implement server-side pagination:

- Default page: 1.
- Default page size: 20.
- Maximum page size: 100.
- Return customers and pagination metadata.
- Show pagination controls in the frontend only when necessary.

### Decision 06 — Default Sorting

**Status:** Approved

**Decision:**

Display the newest customers first using `createdAt DESC`, with a stable ID tiebreaker.

Do not introduce user-selectable sorting in the initial release.

### Decision 07 — Archive and Restore

**Status:** Approved

**Decision:**

Do not permanently delete customers.

Support:

- Active customers.
- Archived customers.
- Owner-only archive.
- Owner-only restore.
- Archived customers excluded from the default directory.
- Owner-only access to archived records through an explicit archived-record filter.
- Archived records remain read-only until restored.

### Decision 08 — OWNER and AGENT Permissions

**Status:** Approved

**Decision:**

**OWNER:**

- View customers.
- Search customers.
- Create customers.
- Edit customers.
- Archive customers.
- Restore customers.
- View internal notes.

**AGENT:**

- View customers.
- Search customers.
- View customer profiles.
- Cannot create, edit, archive, or restore customers.
- Cannot view internal notes.

Enforce permissions in the backend, not merely through frontend visibility.

### Decision 09 — Preserve Approved Screen 12 Design

**Status:** Approved

**Decision:**

Preserve the existing Stitch Screen 12 layout and visual foundation.

Add the necessary OWNER-only management interactions without redesigning the screen.

Keep the customer directory and right-side customer detail panel.

### Decision 10 — Ticket History and Statistics

**Status:** Approved

**Decision:**

Ticket history, real ticket counts, and ticket statistics are deferred to Phase 5.

Until real ticket functionality exists, display an honest empty state. Do not show fabricated ticket history or misleading statistics.

### Decision 11 — Last Interaction Column

**Status:** Approved

**Decision:**

Preserve the existing `Last interaction` column.

Display `—` until Phase 5 introduces genuine customer interaction data.

Do not substitute `updatedAt` for last interaction because editing customer information does not necessarily represent customer interaction.

### Decision 12 — Workspace Isolation and Audit Logging

**Status:** Approved

**Decision:**

All customer operations must be scoped to the authenticated membership's `businessId`.

Cross-workspace customer access must return 404.

Record these audit events:

- `CUSTOMER_CREATED`
- `CUSTOMER_UPDATED`
- `CUSTOMER_ARCHIVED`
- `CUSTOMER_RESTORED`

Audit metadata must avoid customer PII and sensitive notes.

### Decision 13 — Internal Notes and Data Exposure

**Status:** Approved

**Decision:**

Customer notes are internal business information.

Only OWNER may receive notes in customer API responses.

AGENT responses must omit notes entirely.

Do not expose notes through logs, error messages, or audit metadata.

### Decision 14 — Explicit Phase Boundaries

**Status:** Approved

**Decision:**

Phase 4 Customer Management must remain independent of ticket and portal functionality.

- Phase 4: Customer CRUD, search, archive, restore, permissions, and workspace isolation.
- Phase 5: Ticket model, customer-ticket relationships, ticket history, and real customer interaction statistics.
- Phase 6: Customer portal authentication, access tokens, and portal-to-customer identity mapping.

Do not implement Phase 5 or Phase 6 functionality during Phase 4.

### Decision 15 — Archived-Record Filter Authorization

**Status:** Approved

**Decision:**

The `archived=true` query filter is OWNER-only. AGENT requests that explicitly ask for archived records receive `403 FORBIDDEN`.

- AGENT must not access archived customer detail records through the individual customer-detail endpoint (`GET /customers/:customerId` on an archived customer → `404`, consistent with cross-tenant behavior).
- No alternative query parameter or request combination may bypass archived-customer authorization.
- Archived customers are excluded from default AGENT and OWNER directory results; OWNER may opt in via `archived=true`.

### Decision 16 — Notes Exposure in DTOs

**Status:** Approved

**Decision:**

- `notes` is excluded from all customer list DTOs for every role.
- The customer detail response includes `notes` for OWNER only.
- AGENT detail responses must omit `notes` entirely (the field is absent, not null).

### Decision 17 — PATCH Semantics

**Status:** Approved

**Decision:**

Customer updates use partial-update semantics:

- Omitted fields remain unchanged.
- Explicit `null` clears an optional field (`email`, `phone`, `company`, `notes`).
- `name` cannot be cleared; it remains required on every persisted record.
- `status` and `archivedAt` are never patchable — lifecycle changes occur only through the archive and restore endpoints.

### Decision 18 — Email Uniqueness Scope

**Status:** Approved

**Decision:**

Email uniqueness applies across both ACTIVE and ARCHIVED customers within a workspace. Archiving a customer does not release its email for reuse.

Database uniqueness and archive/restore behavior must remain correct under concurrent requests (enforced via database constraints and status-conditional updates).

### Decision 19 — Concurrency Model

**Status:** Approved

**Decision:**

Phase 4 uses a last-write-wins concurrency model for customer updates. No optimistic locking or `If-Match` preconditions are required.

Archive and restore transitions must be atomic and race-safe: conditional `updateMany` guarded by the expected current `status`, returning a conflict error when the count is not 1.

### Decision 20 — Customer Mutation Rate Limiting

**Status:** Approved

**Decision:**

Customer mutation endpoints (create, update, archive, restore) use a dedicated rate limiter of approximately 60 requests per 15 minutes per IP, subject to inspection of the existing rate-limiting architecture during implementation. Read endpoints are not additionally throttled.

### Decision 21 — Customer Field Length Limits

**Status:** Approved

**Decision:**

| Field | Maximum length |
|---|---:|
| `name` | 120 characters |
| `email` | 254 characters |
| `phone` | 40 characters |
| `company` | 160 characters |
| `notes` | 2000 characters |

### Decision 22 — Audit Metadata Content

**Status:** Approved

**Decision:**

Audit metadata for customer events contains only the `customerId` and changed-field names. It must never include customer PII values or note content.

### Phase 4D — Customer Management Frontend Integration Decisions

**Status:** Approved

The following decisions govern the Phase 4D frontend integration of Customer Management into the existing Stitch Screen 12 interface. They extend, and do not replace, Phase 4C Decisions 01–22. Where a topic is already governed by an earlier decision, that decision is referenced rather than duplicated.

#### A. Screen Design Preservation

1. The existing Stitch Screen 12 export is the visual source of truth for Customer Management.
2. Preserve its heading, subtitle, two-column layout, customer table, customer detail panel, search placeholder (Decision 04), responsive stacking, avatar/initials presentation, and New ticket navigation.
3. Integrate real backend data without redesigning or rearranging the approved interface.
4. Keep the existing Tickets and Last interaction columns. Display `—` until Phase 5 provides genuine data (consistent with Decision 11).

#### B. OWNER and AGENT Behavior

5. OWNER can see a read-only Internal Notes section in the customer detail panel when notes exist (extends Decision 13).
6. AGENT must never see the Internal Notes section or receive internal notes through frontend display logic, even if an unexpected response contains them (reinforces Decision 16; backend remains authoritative).
7. OWNER receives customer management controls. AGENT remains read-only (Decision 08).
8. Backend authorization remains authoritative; hiding frontend controls does not replace server-side authorization.

#### C. Customer Management Control Placement

9. Place the New Customer button beside the existing search field.
10. Place Edit and Archive/Restore actions in the customer detail panel header.
11. These controls must not change the existing Screen 12 layout unnecessarily.

#### D. Archived Customer Behavior

12. Add an OWNER-only "Show archived" checkbox near search.
13. Unchecked means active customers are displayed.
14. Checked means the frontend requests archived customers using `archived=true` (Decision 15).
15. Archived customer profiles remain read-only until restored (Decision 07).
16. OWNER can restore archived customers (Decision 07).
17. AGENT never sees the archived toggle and must not send `archived=true` (Decision 15).

#### E. Data and Interaction Behavior

18. Fetch customer details whenever a customer is selected, rather than relying exclusively on list data.
19. Use server-side search and pagination according to the approved Phase 4C contract (Decisions 04–06, 21).
20. Display honest empty states for ticket history and ticket statistics. Do not fabricate records or display misleading zero values (Decisions 10–11).
21. Replace hardcoded dashboard identity/business information with authenticated user and business context where the existing layout requires it.
22. Keep `client/src/data/sample.ts` unchanged during this integration because other demo screens still depend on it.

#### F. Phase Boundaries

23. Phase 4D integrates Customer Management only.
24. Ticket history, ticket statistics, last-interaction data, and ticket relationships remain Phase 5 responsibilities (Decisions 10–11).
25. Customer portal functionality remains Phase 6 responsibility (Decision 14).

---

## 7. Implementation Priorities

The following priorities reflect the project owner's approved direction:

1. Security and data protection.
2. Strict multi-tenant workspace isolation.
3. Reliable authentication and session management.
4. Maintainable and modular architecture.
5. Practical user experience.
6. Automated testing and quality assurance.
7. Avoiding unnecessary infrastructure and complexity.

---

## 8. Collaboration Guidelines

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

## 9. Decision Change Management

These decisions represent the approved direction of ResolveX as of the date recorded above.

They are not permanent technical limitations. They may evolve when genuine business or technical requirements justify a change.

However, any proposed change must:

1. Explain the reason for the change.
2. Identify its impact on existing functionality and architecture.
3. Explain any migration or compatibility requirements.
4. Receive explicit approval from the project owner.
5. Be reflected in the relevant project documentation.

---

## 10. Final Statement

ResolveX is being developed as a practical, secure and maintainable customer support platform for small and medium-sized businesses.

The decisions documented here represent the project owner's direction for building the product with a strong balance of usability, security, maintainability and realistic development scope.

**Product decisions should guide implementation, not the other way around.**

---

**Document maintained by:** ResolveX Project Owner  
**Document status:** Approved