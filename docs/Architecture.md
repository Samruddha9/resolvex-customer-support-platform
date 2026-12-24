# ResolveX — Application Architecture

**Project:** ResolveX  
**Document:** Architecture.md  
**Version:** 1.0  
**Status:** Initial Draft  
**Architecture Style:** Modular Monolith  
**Frontend:** React 19 + TypeScript  
**Backend:** Node.js + Express.js + TypeScript  
**Database:** PostgreSQL + Prisma ORM

---

# 1. Architecture Overview

## 1.1 Architectural Approach

ResolveX will follow a modular monolith architecture.

The application will consist of three primary parts:

1. Frontend application — React 19 + TypeScript.
2. Backend application — Node.js + Express.js + TypeScript.
3. Database — PostgreSQL managed through Prisma ORM.

The frontend and backend will be maintained separately within one project repository.

The backend will expose REST APIs for application operations and use Socket.IO for real-time updates.

The architecture must support multiple business workspaces with strict data isolation.

## 1.2 High-Level Architecture

```text
                   USERS
                     |
          +----------+----------+
          |          |          |
        Owner      Agent     Customer
          |          |          |
          +----------+----------+
                     |
                     v
          REACT FRONTEND
          React 19 + TypeScript
             Tailwind CSS
                     |
              HTTP / HTTPS
                     |
                     v
          EXPRESS BACKEND API
          Node.js + TypeScript
                     |
        +------------+------------+
        |            |            |
   Authentication  Business    Validation
   & Authorization  Modules      (Zod)
        |            |            |
        +------------+------------+
                     |
              Application Logic
                     |
          +----------+----------+
          |                     |
       REST API              Socket.IO
          |                     |
          +----------+----------+
                     |
                     v
               PRISMA ORM
                     |
                     v
                POSTGRESQL
                     |
                     v
              PERSISTENT DATA
```

This is the logical architecture. Actual implementation will use separate modules and controlled dependencies.

---

# 2. Technology Stack

The following technologies are formally approved.

## 2.1 Frontend

| Technology | Responsibility |
|---|---|
| React 19 | UI development |
| TypeScript | Type safety |
| Tailwind CSS | Styling and responsive design |

Frontend responsibilities:

- Render all 18 application screens.
- Provide role-specific interfaces.
- Manage forms and user interactions.
- Communicate with backend APIs.
- Display validation and error messages.
- Handle loading, empty and error states.
- Receive real-time ticket updates.
- Maintain consistent reusable UI components.

## 2.2 Backend

| Technology | Responsibility |
|---|---|
| Node.js | JavaScript runtime |
| Express.js | Backend API framework |
| TypeScript | Type-safe backend development |
| Zod | Input and request validation |
| Socket.IO | Real-time communication |

Backend responsibilities:

- Authentication and authorization.
- Workspace management.
- Ticket operations.
- Customer communication.
- Team management.
- Notification processing.
- SLA calculations.
- Reporting and analytics.
- Audit history.
- Business rule enforcement.

## 2.3 Database

| Technology | Responsibility |
|---|---|
| PostgreSQL | Relational database |
| Prisma ORM | Database access and schema management |

Database responsibilities:

- Store business workspaces.
- Store user accounts and memberships.
- Store tickets and conversations.
- Store customer records.
- Store attachments metadata.
- Store notifications.
- Store SLA configurations.
- Store audit events.

## 2.4 Testing

| Technology | Responsibility |
|---|---|
| Vitest | Unit and integration testing |
| Playwright | End-to-end browser testing |

Testing must cover both normal functionality and security-sensitive workflows.

---

# 3. Frontend Architecture

## 3.1 Frontend Structure

The frontend will be a single React application.

All internal business screens will share a common workspace layout.

Customer-facing screens will use a separate branded layout.

The application will organize code by feature rather than putting every screen into one large component.

## 3.2 Proposed Frontend Folder Structure

```text
client/
│
├── public/
│   ├── favicon/
│   └── assets/
│
├── src/
│   │
│   ├── app/
│   │   ├── App.tsx
│   │   ├── routes.tsx
│   │   └── providers/
│   │
│   ├── assets/
│   │   ├── images/
│   │   ├── icons/
│   │   └── fonts/
│   │
│   ├── components/
│   │   ├── ui/
│   │   ├── forms/
│   │   ├── feedback/
│   │   └── common/
│   │
│   ├── layouts/
│   │   ├── AuthLayout.tsx
│   │   ├── DashboardLayout.tsx
│   │   └── CustomerPortalLayout.tsx
│   │
│   ├── features/
│   │   ├── authentication/
│   │   ├── dashboard/
│   │   ├── tickets/
│   │   ├── customers/
│   │   ├── team/
│   │   ├── reports/
│   │   ├── notifications/
│   │   ├── sla/
│   │   ├── canned-responses/
│   │   ├── workspace/
│   │   └── customer-portal/
│   │
│   ├── hooks/
│   ├── services/
│   ├── types/
│   ├── utils/
│   ├── styles/
│   │
│   ├── main.tsx
│   └── index.css
│
├── index.html
├── package.json
└── tsconfig.json
```

The structure is a proposed starting point. Additional folders may be introduced when they have a clear architectural purpose.

## 3.3 Screen-to-Feature Organization

| Screen | Frontend Feature |
|---|---|
| 1. Owner / Agent Login | authentication |
| 2. Business Registration | authentication |
| 3. Forgot Password | authentication |
| 4. Business Dashboard | dashboard |
| 5. Agent Dashboard | dashboard |
| 6. Ticket Inbox | tickets |
| 7. Ticket Details | tickets |
| 8. Create Ticket | tickets |
| 9. Public Support Portal | customer-portal |
| 10. Customer Ticket Submission | customer-portal |
| 11. Customer Ticket Tracking | customer-portal |
| 12. Customer Management | customers |
| 13. Team Management | team |
| 14. Reports and Analytics | reports |
| 15. Notification Center | notifications |
| 16. SLA and Escalation Settings | sla |
| 17. Canned Responses | canned-responses |
| 18. Workspace Settings | workspace |

## 3.4 Reusable Components

Repeated interface elements must be developed as reusable React components.

Examples:

- Sidebar.
- Top navigation.
- Buttons.
- Input fields.
- Select controls.
- Modal dialogs.
- Confirmation dialogs.
- Status badges.
- Priority badges.
- Data tables.
- Pagination.
- Search bars.
- Filter controls.
- Dropdown menus.
- Toast notifications.
- Loading indicators.
- Empty states.
- Error states.
- Cards.
- Charts.

Avoid duplicating the same UI implementation across multiple screens.

## 3.5 HTML/CSS to React Conversion

The 18 Google Stitch exports are the primary visual implementation references.

They are not independent applications and must not be copied blindly into production.

Conversion strategy:

1. Inspect the original HTML, CSS, JavaScript and supporting assets.
2. Identify shared layouts and repeated components.
3. Convert HTML structures into valid JSX/TSX.
4. Convert repeated elements into reusable React components.
5. Reuse existing assets where appropriate.
6. Recreate and standardize styling using Tailwind CSS.
7. Implement real React state and event handling.
8. Connect screens through application navigation.
9. Compare implemented screens against original Stitch designs.
10. Test responsiveness and accessibility.

Original exports must remain unchanged inside:

`design/stitch-exports/`

The goal is to preserve the approved visual design while producing maintainable React code.

---

# 4. Backend Architecture

## 4.1 Backend Design

The backend will use Express.js with TypeScript.

It will follow a layered structure:

```text
HTTP Request
     |
     v
Routes
     |
     v
Authentication Middleware
     |
     v
Authorization Middleware
     |
     v
Request Validation (Zod)
     |
     v
Controllers
     |
     v
Services
     |
     v
Prisma ORM
     |
     v
PostgreSQL
```

### Responsibilities

**Routes**
- Define API endpoints.
- Connect endpoints to middleware and controllers.

**Middleware**
- Authenticate requests.
- Authorize access.
- Validate request conditions.
- Apply rate limiting and security controls.

**Controllers**
- Handle HTTP requests and responses.
- Pass validated data to services.

**Services**
- Implement business logic.
- Enforce application rules.
- Coordinate database operations.

**Prisma**
- Handle database queries and transactions.
- Enforce typed database access.

Controllers must not contain large amounts of business logic.

## 4.2 Proposed Backend Folder Structure

```text
server/
│
├── prisma/
│   ├── schema.prisma
│   ├── migrations/
│   └── seed.ts
│
├── src/
│   │
│   ├── config/
│   │
│   ├── middleware/
│   │   ├── authentication.ts
│   │   ├── authorization.ts
│   │   ├── error-handler.ts
│   │   └── rate-limit.ts
│   │
│   ├── modules/
│   │   ├── authentication/
│   │   ├── workspaces/
│   │   ├── users/
│   │   ├── tickets/
│   │   ├── customers/
│   │   ├── conversations/
│   │   ├── attachments/
│   │   ├── notifications/
│   │   ├── sla/
│   │   ├── reports/
│   │   ├── canned-responses/
│   │   └── audit-logs/
│   │
│   ├── integrations/
│   │   ├── email/
│   │   └── storage/
│   │
│   ├── sockets/
│   ├── utils/
│   ├── types/
│   │
│   ├── app.ts
│   └── server.ts
│
├── tests/
├── package.json
└── tsconfig.json
```

Each business module should maintain a clear separation between routes, controllers, services, validation schemas and module-specific types.

---

# 5. API Architecture

## 5.1 API Style

ResolveX will use REST APIs for standard application operations.

Base API prefix:

`/api/v1`

The backend will return consistent JSON responses and appropriate HTTP status codes.

## 5.2 Proposed API Modules

| API Module | Responsibility |
|---|---|
| `/auth` | Login, logout, registration and password recovery |
| `/workspaces` | Workspace management |
| `/users` | User profiles and account operations |
| `/team` | Team invitations and membership |
| `/tickets` | Ticket creation and management |
| `/customers` | Customer management |
| `/conversations` | Ticket messages and internal notes |
| `/attachments` | Attachment operations |
| `/notifications` | Notification retrieval and management |
| `/sla` | SLA policies and escalation |
| `/reports` | Business reports and analytics |
| `/canned-responses` | Response templates |
| `/portal` | Public customer portal |
| `/public/tickets` | Customer ticket submission and access |

Actual endpoint names, request schemas and response contracts will be finalized during the relevant implementation phases.

## 5.3 API Security

Every protected API operation must verify:

1. User authentication.
2. Workspace membership.
3. User role.
4. Resource-level permissions.
5. Workspace ownership of the requested resource.

The frontend must never be considered the source of authorization truth.

Public customer endpoints must use their own carefully scoped access-control mechanism.

---

# 6. Database Architecture

## 6.1 Database Design Principles

PostgreSQL will be the primary persistent database.

Prisma ORM will manage database access and migrations.

The database must support:

- Multi-tenancy.
- Relational data integrity.
- Referential integrity.
- Unique constraints.
- Appropriate indexes.
- Transaction-safe operations.
- Audit history.
- Efficient ticket and conversation queries.

## 6.2 Proposed Main Database Entities

| Entity | Purpose |
|---|---|
| Business | Business workspace |
| User | Registered user account |
| Membership | User membership and role in a workspace |
| Invitation | Team invitation |
| Customer | Customer record |
| Ticket | Customer support request |
| Message | Customer-visible conversation message |
| InternalNote | Private agent communication |
| Attachment | File metadata |
| CustomerAccessToken | Secure customer ticket access |
| Notification | User notification |
| SLAPolicy | Business SLA configuration |
| SLATracking | Ticket-level SLA tracking |
| CannedResponse | Reusable support response |
| AuditLog | Important application activity |

These entities represent the initial logical data model. Exact fields, relationships and constraints will be designed before database implementation.

## 6.3 Multi-Tenant Data Isolation

Every business-owned resource must be associated with its workspace.

For example:

```text
Business
   |
   +--- Memberships
   |
   +--- Customers
   |
   +--- Tickets
   |       |
   |       +--- Messages
   |       +--- Internal Notes
   |       +--- Attachments
   |
   +--- SLA Policies
   |
   +--- Canned Responses
   |
   +--- Audit Logs
```

Security rules:

- Workspace identity comes from the authenticated server-side context.
- Never trust workspace IDs supplied by the client.
- All resource queries must enforce workspace ownership.
- Cross-workspace access must be rejected.
- Background jobs and real-time events must preserve tenant isolation.
- Authorization must be checked on every relevant operation.

---

# 7. Authentication and Authorization Architecture

## 7.1 Business User Authentication

ResolveX will use secure session-based authentication.

Proposed login flow:

```text
User
  |
  v
Login Form
  |
  v
POST /api/v1/auth/login
  |
  v
Validate Credentials
  |
  v
Verify Password Hash
  |
  v
Create Secure Session
  |
  v
Set HTTP-only Session Cookie
  |
  v
Access Protected Application
```

Security requirements:

- Argon2id password hashing.
- Secure session cookies.
- HTTP-only cookie protection.
- Appropriate SameSite settings.
- CSRF and origin validation.
- Session expiration and invalidation.
- Login rate limiting.

The session store must be selected before production deployment. The session architecture must not rely on insecure in-memory storage in a multi-instance production environment.

## 7.2 Role-Based Access Control

Three application roles:

- OWNER
- AGENT
- CUSTOMER

Business users are authorized through workspace membership.

Customers use restricted ticket-level access rather than full internal workspace membership.

Permissions must be enforced in backend middleware and services.

## 7.3 Customer Ticket Access

Customer access will use secure, high-entropy access tokens.

Flow:

```text
Customer
   |
   v
Receives Secure Ticket Link
   |
   v
Opens Link
   |
   v
Backend Validates Token
   |
   v
Checks Expiry and Revocation
   |
   v
Creates Restricted Customer Session
   |
   v
Customer Accesses Own Ticket
```

Security requirements:

- Hash tokens before storing them.
- Never treat ticket references as authentication.
- Restrict access to the associated ticket.
- Support expiration and revocation.
- Rate-limit token validation.
- Avoid exposing tokens in application logs.
- Use a short-lived HTTP-only cookie after successful verification.

---

# 8. Real-Time Communication Architecture

Socket.IO will provide real-time updates.

Initial real-time use cases:

- New ticket notifications.
- Ticket assignment updates.
- New customer replies.
- New agent replies.
- Ticket status changes.
- Relevant notification updates.

## 8.1 Event Flow

```text
User Performs Action
       |
       v
Backend Validates Request
       |
       v
Database Transaction
       |
       v
Operation Successfully Saved
       |
       v
Backend Emits Authorized Event
       |
       v
Connected Users Receive Update
       |
       v
React UI Updates
```

Important rules:

- Authenticate socket connections.
- Authorize workspace membership.
- Restrict ticket events to permitted users.
- Never broadcast private internal notes to customers.
- Never emit success events before the database operation succeeds.
- Treat real-time updates as supplementary; the database remains the source of truth.

Initial deployment may use a single Socket.IO server instance. Multi-instance scaling and a shared event adapter can be considered later if required.

---

# 9. Notification Architecture

Notifications will be generated by relevant application events.

Examples:

- Ticket created.
- Ticket assigned.
- Customer replied.
- Agent replied.
- Ticket resolved.
- Ticket reopened.
- SLA approaching breach.
- SLA breached.

Notification processing must be separated from core ticket operations.

Email delivery failure must not roll back successful ticket creation or message storage.

The email provider and production delivery infrastructure will be selected separately.

---

# 10. File and Attachment Architecture

Customers and agents may upload supporting files where permitted.

The application must:

- Validate file type.
- Validate file size.
- Generate safe storage identifiers.
- Prevent unsafe file execution.
- Restrict file access.
- Associate attachment records with the correct workspace and ticket.
- Prevent unauthorized cross-workspace downloads.

The application will use a storage abstraction so the underlying storage provider can be changed without rewriting ticket functionality.

Local development storage and production object storage will be configured separately. The final production storage provider remains undecided.

---

# 11. Frontend and Backend Communication

The React application will communicate with Express through HTTP APIs.

A centralized frontend API service will handle:

- API requests.
- Authentication credentials.
- Response processing.
- Error handling.
- Request cancellation where appropriate.

API response contracts must be typed using TypeScript.

Zod schemas will validate incoming backend request data.

Sensitive business logic must remain on the backend.

---

# 12. Error Handling Architecture

Errors must be handled consistently across the application.

## Frontend

- Display understandable messages.
- Provide field-level validation.
- Show loading states.
- Show empty states.
- Handle failed network requests.
- Avoid displaying sensitive backend details.

## Backend

- Centralized Express error handling.
- Consistent error response structure.
- Appropriate HTTP status codes.
- Safe logging.
- No stack traces or secrets in production responses.

Expected failures should be handled explicitly rather than hidden behind generic success responses.

---

# 13. Testing Architecture

## 13.1 Vitest

Used for:

- Utility functions.
- Validation schemas.
- Business logic.
- Ticket status transitions.
- Authorization logic.
- Service-level tests.

## 13.2 Playwright

Used for complete browser workflows.

Important test scenarios:

1. Business owner registration.
2. Login and logout.
3. Team invitation.
4. Agent login.
5. Ticket creation.
6. Ticket assignment.
7. Customer ticket submission.
8. Customer ticket access.
9. Customer and agent communication.
10. Internal note privacy.
11. Ticket resolution and reopening.
12. Workspace isolation.
13. Unauthorized access prevention.
14. Responsive screen behavior.

Security-sensitive tests must include negative cases, not only successful workflows.

---

# 14. Development and Deployment Architecture

## 14.1 Development Environment

The project will use:

- One Git repository.
- Separate frontend and backend applications.
- Separate dependency configurations.
- Environment-based configuration.
- PostgreSQL for persistent data.
- Prisma migrations for database changes.

## 14.2 Environment Separation

The application must support separate configurations for:

- Development.
- Testing.
- Production.

Secrets and credentials must never be hardcoded or committed to Git.

## 14.3 Deployment

Deployment infrastructure and hosting providers will be selected in a later stage.

The architecture must support independent frontend and backend deployment while maintaining secure API communication.

---

# 15. Architecture Principles

The following principles must guide implementation:

1. Prefer a modular monolith over unnecessary microservices.
2. Keep frontend and backend responsibilities separate.
3. Use TypeScript consistently.
4. Organize code by business features.
5. Keep controllers thin and services responsible for business logic.
6. Enforce workspace isolation throughout the backend.
7. Centralize authentication and authorization.
8. Use reusable React components.
9. Keep API contracts predictable and typed.
10. Validate all untrusted input.
11. Protect customer and business data.
12. Use database transactions where required.
13. Keep real-time events authorization-aware.
14. Test critical business workflows.
15. Avoid unnecessary dependencies and infrastructure.

---

# 16. Final Architecture Goal

ResolveX must be built as a maintainable, secure and scalable full-stack application.

The final architecture should support:

- Three distinct user roles.
- Multiple independent business workspaces.
- Eighteen connected application screens.
- Centralized ticket management.
- Secure customer communication.
- Real-time updates.
- Business reporting.
- SLA management.
- Automated testing.
- Future feature expansion.

**Architectural Goal:**

Build one cohesive customer support platform with a clean React frontend, modular Express backend and secure PostgreSQL data layer.

The architecture must remain understandable and maintainable throughout the entire development lifecycle.
