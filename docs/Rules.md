# ResolveX — Development Rules & Guidelines

**Project:** ResolveX  
**Document:** Rules.md  
**Version:** 1.0  
**Status:** Initial Draft  
**Applies To:** Developers, Contributors and AI Coding Agents

---

# 1. Purpose of This Document

This document establishes the mandatory development rules and guidelines for ResolveX.

Every developer and AI coding agent working on this project must follow these rules.

The objectives are:

- Maintain consistent code quality.
- Protect application security.
- Preserve approved UI/UX designs.
- Prevent unnecessary architectural changes.
- Avoid scope creep.
- Maintain clean and reusable code.
- Ensure reliable application functionality.
- Keep implementation aligned with approved documentation.

**Important:** The PRD, Architecture and Design documents are the primary references for product requirements, technical architecture and visual specifications.

If a proposed implementation conflicts with an approved document, the conflict must be raised before making changes.

---

# 2. Technology Stack Rules

## 2.1 Approved Technologies

The following technology stack is finalized and approved.

### Frontend

- React 19.
- TypeScript.
- Tailwind CSS.

### Backend

- Node.js.
- Express.js.
- TypeScript.

### Database

- PostgreSQL.
- Prisma ORM.

### Supporting Technologies

- Zod — validation.
- Socket.IO — real-time communication.
- Recharts — charts and analytics.
- Vitest — unit and integration testing.
- Playwright — end-to-end testing.
- Secure session-based authentication.

## 2.2 Technology Restrictions

1. Use the approved technology stack as the foundation.
2. Do not replace an approved technology without explicit approval.
3. Do not introduce unnecessary frameworks or libraries.
4. Do not install dependencies without establishing their purpose and compatibility.
5. Prefer existing project utilities and reusable components over adding new packages.
6. Do not introduce a second technology to solve a problem already handled by an approved dependency without justification.
7. Any additional dependency must be reviewed for security, maintenance, compatibility and necessity.

## 2.3 Technologies and Approaches to Avoid

Unless explicitly approved:

- Do not introduce a second frontend framework.
- Do not introduce a second backend framework.
- Do not use MongoDB as a replacement for PostgreSQL.
- Do not use Firebase or Supabase as a replacement for the approved backend architecture.
- Do not replace Prisma ORM with another ORM.
- Do not introduce microservices.
- Do not introduce GraphQL when REST APIs meet the requirements.
- Do not use localStorage or sessionStorage to store authentication tokens.
- Do not introduce unnecessary state-management libraries.
- Do not introduce duplicate CSS frameworks.
- Do not add AI services or third-party integrations outside the approved scope.

The frontend routing and server-state management libraries remain undecided. They must be selected deliberately before implementation rather than assumed.

---

# 3. General Coding Standards

## 3.1 Code Quality

All code must be:

- Readable.
- Maintainable.
- Consistent.
- Properly structured.
- Reusable where appropriate.
- Easy to test.
- Free from unnecessary duplication.

## 3.2 TypeScript Rules

- Use TypeScript throughout frontend and backend application code.
- Prefer explicit types for important interfaces and contracts.
- Avoid `any`.
- Use `unknown` when the type of untrusted data is not known.
- Avoid unnecessary type assertions.
- Define shared API contracts clearly.
- Handle nullable and optional values explicitly.
- Avoid suppressing TypeScript errors without a documented reason.

## 3.3 Naming Conventions

Use consistent naming conventions.

| Item | Convention | Example |
|---|---|---|
| React components | PascalCase | `TicketCard.tsx` |
| Functions | camelCase | `createTicket()` |
| Variables | camelCase | `ticketStatus` |
| Constants | UPPER_SNAKE_CASE | `MAX_FILE_SIZE` |
| Types | PascalCase | `TicketResponse` |
| Interfaces | PascalCase | `BusinessMember` |
| Database models | Consistent PascalCase | `Ticket` |
| CSS classes | Tailwind utility classes | `flex items-center` |

Use descriptive names rather than unclear abbreviations.

## 3.4 Code Organization

- Organize code by business feature.
- Keep components focused on their responsibilities.
- Separate presentation from business logic.
- Avoid unnecessarily large components.
- Avoid deeply nested conditional logic.
- Extract genuinely reusable functionality.
- Keep API communication inside appropriate service modules.
- Keep configuration separate from business logic.

## 3.5 Comments

Comments should explain important reasoning, constraints or non-obvious behavior.

Do not add comments that merely repeat what the code already says.

Document security-sensitive and complex business rules clearly.

---

# 4. Frontend Development Rules

## 4.1 React Rules

- Use functional React components.
- Use React hooks appropriately.
- Follow the Rules of Hooks.
- Use TypeScript for component props and important state structures.
- Keep component responsibilities focused.
- Avoid unnecessary re-renders.
- Use stable keys when rendering lists.
- Do not directly manipulate the DOM when React provides an appropriate solution.
- Do not put large amounts of business logic inside JSX.
- Do not duplicate shared interface elements across screens.

## 4.2 Component Reusability

Create shared components for repeated interface patterns.

Examples:

- Buttons.
- Inputs.
- Modals.
- Dropdowns.
- Cards.
- Tables.
- Status badges.
- Priority indicators.
- Navigation elements.
- Search and filter controls.
- Loading indicators.
- Error messages.
- Empty states.

Components must support appropriate props and remain easy to maintain.

Do not create unnecessary abstractions for elements used only once unless there is a clear architectural reason.

## 4.3 Frontend State and Data

- Keep state as close as practical to the components that need it.
- Separate server data from temporary UI state.
- Handle loading, success, empty and failure states.
- Do not treat frontend state as authoritative business data.
- Refresh or reconcile important data with backend responses.
- Avoid hardcoded production data.
- Sample data must be clearly identified as demonstration data.

## 4.4 Frontend Security

- Never store authentication tokens in localStorage or sessionStorage.
- Use the approved secure session architecture.
- Never expose secrets in frontend code.
- Never trust frontend role checks as the only authorization mechanism.
- Never expose internal notes through customer-facing interfaces or API responses.
- Escape or safely render untrusted content.
- Do not render arbitrary HTML without a justified and secure sanitization strategy.

---

# 5. HTML/CSS to React Conversion Rules

The 18 Google Stitch HTML/CSS exports are the approved visual implementation references.

Their original files must be preserved unchanged.

Original location:

`design/stitch-exports/`

## 5.1 Conversion Requirements

- Convert HTML into valid React JSX/TSX.
- Convert repeated interface elements into reusable React components.
- Reuse existing images, fonts and other assets where appropriate.
- Recreate or standardize styles using Tailwind CSS.
- Replace static interactions with real React behavior.
- Integrate screens into one connected React application.
- Preserve responsive behavior.
- Compare implemented screens with the original exports.

## 5.2 Visual Preservation

The following must be preserved unless a change is approved:

- Layout.
- Typography.
- Colors.
- Spacing.
- Component appearance.
- Icons.
- Borders.
- Shadows.
- Visual hierarchy.
- Responsive behavior.

Do not redesign screens simply because a different design preference seems better.

## 5.3 Conversion Restrictions

- Do not blindly copy entire HTML files into React.
- Do not create 18 separate React applications.
- Do not duplicate shared layouts.
- Do not leave unnecessary static HTML interactions.
- Do not remove supporting assets without checking their usage.
- Do not introduce conflicting CSS systems.
- Do not modify the original Stitch exports.

## 5.4 Design Verification

After implementing a screen:

1. Compare it with its corresponding Stitch export.
2. Check typography and spacing.
3. Check component alignment.
4. Check colors and visual hierarchy.
5. Test responsive behavior.
6. Fix differences that are not intentional.
7. Verify functionality.

Visual fidelity and functional correctness must both be maintained.

---

# 6. Backend Development Rules

## 6.1 Backend Architecture

Follow the approved modular monolith architecture.

Backend responsibilities must remain separated into:

- Routes.
- Middleware.
- Controllers.
- Services.
- Validation.
- Database access.
- Integrations.

## 6.2 Controller Rules

Controllers must:

- Receive HTTP requests.
- Access validated request data.
- Call appropriate services.
- Return consistent responses.
- Handle expected HTTP outcomes.

Controllers must not contain extensive business logic or direct database operations throughout the application.

## 6.3 Service Rules

Services must:

- Implement business rules.
- Enforce important authorization conditions.
- Coordinate database operations.
- Handle transactional operations where required.
- Return predictable results.
- Avoid unnecessary dependencies on HTTP-specific objects.

## 6.4 API Rules

- Use the `/api/v1` API prefix.
- Use meaningful REST resource names.
- Use appropriate HTTP methods.
- Return correct HTTP status codes.
- Validate untrusted request data.
- Maintain consistent response structures.
- Do not expose database internals unnecessarily.
- Do not trust client-supplied workspace identity.
- Document important API contracts.

## 6.5 Input Validation

Use Zod to validate incoming data.

Validate:

- Request bodies.
- Query parameters.
- Route parameters.
- User registration information.
- Ticket information.
- Message content.
- File metadata.
- Workspace settings.
- Other untrusted inputs.

Never assume that frontend validation makes backend validation unnecessary.

---

# 7. Database Development Rules

## 7.1 PostgreSQL and Prisma

- PostgreSQL is the primary database.
- Prisma ORM is the approved database access layer.
- Define relationships correctly.
- Use appropriate unique constraints.
- Use indexes for important query patterns.
- Maintain referential integrity.
- Use transactions for operations requiring atomicity.
- Avoid unnecessary database queries.
- Avoid raw SQL unless justified and safely parameterized.

## 7.2 Database Migrations

- Use Prisma migrations for schema changes.
- Never modify production database structures manually as a substitute for migrations.
- Review migration changes before execution.
- Do not delete existing migration history without explicit approval.
- Test migrations in an appropriate environment.
- Never run destructive database operations without explicit authorization and a verified recovery plan.

## 7.3 Multi-Tenant Isolation

Workspace isolation is mandatory.

- Every business-owned record must be associated with its workspace.
- Derive workspace identity from trusted server-side authentication context.
- Enforce workspace ownership in database queries.
- Verify resource ownership before reading or modifying records.
- Prevent cross-workspace access.
- Apply tenant restrictions to reports, background jobs and real-time events.
- Test unauthorized cross-workspace scenarios.

A frontend filter is never sufficient to enforce tenant isolation.

---

# 8. Authentication and Authorization Rules

## 8.1 Authentication

- Use secure session-based authentication.
- Hash passwords using Argon2id.
- Use HTTP-only session cookies.
- Apply appropriate cookie security attributes.
- Implement CSRF and origin validation.
- Support secure logout and session invalidation.
- Apply authentication rate limiting.
- Never log passwords, session identifiers or raw authentication tokens.

## 8.2 Authorization

All protected operations must verify:

1. User identity.
2. Workspace membership.
3. User role.
4. Resource ownership.
5. Operation-specific permission.

Authorization must be enforced by the backend.

## 8.3 Customer Access

- Customers must only access their own tickets.
- Use high-entropy customer access tokens.
- Store token hashes rather than raw tokens.
- Support expiration and revocation.
- Do not treat ticket reference numbers as authentication.
- Do not expose internal business data.
- Restrict customer sessions to permitted operations.

---

# 9. Security Rules

Security is a core product requirement, not an optional enhancement.

## 9.1 Mandatory Security Practices

- Validate all untrusted input.
- Apply rate limiting to sensitive endpoints.
- Protect against SQL injection.
- Protect against cross-site scripting.
- Apply CSRF and origin protections.
- Use secure cookie settings.
- Validate file uploads.
- Protect sensitive API responses.
- Use environment variables for secrets.
- Apply appropriate authorization checks.
- Avoid leaking sensitive information through logs.

## 9.2 Prohibited Security Practices

Never:

- Commit passwords, API keys or secrets.
- Store plaintext passwords.
- Store raw customer access tokens in the database.
- Trust client-provided workspace IDs.
- Trust frontend-only authorization.
- Expose internal notes to customers.
- Return stack traces in production responses.
- Log passwords, tokens or session secrets.
- Disable security checks to make development easier.
- Allow unrestricted file uploads.
- Bypass validation to make an endpoint work.

## 9.3 Security Changes

Any modification that weakens authentication, authorization, validation or tenant isolation must be rejected unless a justified and explicitly approved security redesign is being performed.

---

# 10. Error Handling Rules

## 10.1 Frontend Error Handling

The frontend must:

- Show clear and understandable messages.
- Display field-specific validation errors.
- Handle API failures.
- Handle network interruptions.
- Provide retry options where appropriate.
- Show appropriate loading indicators.
- Display useful empty states.
- Avoid exposing technical or sensitive backend details.

## 10.2 Backend Error Handling

The backend must:

- Use centralized error handling.
- Return appropriate HTTP status codes.
- Use consistent error response structures.
- Log unexpected failures safely.
- Avoid exposing stack traces.
- Avoid leaking database details.
- Distinguish validation, authorization, not-found and internal errors.

## 10.3 Error Logging

Logs must never contain:

- Passwords.
- Raw authentication tokens.
- Session secrets.
- Sensitive customer information unnecessarily.
- Private internal conversation content unnecessarily.

---

# 11. Real-Time Communication Rules

Socket.IO must follow the approved security architecture.

- Authenticate socket connections.
- Verify workspace membership.
- Authorize ticket subscriptions.
- Restrict events to permitted users.
- Never send private internal notes to customers.
- Emit important events only after successful persistence.
- Do not treat real-time delivery as the source of truth.
- Ensure the frontend can recover by retrieving current data from the API.

---

# 12. File Upload Rules

All uploaded files must be treated as untrusted.

- Validate permitted file types.
- Enforce file-size limits.
- Generate safe storage identifiers.
- Prevent executable file handling.
- Restrict downloads to authorized users.
- Verify ticket and workspace ownership.
- Avoid exposing direct unrestricted storage paths.
- Keep storage provider credentials outside source code.

---

# 13. Testing Rules

Testing is mandatory for important functionality.

## 13.1 Vitest

Use Vitest for:

- Utility functions.
- Validation.
- Business logic.
- Ticket status transitions.
- Authorization logic.
- Service behavior.
- Relevant integration tests.

## 13.2 Playwright

Use Playwright for important end-to-end workflows.

Examples:

- Owner registration.
- Login and logout.
- Team invitations.
- Ticket creation.
- Ticket assignment.
- Customer ticket submission.
- Customer ticket tracking.
- Customer and agent communication.
- Internal note privacy.
- Ticket resolution and reopening.
- Workspace isolation.
- Unauthorized access prevention.

## 13.3 Testing Requirements

- Do not claim tests passed without running them.
- Do not ignore failing tests.
- Do not remove tests simply to make a build pass.
- Do not weaken assertions without justification.
- Test both successful and failed scenarios.
- Test authorization boundaries.
- Verify important fixes with relevant regression tests.

---

# 14. Git and Repository Rules

## 14.1 Repository Management

- Keep source code under version control.
- Use meaningful commit messages.
- Avoid committing generated dependencies.
- Keep `.env` and secret files out of Git.
- Maintain an appropriate `.gitignore`.
- Avoid unnecessary binary files.
- Keep the repository organized.

## 14.2 Git Operation Permissions

The following actions require explicit user authorization:

- Initializing a Git repository.
- Creating a GitHub repository.
- Changing repository visibility.
- Creating or deleting branches.
- Committing changes.
- Pushing changes.
- Merging branches.
- Deleting repository files or history.
- Running destructive Git operations.

Do not assume that approval to implement a feature also authorizes committing or pushing it.

## 14.3 Commit Standards

Use clear, descriptive commit messages.

Examples:

- `feat: implement ticket management`
- `fix: correct ticket status transition`
- `refactor: extract reusable ticket components`
- `test: add workspace isolation coverage`
- `docs: update architecture documentation`

Commit only the files and changes within the approved scope.

---

# 15. AI Coding Agent Rules

These rules apply to any AI coding agent used for ResolveX.

## 15.1 Before Implementation

The agent must:

1. Read the relevant project documentation.
2. Inspect the existing repository.
3. Understand the current implementation.
4. Identify affected files.
5. Perform a read-only audit when requested.
6. Explain the proposed changes.
7. Confirm the exact implementation scope.
8. Wait for approval when approval is required.

## 15.2 During Implementation

The agent must:

- Follow approved architecture.
- Follow approved UI designs.
- Work only within the agreed scope.
- Avoid unrelated refactoring.
- Avoid unnecessary dependency installation.
- Avoid modifying unrelated files.
- Preserve existing working functionality.
- Report unexpected blockers.
- Ask before expanding scope.

## 15.3 After Implementation

The agent must:

1. Summarize the changes.
2. List modified and created files.
3. Report tests actually executed.
4. Report test results accurately.
5. Identify known limitations.
6. Report any deviations from the approved scope.
7. Provide clear completion status.

## 15.4 Prohibited Agent Actions

Without explicit approval, an agent must not:

- Change the approved technology stack.
- Redesign approved screens.
- Change product requirements.
- Add unrelated features.
- Change database architecture.
- Run destructive database operations.
- Commit or push Git changes.
- Deploy the application.
- Change production configuration.
- Modify secrets or environment settings.
- Delete original Stitch exports.
- Introduce unnecessary dependencies.

## 15.5 Required Working Process

Follow this workflow:

**Read-only audit → Exact scope → User approval → Implementation → Testing → Review → Completion report**

If a problem requires additional work outside the approved scope, stop and request approval.

---

# 16. Documentation Rules

The following project documents are the official references:

- `PRD.md`
- `Architecture.md`
- `Rules.md`
- `Phases.md`
- `Design.md`

Rules:

- Keep documentation aligned with actual implementation.
- Document approved architectural decisions.
- Record important changes.
- Do not silently change approved requirements.
- Update affected documentation when an approved change is made.
- Do not claim a feature is complete if only its interface has been implemented.
- Keep the implementation roadmap updated as development progresses.

A `Memory.md` file will be introduced once coding begins to track implementation progress, important decisions, completed tasks and pending work across development sessions.

---

# 17. UI/UX and Accessibility Rules

- Follow the approved ResolveX design system.
- Maintain visual consistency across all screens.
- Use reusable interface components.
- Support desktop, tablet and mobile layouts.
- Maintain keyboard accessibility.
- Provide visible focus indicators.
- Use accessible form labels.
- Maintain appropriate contrast.
- Provide meaningful validation and error feedback.
- Avoid unnecessary animations.
- Do not sacrifice usability for decorative effects.

Target accessibility standard: WCAG 2.2 AA.

---

# 18. Scope Management Rules

ResolveX must remain focused on its approved MVP.

- Build P0 features before P1 and P2 features.
- Do not introduce future features prematurely.
- Avoid unnecessary complexity.
- Do not add functionality merely because it is technically possible.
- Every new feature must have a clear business purpose.
- Scope changes require explicit review and approval.
- Keep implementation aligned with the approved PRD.

---

# 19. Definition of Done

A feature is considered complete only when all applicable conditions are satisfied:

- Requirements are implemented.
- UI matches the approved design.
- Frontend behavior works correctly.
- Backend functionality is implemented where required.
- API validation is present.
- Authorization is enforced.
- Workspace isolation is maintained.
- Error handling is implemented.
- Relevant tests pass.
- Responsive behavior is verified.
- No known critical security issue remains.
- Documentation is updated where necessary.

A completed screen does not automatically mean the underlying feature is complete.

---

# 20. Final Development Principles

Every developer and AI coding agent must follow these principles:

1. Follow approved documentation.
2. Respect the finalized technology stack.
3. Preserve the approved Stitch designs.
4. Build reusable React components.
5. Keep frontend and backend responsibilities separate.
6. Enforce security on the backend.
7. Protect multi-tenant data.
8. Validate all untrusted inputs.
9. Test important functionality.
10. Handle errors properly.
11. Avoid unnecessary dependencies.
12. Avoid scope creep.
13. Obtain approval before sensitive operations.
14. Never claim unverified completion.
15. Maintain clean and understandable code.

**Final Rule:**

Build only what ResolveX needs, build it correctly, preserve approved decisions, and never make unauthorized changes.

The objective is to create a professional, secure, maintainable and genuinely functional full-stack product.
