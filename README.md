# ResolveX — Customer Support Platform

ResolveX is a multi-tenant customer support workspace designed for small and medium-sized businesses (SMBs).

The platform aims to centralize customer requests, ticket management, team collaboration, SLA tracking, reporting, and customer self-service through a branded support portal.

**Project status:** Phases 1–3 complete (foundation, frontend design integration, and authentication).

Authentication is functional end-to-end. The remaining application screens are currently high-fidelity UI demonstrations using fictional sample data. Backend implementation for those features is planned across Phases 4–12.

## Problem

Small businesses often lack affordable, organized customer support tooling. Customer requests become scattered across communication channels, ownership is unclear, response deadlines are difficult to track, and customers lack a convenient self-service channel.

ResolveX is designed to address these problems through a centralized support workspace with team collaboration, ticket ownership, SLA management, reporting, and a customer-facing support portal.

## Key Features

### Implemented — Phase 3

- Business registration with automatic workspace and owner account creation.
- Email/password authentication.
- Secure server-side sessions using HttpOnly cookies.
- Login, logout, and session persistence.
- Server-side session revocation on logout.
- Password recovery using single-use, expiring reset tokens.
- Password reset tokens with a 30-minute TTL and SHA-256 hash storage.
- Session revocation after password reset.
- Protected dashboard routes and guest-only authentication routes.
- Safe post-login redirect preservation through `?next=`.
- Session-expiry and backend-outage handling with retry support.
- Authentication middleware foundation, including `requireAuth` and `requireRole`.
- Public customer portal route shells.

### UI Demonstration — Phase 2

The following screens are implemented as frontend experiences using fictional sample data. They are not yet connected to fully implemented backend business workflows.

- Business dashboard.
- Agent dashboard.
- Ticket inbox, ticket details, and ticket creation.
- Customer management.
- Team management.
- Reports and analytics.
- Notifications.
- SLA settings.
- Canned responses.
- Workspace settings.
- Customer support portal, request submission, and ticket tracking screens.

### Planned — Phases 4–12

- Team invitations, agent management, and role-based authorization.
- Customer records and ticket history.
- Ticket creation, updates, assignment, and internal notes.
- Customer portal backend and ticket submission.
- Customer ticket tracking and status updates.
- Notifications and real-time updates.
- Reporting and analytics backend.
- SLA engine and automated tracking.
- Canned response backend.
- Workspace settings and integrations.
- Password-reset email delivery.
- Full QA hardening and deployment.

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript, Vite 7 |
| Styling | Tailwind CSS 4 |
| UI / Charts | Lucide, Recharts |
| Backend | Node.js 22, Express, TypeScript |
| Database | PostgreSQL, Prisma 6 |
| Validation | Zod |
| Authentication | Argon2id password hashing, server-side sessions |
| API Testing | Vitest, Supertest |
| E2E Testing | Playwright, Chromium |

## Architecture

ResolveX follows a modular monolith architecture.

### Frontend

- React single-page application.
- Custom History API router.
- Typed API client using native Fetch.
- Authentication context and protected route handling.
- Reusable layouts and shared UI components.
- Feature-oriented screen organization.

### Backend

- Express API with TypeScript.
- Modular backend structure.
- Authentication and health modules.
- Centralized middleware for authentication, authorization, rate limiting, and error handling.
- Prisma ORM for PostgreSQL access.

### Repository Structure

```text
ResolveX/
├── client/
│   ├── e2e/                 # Playwright E2E tests
│   ├── src/
│   │   ├── app/             # Application shell and routing
│   │   ├── features/        # Application screens and features
│   │   ├── layouts/         # Auth, dashboard, portal layouts
│   │   ├── services/        # API client
│   │   └── data/            # Fictional sample data
│   └── package.json
│
├── server/
│   ├── prisma/              # Prisma schema and migrations
│   ├── src/
│   │   ├── middleware/      # Authentication and shared middleware
│   │   ├── modules/         # Backend modules
│   │   └── server.ts
│   ├── tests/               # Unit and integration tests
│   └── package.json
│
├── design/
│   └── stitch-exports/      # Original 18 Stitch design exports
│
├── docs/
│   ├── PRD.md
│   ├── Architecture.md
│   ├── Business-Decisions.md
│   ├── Design.md
│   ├── Phases.md
│   └── Rules.md
│
└── README.md
```

API base path: `/api/v1`

Authentication endpoints are grouped under `/api/v1/auth/*`.

API errors use a consistent error envelope:

```json
{
  "error": {
    "code": "ERROR_CODE",
    "message": "Description of the error"
  }
}
```

## Design References

The frontend design foundation follows a modern professional visual direction with a light default theme.

- Deep navy: `#10243A`
- Primary blue: `#2563EB`
- Typography: Inter
- Icons: Lucide
- Accessibility target: WCAG 2.2 AA

The original 18 Stitch HTML/CSS design exports are preserved in `design/stitch-exports/`.

**Screenshots:** Application screenshots have not yet been added to this repository. The original design exports are available in the directory above.

## Prerequisites

- Node.js 22 or later.
- npm 12 or later.
- PostgreSQL 15 or later.
- Git.

## Getting Started

The following instructions are for Windows PowerShell.

### 1. Clone the Repository

```powershell
git clone https://github.com/Samruddha9/resolvex-customer-support-platform.git
cd resolvex-customer-support-platform
```

### 2. Configure the Backend

```powershell
cd server
npm install
Copy-Item .env.example .env
```

Edit `server/.env` and configure the database connection and other required environment variables.

### 3. Configure the Frontend

```powershell
cd ..\client
npm install
Copy-Item .env.example .env
```

Configure `VITE_API_BASE_URL` in `client/.env`:

```env
VITE_API_BASE_URL=http://localhost:4000/api/v1
```

### 4. Create the Databases

Create both databases manually using PostgreSQL or pgAdmin:

- `resolvex` — development database.
- `resolvex_test` — automated testing database.

The application migrations do not create PostgreSQL databases automatically.

### 5. Apply Database Migrations

```powershell
cd ..\server
npx prisma generate
npx prisma migrate deploy
```

Ensure `DATABASE_URL` in `server/.env` points to the development database `resolvex`.

### 6. Start the Application

Open two PowerShell terminals.

**Terminal 1 — Backend**

```powershell
cd server
npm run dev
```

Backend: `http://localhost:4000`

**Terminal 2 — Frontend**

```powershell
cd client
npm run dev
```

Frontend: `http://localhost:5173`

Open `http://localhost:5173` in your browser and register a business to create a workspace.

## Environment Variables

### Backend — `server/.env`

| Variable | Purpose | Example |
|---|---|---|
| `NODE_ENV` | Runtime environment | `development` |
| `PORT` | Backend port | `4000` |
| `DATABASE_URL` | PostgreSQL connection | `postgresql://resolvex_user:password@localhost:5432/resolvex` |
| `CLIENT_URL` | Allowed frontend origin | `http://localhost:5173` |
| `SESSION_COOKIE_NAME` | Session cookie name | `resolvex_session` |
| `SESSION_TTL_DAYS` | Session lifetime | `7` |
| `RESET_TOKEN_TTL_MIN` | Password reset token lifetime | `30` |

### Frontend — `client/.env`

| Variable | Purpose | Example |
|---|---|---|
| `VITE_API_BASE_URL` | Backend API base URL | `http://localhost:4000/api/v1` |

Use the corresponding `.env.example` files as templates.

**Never commit actual `.env` files or secrets.** Only example environment templates belong in version control.

## Database and Test Environment

ResolveX deliberately separates its development and test databases.

| Database | Purpose |
|---|---|
| `resolvex` | Local development |
| `resolvex_test` | Backend and E2E automated tests |

### Configure the Test Environment

The test environment file is not committed and is not automatically generated.

Create it manually:

```powershell
cd server
Copy-Item .env.test.example .env.test
```

Edit `server/.env.test` and configure `DATABASE_URL` to point to the dedicated `resolvex_test` database.

The test database must exist before running automated tests.

**Important isolation safeguards:**

- Backend Vitest tests explicitly load `server/.env.test` through `tests/setup.ts`.
- The Playwright E2E API server explicitly loads `server/.env.test`.
- The E2E cleanup process uses the same environment-loading and database-guard pattern.
- Tests enforce the expected `resolvex_test` database configuration.
- Missing or incorrect test configuration causes tests to fail fast.
- There is no silent fallback to the development `.env` configuration.

The test environment file is ignored by Git, just like other `.env` files. Every contributor must create their own local copy.

## Testing

### Backend — Vitest

```powershell
cd server
npm test
npm run typecheck
npm run build
```

The backend suite currently contains 95 passing unit and integration tests.

`npm test` runs Vitest only.

### Frontend — Quality Checks

```powershell
cd client
npm run lint
npm run typecheck
npm run build
```

### End-to-End — Playwright

Before running E2E tests, configure `server/.env.test` as described above.

Install Chromium once:

```powershell
cd client
npx playwright install chromium
```

Run the E2E suite:

```powershell
npm run test:e2e
```

Interactive mode:

```powershell
npm run test:e2e:ui
```

The Playwright configuration automatically starts its dedicated backend API server on port `4001`, using `resolvex_test`.

The Vite frontend uses the E2E API URL:

`http://localhost:4001/api/v1`

Ports `5173` and `4001` must be available before starting the E2E suite.

The E2E suite currently contains 27 Playwright tests.

Test cleanup is scoped to the dedicated E2E test records and does not intentionally target development data.

## Development Status

The authoritative development roadmap is maintained in `docs/Phases.md`.

| Phase | Scope | Status |
|---|---|---|
| 1 | Project foundation and setup | Complete |
| 2 | Design integration and frontend foundation | Complete |
| 3 | Authentication and workspace foundation | Complete |
| 4 | Team and customer management | Planned |
| 5 | Ticket management | Planned |
| 6 | Customer portal backend | Planned |
| 7 | Notifications and real-time updates | Planned |
| 8 | Dashboards and reporting | Planned |
| 9 | SLA and canned responses | Planned |
| 10 | Workspace settings | Planned |
| 11 | Quality assurance and hardening | Planned |
| 12 | Deployment | Planned |

### Deferred Items

The following items are intentionally not represented as completed functionality:

- Email delivery for password-reset links. The development flow returns a reset URL; actual email delivery is not implemented.
- Route-level HTTP integration coverage for `requireRole`, pending real role-protected routes in Phase 4.
- Automated expired-session cleanup.
- Additional security hardening, including login timing equalization, reset race protection, and consistent malformed-JSON error mapping.

## Security

Implemented security foundations include:

- Argon2id password hashing.
- SHA-256 hashed session and password-reset tokens.
- Raw session and reset tokens are not stored in the database.
- HttpOnly session cookies.
- SameSite=Lax cookie configuration.
- Secure cookie behavior in production.
- Credential endpoint rate limiting.
- Origin validation for mutation requests.
- Credentialed CORS restricted to the configured frontend origin.
- Single-use password-reset tokens with expiration.
- Session revocation following password reset.
- Automated test database isolation safeguards.

**Security and production readiness:** ResolveX is an actively developed project and is not yet production-ready. Additional hardening, business workflows, QA, and deployment work remain planned.

## Contributing

ResolveX is currently a solo/small-team project.

For substantial changes, open an issue or discuss the proposed scope before implementation.

Please follow the engineering conventions documented in `docs/Rules.md`.

## Documentation

The `docs/` directory contains the authoritative project documentation:

| Document | Description |
|---|---|
| `PRD.md` | Product requirements and scope |
| `Architecture.md` | System architecture |
| `Business-Decisions.md` | Approved business and technical decisions |
| `Design.md` | Visual design system |
| `Phases.md` | Twelve-phase development roadmap |
| `Rules.md` | Engineering and implementation conventions |

## License

No LICENSE file is currently included in this repository. Licensing has not yet been established.

Until a license is added, all rights remain reserved by the copyright holder.
