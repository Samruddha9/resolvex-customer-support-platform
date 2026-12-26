# ResolveX — Development Phases

**Document:** Phases.md  
**Version:** 1.1
**Status:** Approved Roadmap — Phase 5 Complete
**Last Updated:** 26 December 2026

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