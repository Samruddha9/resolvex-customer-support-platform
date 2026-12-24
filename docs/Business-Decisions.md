# ResolveX — Business Decisions

**Document Type:** Business & Product Decision Record  
**Project:** ResolveX — Customer Support & Issue Resolution Platform  
**Status:** Approved Decisions  
**Decision Owner:** Project Owner  
**Last Updated:** 22 December 2026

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

## 5. Implementation Priorities

The following priorities reflect the project owner's approved direction:

1. Security and data protection.
2. Strict multi-tenant workspace isolation.
3. Reliable authentication and session management.
4. Maintainable and modular architecture.
5. Practical user experience.
6. Automated testing and quality assurance.
7. Avoiding unnecessary infrastructure and complexity.

---

## 6. Collaboration Guidelines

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

## 7. Decision Change Management

These decisions represent the approved direction of ResolveX as of the date recorded above.

They are not permanent technical limitations. They may evolve when genuine business or technical requirements justify a change.

However, any proposed change must:

1. Explain the reason for the change.
2. Identify its impact on existing functionality and architecture.
3. Explain any migration or compatibility requirements.
4. Receive explicit approval from the project owner.
5. Be reflected in the relevant project documentation.

---

## 8. Final Statement

ResolveX is being developed as a practical, secure and maintainable customer support platform for small and medium-sized businesses.

The decisions documented here represent the project owner's direction for building the product with a strong balance of usability, security, maintainability and realistic development scope.

**Product decisions should guide implementation, not the other way around.**

---

**Document maintained by:** ResolveX Project Owner  
**Document status:** Approved
