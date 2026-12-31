# ResolveX — Development Phases

**Document:** Phases.md  
**Version:** 1.1
**Status:** Approved Roadmap — Phase 6 Complete
**Last Updated:** 1 January 2027

---

## 1. Development Strategy

ResolveX will be developed incrementally using a phase-based approach.

Each phase must:
- Have a clearly defined scope.
- Produce a working and testable result.
- Follow the approved PRD, Architecture and Rules documents.
- Include appropriate testing.
- Be reviewed before moving to the next phase.

No phase should introduce features outside the approved MVP scope without explicit approval.

---

## 2. Development Phases

### Phase 1 — Project Foundation and Setup

**Objective:** Establish the project structure and development environment.

Tasks:
- Create the frontend and backend project structure.
- Configure React 19, TypeScript and Tailwind CSS.
- Configure Node.js, Express and TypeScript.
- Set up PostgreSQL and Prisma.
- Configure environment variables.
- Configure ESLint and code formatting.
- Establish shared TypeScript conventions.
- Configure initial testing tools.
- Add basic application health checks.

**Deliverables:**
- Working frontend application.
- Working backend server.
- Successful database connection.
- Initial project structure and configuration.

**Completion criteria:** Frontend and backend start successfully, and the backend can connect to PostgreSQL.

### Phase 2 — Design Integration and Frontend Foundation

**Objective:** Convert the approved Stitch designs into a reusable React interface.

Tasks:
- Inspect all 18 original HTML/CSS exports.
- Identify shared layouts and reusable components.
- Establish typography, colors, spacing and design tokens.
- Convert HTML into React components and TypeScript.
- Implement the internal application layout.
- Implement the customer-facing layout.
- Build shared navigation, buttons, forms, tables, badges and modals.
- Implement responsive layouts.
- Compare screens against the original Stitch designs.

**Deliverables:**
- Reusable frontend component system.
- Internal application layout.
- Customer portal layout.
- React implementations of the 18 approved screen designs.

**Completion criteria:** All 18 screens are represented in the React application with consistent styling and responsive layouts.

### Phase 3 — Authentication and Workspace Management

**Objective:** Implement secure access and business workspace management.

Tasks:
- Business registration.
- Login and logout.
- Forgot-password and password-reset workflows.
- Secure session management.
- Workspace creation.
- Owner account creation.
- Role and permission foundations.
- Protected frontend routes or screen access.
- Backend authorization middleware.

**Deliverables:**
- Functional authentication.
- Workspace creation and access.
- Secure owner access.

**Completion criteria:** Users can securely register, log in and access only authorized workspace resources.

### Phase 4 — Team Management and Customer Management

**Objective:** Implement user and customer administration.

**Status:** Complete.

Phase 4A/4B (Team Management backend and frontend) were implemented according to the approved Phase 4 Team Management Contract and independently verified, including 40/40 Playwright E2E tests.

Phase 4C (Customer Management backend) and Phase 4D (Customer Management frontend integration) were implemented and accepted.

Verification included:
- Backend tests: 149/149 passed before subsequent Phase 5 work.
- Team and invitation E2E tests: 40/40 passed.
- Customer E2E tests: 11/11 passed.
- Total Playwright E2E tests: 51/51 passed.
- Frontend component/helper tests: 55/55 passed.
- Frontend lint, typecheck and production build passed.

**Tasks:**
- Invite team members.
- Accept team invitations.
- Manage agent accounts.
- Assign and enforce roles.
- Activate and deactivate team members.
- Create and manage customer records.
- Display customer information.
- Enforce workspace-level access restrictions.

**Deliverables:**
- Functional team management.
- Functional customer management.
- Role-based access control.

**Completion criteria:** Owners can manage their teams and customer records without cross-workspace access.

Customer ticket history and real ticket statistics were intentionally deferred to Phase 5 and are now implemented.

### Phase 5 — Core Ticket Management

**Objective:** Build the central ticket-management functionality and integrate real ticket information into Customer Management.

<badge color="success">Complete and accepted — 26 December 2026</badge>

Phase 5 was delivered through three independently reviewed and accepted stages.

#### Phase 5A — Ticket Management Database Foundation

**Status:** Complete and accepted.

Implemented:
- Ticket database model.
- InternalNote database model.
- Per-business ticket sequence model.
- Ticket status, priority and category enums.
- Unique per-business ticket references.
- Concurrency-safe ticket reference generation.
- Customer-ticket relationship.
- Assignee and creator relationships.
- Ticket-related audit action definitions.
- Database migrations and relationship constraints.

Verification:
- Prisma schema validation passed.
- Migrations applied successfully to development and test databases.
- No schema drift identified.
- TypeScript checks passed.
- Backend tests passed.

#### Phase 5B — Ticket Management Backend

**Status:** Complete and accepted.

Implemented:
- Ticket creation and detail retrieval.
- Server-side inbox search, filtering, sorting and pagination.
- Ticket editing.
- Dedicated status, priority and assignment operations.
- Append-only internal notes.
- Workspace-scoped active agent listing.
- Ticket audit logging.
- Ticket mutation rate limiting.
- Customer ticket statistics.
- Paginated customer ticket history.
- Same-business customer and assignee validation.
- Archived-customer restrictions.
- Transactional mutation and concurrency protection.

Verification:
- Backend test suite: 205/205 passed.
- TypeScript checks passed.
- Prisma schema validation passed.
- Migration verification completed.
- Independent implementation audits completed.
- No mandatory corrections remained at acceptance.

#### Phase 5C — Ticket Management Frontend Integration

**Status:** Complete and accepted.

Implemented through six controlled stages:

**5C-1 — Frontend Foundation**
- Ticket types and DTOs.
- Ticket API service functions.
- Enum and display mappings.
- Date formatting helpers.
- Customer and team service integration.

**5C-2 — Create Ticket**
- Real active-customer search and selection.
- Optional customer preselection through `customerId`.
- Active-agent selection.
- Real ticket creation API.
- Validation and error handling.

**5C-3 — Ticket Inbox**
- Real server-backed ticket list.
- Search, filters and sorting.
- URL-synchronized committed state.
- Browser Back and Forward support.
- Server-side pagination.
- Customer deep-link support.
- Real ticket references and database-ID navigation.

**5C-4 — Ticket Details**
- Real ticket detail retrieval.
- Status, priority and assignment operations.
- Ticket editing.
- Append-only internal notes.
- Optimistic updates with error handling.
- Removal of fabricated SLA, activity and customer-statistics content.
- Removal of the customer-facing Public Reply interface until Phase 6.

**5C-5 — Customer Integration**
- Real Total, Open and Resolved ticket statistics.
- Real paginated customer ticket history.
- Five tickets per history page.
- Ticket navigation using database IDs.
- Customer-to-ticket creation deep-link integration.
- Preservation of the approved Customer Management design.

**5C-6 — Polish, Accessibility and Verification**
- Serialized ticket mutations and internal-note preservation.
- Redirect timeout cleanup.
- Keyboard-accessible customer picker.
- Accessible validation and pagination semantics.
- Improved customer-prefill error handling.
- Minor Inbox search normalization.
- Additional component and concurrency tests.

**Frontend verification:**
- Vitest: 18 test files, 194/194 tests passed.
- TypeScript typecheck: clean.
- ESLint: 0 errors and 0 warnings.
- Production build: successful.
- Independent implementation audit: PASS WITH OBSERVATIONS.
- Final reassurance audit: PASS.
- No unresolved critical or major issues.

#### Phase 5 Overall Completion Criteria

All approved Phase 5 tasks and deliverables are implemented.

- Database foundation completed and accepted.
- Backend completed and accepted.
- Frontend integration completed and accepted.
- Customer statistics and ticket history use real backend data.
- Security and tenant-isolation requirements were verified.
- Relevant automated tests pass.
- No unresolved mandatory corrections remain.
- All three stages were formally accepted by the project owner.

**Phase 5 implementation status: COMPLETE.**

#### Phase 5 Deferred Observations

The following six observations were identified during the final Stage 5C-6 independent audit.

All six are documented as **non-blocking deferred follow-up items**.

They do not prevent Stage 5C or Phase 5 acceptance. No implementation work for these items is currently authorized.

| ID | Observation | Classification | Status |
|---|---|---|---|
| O1 | `ticketRef` is updated inside React state updater functions. This is technically an impure updater pattern and may be invoked more than once under StrictMode. The current operation is idempotent; a narrow timing concern was also identified around queued mutations reading a previous snapshot. | Minor React implementation concern | Deferred |
| O2 | A conflict-triggered refetch may overwrite a newer queued mutation's displayed result in a narrow scenario involving an external state conflict and another queued mutation. Server data remains correct, but the UI may temporarily display stale information. | Rare UI consistency edge case | Deferred |
| O3 | Pressing ArrowUp while the customer picker is closed attempts to focus an option before the listbox mounts. Focus does not move. This is a harmless keyboard interaction inconsistency. | Minor accessibility polish | Deferred |
| O4 | The `saveEdit` queued mutation does not have the same pre-call mounted/ticket-ID guard as the other mutation paths. Post-call state guards remain in place, and the API targets the captured ticket ID. | Defensive lifecycle consistency | Deferred |
| O5 | Internal-note submission uses React `pendingFields` state rather than the synchronous `pendingRef` guard. A theoretical same-frame double submission remains possible. | Narrow duplicate-submission edge case | Deferred |
| O6 | Dedicated tests were not added for Inbox search `q` trimming and `aria-current="page"` pagination because the relevant test files were outside the authorized eight-file Stage 5C-6 scope. Both changes passed the full existing verification suite. | Test-coverage improvement | Deferred |

**Handling rules for these observations:**
- They are not classified as critical or major defects.
- They do not invalidate the completed implementation.
- They are not mandatory Phase 5 acceptance conditions.
- They must remain documented until resolved or explicitly retired.
- Any future implementation or test work requires separate authorization.
- Their deferred status must not be interpreted as approval to expand another phase's scope.

### Phase 6 — Customer Portal and Communication

**Objective:** Enable customers and support agents to communicate securely.

Tasks:
- Public business-branded support portal.
- Customer ticket submission.
- Customer access-link generation.
- Secure customer ticket tracking.
- Customer replies.
- Agent replies.
- Internal notes with strict customer privacy.
- Attachment upload and validation.
- Conversation history.
- Secure customer access expiry and revocation.

**Deliverables:**
- Functional customer support portal.
- Complete ticket conversation workflow.
- Secure customer ticket access.

**Completion criteria:** Customers can submit and track their own tickets and communicate with the business without accessing internal information or other customers' tickets.

#### Phase 6 Implementation Status

**Status:** Complete — formally accepted by the project owner on 1 January 2027 with final verdict **PASS WITH NON-BLOCKING OBSERVATIONS** (see `docs/Business-Decisions.md` §8.39). All accepted stages (6A, 6B, 6C, 6D.1–6D.8, 6E) are implemented, independently audited and verified. Email notifications, Socket.IO/realtime updates and any CLOSED ticket status remain deferred to later phases; production-readiness gates G-1 through G-16 remain open and are listed below — implementation acceptance does not constitute production-readiness verification.

**Accepted stages:**

- **6A — Customer access foundation:** `CustomerAccessToken`/`CustomerSession` models, staff access-link issue/reissue/revoke (`/api/v1/tickets/:ticketId/access-links*`), tolerant customer logout, and the secure access URL `{clientUrl}/support/access?token=…`.
- **6B — Public submission and portal reads:** idempotent public ticket submission (`POST /api/v1/public/businesses/:businessSlug/tickets`), customer session exchange (`POST /api/v1/portal/session/exchange`), and customer-safe ticket/message reads (`GET /api/v1/portal/tickets/:ticketId[/messages]`).
- **6C.1:** `MESSAGE_CREATED` audit action (additive enum migration).
- **6C.2 — Customer replies:** `POST /api/v1/portal/tickets/:ticketId/messages` with dedicated `customerReplyLimiter` (10/15 min/IP), strict `{body}` validation (trimmed 1–10,000 chars), single-transaction message + `Ticket.updatedAt` + audit write.
- **6C.3 — Staff conversation:** `GET/POST /api/v1/tickets/:ticketId/messages` behind the existing `readGuard`/`mutationGuards` (`ticketLimiter`, OWNER/AGENT only), same pagination contract and four-field message DTO.
- **6C.4 — Conversation UX, E2E and documentation:** customer portal conversation screen with session exchange, reply composer, cursor pagination and loading/empty/error/expired states; staff ticket-detail conversation section separate from private InternalNotes; shared `ConversationMessageList`/`MessageComposer` components; Playwright E2E coverage.
- **§8.7 staff auto-issuance:** staff-created tickets atomically receive a `STAFF_CREATE` customer access link; the one-time access URL is returned only in the creation response.
- **6D.1 — Freeze Requirements:** closed (consolidated contract v0.4 approved `APPROVED—AUTHORITATIVE` 2026-12-28, `Business-Decisions.md` §8.35).
- **6D.2 — Database Foundations:** attachment schema foundations; implementation contract v1.10 approved; stage formally accepted.
- **6D.3 — Storage Foundations:** storage provider and validation foundations; implementation contract v1.3 approved; stage formally accepted with non-blocking observations.
- **6D.4 — Upload Pipeline:** multipart upload staging/persistence, quota enforcement, content validation and attachment lifecycle.
- **6D.5 — Malware Scanning:** scanner worker with claim leases, recovery, health reporting and degradation gating; scanner TLS client.
- **6D.6 — Secure Downloads:** scan-gated download authorization, safe DTOs and download audit; internal-note attachments structurally excluded from customer views.
- **6D.7 — Frontend:** staff and customer attachment staging, upload, listing and download UI integrated into conversations.
- **6D.8 — Final Verification:** attachment cleanup driver, expiry sweeper, storage conformance/listing tests and cross-stage verification.
- **6E — Public Customer Submission Frontend:** real `/support/:businessSlug/submit` flow against `POST /api/v1/public/businesses/:businessSlug/tickets`, client validation, per-payload idempotency-key caching, one-time access-link display with copy/open, duplicate-200 handling and secure exchange into ticket tracking.

**Conversation contract (both sides):**

- Public `Message` records only — `InternalNote` is a separate model and is never returned by message endpoints.
- Oldest-first ordering with opaque Base64URL keyset cursor `{createdAt, id}`; default limit 20, range 1–50; `{messages, pagination:{nextCursor, hasMore}}` envelope.
- Message DTO exposes exactly `{id, body, senderType, createdAt}` — no sender IDs, emails or other PII.
- Replies are permitted on every ticket status, never change status/priority/category/assignment, carry no idempotency, and write one `MESSAGE_CREATED` audit entry per reply.
- Customer identity comes exclusively from the ticket-scoped session cookie; staff identity from the workspace session. Request bodies cannot supply sender identity.

**Deferred (not implemented):** email or other notifications, Socket.IO/realtime updates, and any CLOSED ticket status (the schema supports OPEN, IN_PROGRESS, WAITING, RESOLVED only). Attachment upload/validation and the public customer submission frontend were completed under 6D and 6E respectively and are no longer deferred.

**Phase 6D governance note:** the consolidated Phase 6D attachments/malware-scanning implementation contract (`Phase-6D-Implementation-Contract_DRAFT_v0.4_2026-12-28.md`, version 0.4) was approved by the project owner as `APPROVED—AUTHORITATIVE` on 2026-12-28 and Phase 6D.1 is closed (see `docs/Business-Decisions.md` §8.35). On 2026-12-30 the project owner approved an exact eight-stage Phase 6D roadmap that supersedes the conflicting stage allocation in contract v0.4 / D136 for roadmap purposes only (see `docs/Business-Decisions.md` §8.36). At that date no Phase 6D implementation stage beyond those formally accepted was authorized; each stage required its own separately approved implementation contract. (Historical authorization state — all eight stages were subsequently implemented, independently audited and owner-accepted; see `Business-Decisions.md` §§8.37–8.39.)

#### Phase 6D — Attachments and Malware Scanning: Stage Roadmap

**Owner-approved roadmap (2026-12-30, `docs/Business-Decisions.md` §8.36):**

1. **6D.1 — Freeze Requirements** — closed (consolidated contract v0.4 approved `APPROVED—AUTHORITATIVE` 2026-12-28, §8.35).
2. **6D.2 — Database Foundations** — implementation contract v1.10 approved; stage formally accepted.
3. **6D.3 — Storage Foundations** — implementation contract v1.3 approved; stage formally accepted with non-blocking observations (2026-12-30).
4. **6D.4 — Upload Pipeline** — implemented, independently audited and accepted.
5. **6D.5 — Malware Scanning** — implemented, independently audited and accepted.
6. **6D.6 — Secure Downloads** — implemented, independently audited and accepted.
7. **6D.7 — Frontend** — implemented, independently audited and accepted.
8. **6D.8 — Final Verification** — implemented, independently audited and accepted.

All eight roadmap stages are complete. Per-stage acceptance details and the consolidated final verification record are in `docs/Business-Decisions.md` §8.37–§8.39. **Gate status as of 1 January 2027:** The OI-1 quota mechanism was resolved by owner decision (2026-12-30) and implemented fail-closed (per-business `attachmentQuotaBytes` override plus `ATTACHMENT_QUOTA_DEFAULT_BYTES`; production values remain a deployment gate, G-7). The multipart parser was approved and implemented (`@fastify/busboy` 3.2.7). The `file-type` dependency remains unapproved; the contract-sanctioned internal file sniffer is implemented as its alternative. `yauzl` and XML-parser dependencies remain unapproved; DOCX/ZIP-measured validation paths reject those formats by design (fail-closed behavior). Local storage-provider inputs and §14 conformance evidence exist, while production provider enablement remains gated (ST-17/G-6 and storage-root/quota environment configuration/G-7). OI-2 `capacity()` remains excluded pending owner approval. All preserved deferred observations remain unchanged. Historical gate text is retained in `Business-Decisions.md` §8.36.

#### Phase 6 Final Verification Evidence (1 January 2027)

Consolidated read-only verification executed against the accepted implementation:

- Prisma schema validation: **valid**.
- Server TypeScript typecheck and build: **clean**.
- Server test suite (`vitest run`): **900 passed, 3 skipped** across 55 test files (54 passed, 1 file skipped). The 3 skips are the environment-gated real ClamAV integration tests (`scanner-clamav.test.ts`, C-T27), not ordinary test failures.
- Client test suite: **282 passed** (28 files).
- Client lint (`eslint`) and production build (`tsc --noEmit && vite build`): **clean**.
- Playwright E2E (full suite): **66/66 passed, zero retries**, global cleanup verified (0 remaining test users/businesses).

#### Phase 6 Outstanding Observations and Production Gates (G-1 through G-16)

Implementation acceptance does **not** mean production readiness has been fully verified. The following non-blocking observations and deployment gates remain open; none blocks Phase 6 implementation closure, and those marked as production gates require environment or staging verification before deployment:

| ID | Stage | Description | Blocks Phase 6 closure? | Blocks production deployment? |
|---|---|---|---|---|
| G-1 | 6D.8 | Real ClamAV integration tests (C-T27) skipped — no scanner binary in test env; scanner unverified against a real engine | No | Yes |
| G-2 | 6D.5 | OI-5 scanner retry endpoint observation | No | Verify before prod |
| G-3 | infra | OI-7 TLS termination for production | No | Yes |
| G-4 | 6D.2 | OI-10 signature/malware metadata fields | No | Confirm at deploy |
| G-5 | infra | OI-12 production topology/environment separation | No | Yes |
| G-6 | 6D.3 | ST-17 Windows reparse/junction behavior in storage root | No | Yes on Windows-hosted prod; verify target OS |
| G-7 | infra | Production storage root + quota configuration (OI-1 quota inputs) | No | Yes |
| G-8 | 6D.8 | Live worker + cleanup-driver verification under real load | No | Yes — recommend staging soak |
| G-9 | docs | VSS §12.3 manifest verification; contract v1.2 draft status | No | No |
| G-10 | infra | EGAP-5 dependency baseline review | No | Recommended before release |
| G-11 | 6E | O-2: idempotency key cache is in-memory; resets on unmount/remount | No (accepted) | No — narrow edge case |
| G-12 | 6A | P2002 catch-all mislabels token-hash conflicts as `TICKET_REFERENCE_CONFLICT` | No | No |
| G-13 | 6A/6E | `access.url` vs `accessUrl` envelope naming inconsistency | No | No |
| G-14 | 6E | Portal screens default to "Northstar Electronics"; no public business-profile endpoint | No | Product decision |
| G-15 | 6E | Clipboard failure silent; `crypto.randomUUID()` requires secure context | No | Verify deploy context |
| G-16 | 6D.8 | Storage-local test timeout observed under parallel OneDrive load | No | No — test-infra note; suite passes serially |

### Phase 7 — Notifications and Realtime Updates

**Objective:** Keep users informed about important ticket activity.

Tasks:
- Email notification integration.
- New-ticket notifications.
- Ticket assignment notifications.
- Customer-reply notifications.
- Agent-reply notifications.
- Resolution and reopening notifications.
- Socket.IO integration.
- Authorized realtime event delivery.
- Notification failure handling and retry mechanisms.

**Deliverables:**
- Email notification workflows.
- Realtime ticket updates.
- Reliable notification processing.

**Completion criteria:** Important events trigger the appropriate notifications, and realtime updates respect workspace and role permissions.

### Phase 8 — Dashboard and Reporting

**Objective:** Give owners and agents useful operational visibility.

Tasks:
- Business dashboard.
- Agent dashboard.
- Ticket KPI calculations.
- Ticket trends.
- Created versus resolved ticket charts.
- Team workload information.
- Response-time metrics.
- Resolution-time metrics.
- Reports and analytics.
- Date-based filtering.

**Deliverables:**
- Functional business dashboard.
- Functional agent dashboard.
- Reporting and analytics screens.

**Completion criteria:** Dashboard and reporting data is calculated from actual authorized database records and respects workspace boundaries.

### Phase 9 — SLA and Canned Responses

**Objective:** Implement support efficiency features included in the MVP.

Tasks:
- SLA policy configuration.
- Priority-based SLA rules.
- Business working hours and timezone handling.
- First-response tracking.
- Resolution-time tracking.
- Waiting-for-customer pause handling.
- SLA warnings and overdue indicators.
- Canned response creation and management.
- Canned response usage in conversations.

**Deliverables:**
- SLA configuration and tracking.
- Functional canned responses.

**Completion criteria:** SLA calculations follow approved business rules, and agents can use saved responses during ticket conversations.

### Phase 10 — Workspace Settings and Final Feature Integration

**Objective:** Complete workspace administration and connect all application workflows.

Tasks:
- Workspace profile settings.
- Business branding settings.
- Notification preferences.
- User and workspace settings.
- Integrate all 18 screens with their intended workflows.
- Verify navigation and cross-feature interactions.
- Review loading, empty, success and error states.
- Check mobile and tablet usability.

**Deliverables:**
- Complete workspace settings.
- Integrated MVP application.

**Completion criteria:** All approved MVP screens and workflows operate as one connected application.

### Phase 11 — Testing, Security and Quality Assurance

**Objective:** Verify application correctness, security and reliability.

Tasks:
- Unit testing with Vitest.
- Backend integration testing.
- Frontend component testing.
- End-to-end testing with Playwright.
- Authentication and authorization testing.
- Multi-tenant isolation testing.
- Customer access-token security testing.
- Ticket lifecycle testing.
- Attachment validation testing.
- Notification failure testing.
- Realtime authorization testing.
- Responsive UI testing.
- Accessibility checks.
- Performance checks.
- Fix identified defects.

**Deliverables:**
- Automated test coverage for critical workflows.
- Security and quality verification.
- Resolved critical and high-priority defects.

**Completion criteria:** Critical workflows pass their tests, tenant isolation and authorization are verified, and no known critical security defects remain.

### Phase 12 — Deployment and Documentation

**Objective:** Prepare and publish the completed MVP.

Tasks:
- Finalize production environment configuration.
- Configure production database.
- Configure secure session storage.
- Configure email and file-storage providers.
- Apply database migrations.
- Configure frontend and backend hosting.
- Configure environment secrets.
- Enable HTTPS and production security settings.
- Perform production smoke tests.
- Complete README.md.
- Document setup, architecture, environment variables and deployment.
- Verify the deployed application.

**Deliverables:**
- Deployed ResolveX MVP.
- Complete project documentation.
- Verified production workflows.

**Completion criteria:** The deployed application is accessible, critical workflows function correctly, and setup and deployment instructions are documented.

---

## 3. Phase Completion and Approval Rules

A phase is considered complete only when:

1. Its defined tasks are implemented.
2. Its deliverables are available.
3. Relevant tests pass.
4. No unresolved critical defects remain.
5. The implementation is reviewed against the approved requirements.
6. The user approves progression to the next phase.

Completing a phase does not automatically authorize work in the next phase.

Documented non-blocking deferred observations do not prevent phase acceptance when the project owner explicitly accepts them as deferred items.

Formal phase acceptance and Git checkpoints are separate decisions. A completed phase does not automatically authorize Git staging, commits or remote pushes.

---

## 4. Change Management

If a new feature, technology or architectural change is suggested during development:

- Explain why the change is needed.
- Identify its effect on scope, complexity and existing functionality.
- Obtain explicit approval before implementing it.
- Update relevant documentation when a decision is approved.

Existing approved decisions must not be silently replaced.

---

## 5. Development Boundaries

The development roadmap covers the approved ResolveX MVP.

The following remain outside the initial MVP unless separately approved:

- Native mobile applications.
- AI chatbot functionality.
- AI-powered ticket classification and response generation.
- WhatsApp integration.
- Payment processing.
- Enterprise automation builder.
- Complex third-party integrations.
- Extension marketplace.

These may be considered for future versions.

---

## 6. Final Project Outcome

At the end of the roadmap, ResolveX should be a functional, responsive, secure, multi-tenant customer support platform.

It should demonstrate:

- Modern React and TypeScript frontend development.
- Backend API and database architecture.
- Secure authentication and role-based authorization.
- Multi-tenant data isolation.
- Real-time communication.
- Practical business workflows.
- Automated testing.
- Production deployment and documentation.

**Final objective:** Build a genuine, well-engineered full-stack product that solves a practical business problem and demonstrates professional software development capabilities.