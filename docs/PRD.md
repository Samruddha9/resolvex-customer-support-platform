# ResolveX — Product Requirements Document (PRD)

**Product Name:** ResolveX  
**Product Category:** Customer Support & Issue Resolution Platform  
**Target Audience:** Small and Medium-Sized Businesses (SMBs)  
**Document Status:** Initial Draft  
**Version:** 1.0

---

## 1. Product Overview

### 1.1 What is ResolveX?

ResolveX is a centralized customer support and issue resolution platform designed for small and medium-sized businesses.

It helps businesses manage customer complaints, questions, service requests and other support-related issues from one organized workspace.

Instead of managing customer conversations across disconnected channels, businesses can use ResolveX to:

- Receive and organize customer support tickets.
- Assign tickets to support agents.
- Communicate with customers.
- Track ticket progress and resolution.
- Monitor team performance.
- Identify overdue and urgent issues.
- Maintain a history of customer interactions.

Customers can submit support requests and securely track their tickets through a business-branded public support portal without creating a full ResolveX account.

### 1.2 Product Vision

To make professional customer support management accessible, organized and manageable for small and medium-sized businesses.

### 1.3 Product Tagline

**Customer support. Under control.**

---

## 2. Problem Statement

Small and medium-sized businesses often manage customer support through disconnected communication channels, spreadsheets and manual processes.

This can create several problems:

1. Customer conversations become scattered across different platforms.
2. Support requests do not always have clear ownership.
3. Customer follow-ups may be forgotten or delayed.
4. Businesses struggle to maintain complete customer interaction histories.
5. Owners lack visibility into support operations and team performance.
6. Existing customer support platforms may introduce unnecessary complexity or cost for smaller teams.

ResolveX aims to address these problems through a centralized and structured ticket management system.

These problems are product hypotheses to be validated further; they should not be treated as universally proven across all SMBs.

---

## 3. Target Users

ResolveX initially targets small and medium-sized businesses, particularly online sellers and service-based businesses.

### 3.1 Business Owner / Administrator

Responsibilities:

- Manage the business workspace.
- Monitor all support tickets.
- Invite and manage support agents.
- Assign and reassign tickets.
- Configure priorities and SLA policies.
- Monitor reports and business performance.
- Manage workspace settings.

### 3.2 Support Agent

Responsibilities:

- View authorized support tickets.
- Respond to customer messages.
- Add private internal notes.
- Update ticket status and priority.
- Review customer information.
- Manage assigned support requests.

### 3.3 Customer

Responsibilities:

- Access the business support portal.
- Submit support requests.
- Provide relevant information and attachments.
- Track their own tickets.
- Reply to support conversations.
- Review resolution updates.

Customers do not need a full ResolveX account. They access their ticket through a secure customer access mechanism.

---

## 4. User Roles and Permissions

### Owner / Administrator

- Full workspace access.
- View all workspace tickets.
- Manage team members.
- Manage customers.
- Configure workspace settings.
- Access reports and analytics.
- Configure SLA and escalation settings.
- Manage canned responses.

### Support Agent

- Access tickets permitted by workspace role and assignment policy.
- Reply to customers.
- Add internal notes.
- Update ticket status and priority.
- View relevant customer information.
- Use permitted canned responses.

### Customer

- Submit a new support ticket.
- Access only their own authorized tickets.
- View customer-visible conversation messages.
- Reply to their tickets.
- Upload permitted attachments.
- Cannot access internal notes, other customers' tickets or business analytics.

All permissions must be enforced by the backend, not just hidden in the frontend.

---

## 5. Core Product Features

### 5.1 Authentication and Workspace Management

- Business registration.
- Owner login.
- Secure session management.
- Forgot-password workflow.
- Password reset.
- Workspace creation.
- Team invitation and membership management.
- Role-based access control.

### 5.2 Ticket Management

- Create and manage support tickets.
- Generate unique ticket references.
- View tickets in a centralized inbox.
- Filter and search tickets.
- Assign tickets to support agents.
- Update ticket status.
- Change ticket priority.
- Track ticket creation and modification history.

### 5.3 Ticket Statuses

ResolveX will use four primary ticket statuses:

| Status | Meaning |
|---|---|
| Open | Newly created or reopened ticket |
| In Progress | An agent is actively handling the issue |
| Waiting for Customer | The business needs additional customer information |
| Resolved | The issue has been resolved |

Proposed status transitions:

- Open → In Progress / Resolved
- In Progress → Waiting for Customer / Resolved / Open
- Waiting for Customer → In Progress / Resolved
- Resolved → Open

Additional business rules:

- A customer reply to a ticket waiting for the customer automatically moves it to In Progress.
- A customer reply to a resolved ticket reopens it as Open.
- Internal notes never change ticket status.
- Status changes are recorded in the audit history.

### 5.4 Ticket Priorities

Four priority levels:

- Low
- Medium
- High
- Urgent

New tickets use Medium priority by default unless an authorized user changes it.

### 5.5 Customer Communication

- Customer-visible ticket replies.
- Private internal notes.
- Conversation history.
- Attachment support.
- Email notifications.
- Secure customer ticket tracking.

Internal notes must never be exposed through customer-facing APIs or interfaces.

### 5.6 Public Customer Support Portal

Each business receives a branded public support portal.

Customers can:

- View business support information.
- Submit support requests.
- Provide contact information.
- Describe their issues.
- Attach supporting files.
- Access secure ticket tracking.

### 5.7 Dashboard and Reporting

Business owners can monitor:

- Total tickets.
- Open tickets.
- In-progress tickets.
- Resolved tickets.
- Urgent tickets.
- Overdue tickets.
- Unassigned tickets.
- Average first-response time.
- Average resolution time.
- Created versus resolved ticket trends.
- Team workload.

Dashboard figures must be calculated from actual application data. Demonstration data must be clearly identified as sample data.

### 5.8 Customer Management

- View customer records.
- Search and filter customers.
- View customer contact information.
- Review customer ticket history.
- Access relevant customer support activity.

### 5.9 Team Management

- Invite team members.
- Manage agent accounts.
- Assign roles.
- Activate or deactivate members.
- View team information.
- Monitor workload.

### 5.10 Notification Center

The initial notification system includes:

- New ticket notifications.
- Ticket assignment notifications.
- Customer reply notifications.
- Agent reply notifications.
- Ticket resolution notifications.
- Ticket reopening notifications.
- SLA warning and breach notifications.

Email delivery failures must not prevent ticket creation or message storage.

### 5.11 SLA and Escalation

Businesses can configure service-level expectations for different ticket priorities.

Proposed initial SLA examples:

| Priority | First Response | Resolution |
|---|---:|---:|
| Low | 24 hours | 72 hours |
| Medium | 8 hours | 24 hours |
| High | 2 hours | 8 hours |
| Urgent | 30 minutes | 4 hours |

These are proposed defaults, not final universal policies.

SLA calculations must account for business timezone and configured working hours.

The exact pause, resume and reopening measurement policies will be finalized before implementing SLA functionality.

### 5.12 Canned Responses

Authorized agents can use predefined responses to answer common customer questions more efficiently.

Owners can manage reusable response templates.

---

## 6. Application Screens

ResolveX will contain 18 primary screens.

### Authentication and Registration

1. Owner / Agent Login
2. Business Registration
3. Forgot Password

### Internal Business Workspace

4. Business Dashboard
5. Agent Dashboard
6. Ticket Inbox
7. Ticket Details and Agent Conversation
8. Create Ticket
12. Customer Management
13. Team Management
14. Reports and Analytics
15. Notification Center
16. SLA and Escalation Settings
17. Canned Responses
18. Workspace Settings

### Customer-Facing Workspace

9. Public Business Support Portal
10. Customer Ticket Submission
11. Customer Ticket Tracking and Conversation

All 18 screens will be implemented as part of one connected React application, with appropriate layouts and role-based access.

---

## 7. Important Business Rules

### 7.1 Multi-Tenancy

ResolveX must support multiple independent business workspaces.

- Every business-owned record must belong to a workspace.
- Authenticated workspace identity must be derived from the server-side session.
- Clients must never be trusted to supply authoritative workspace identity.
- Database queries must enforce workspace isolation.
- Background jobs, notifications, reports and real-time events must respect workspace boundaries.

### 7.2 Ticket Ownership

- Every ticket belongs to exactly one workspace.
- Tickets may be assigned to authorized agents within that workspace.
- Assignment changes must be recorded.
- Unauthorized users cannot access or modify tickets.

### 7.3 Customer Access Security

- Customers access tickets using secure, high-entropy access tokens.
- Store token hashes rather than raw tokens.
- Ticket reference numbers alone must never authorize access.
- Access must support expiry and revocation.
- Customer access must be restricted to the corresponding ticket.
- Rate limiting and secure token handling are required.

The exact access-token lifetime and recovery policy remain to be finalized.

### 7.4 Audit History

Important actions must be recorded, including:

- Ticket creation.
- Ticket assignment.
- Status changes.
- Priority changes.
- Customer replies.
- Agent replies.
- Internal notes.
- Resolution and reopening.
- SLA pause and resume.
- Team and workspace setting changes.

---

## 8. Non-Functional Requirements

### 8.1 Security

- Secure session-based authentication.
- Argon2id password hashing.
- Role-based and resource-level authorization.
- CSRF and origin validation.
- Zod-based request validation.
- Protection against cross-site scripting.
- Rate limiting.
- Secure file upload validation.
- HTTPS and secure cookies.
- Environment-based secret management.
- Safe error responses without stack traces or sensitive information.
- Workspace isolation across all application operations.

### 8.2 Performance

Initial performance targets:

- Common API operations: p95 under 500 ms under an agreed normal-load test.
- Typical ticket inbox loading: approximately 2 seconds or less.
- Real-time updates: approximately 2 seconds or less under normal conditions.

These targets must be measured and validated during testing.

### 8.3 Responsiveness

The application must support:

- Desktop.
- Laptop.
- Tablet.
- Mobile.

All screens must maintain usable layouts across supported screen sizes.

### 8.4 Accessibility

Target: WCAG 2.2 AA.

Requirements include:

- Keyboard accessibility.
- Clear focus indicators.
- Accessible form labels.
- Appropriate color contrast.
- Meaningful error messages.
- Accessible interactive controls.

### 8.5 Reliability

- Failed email delivery must not roll back successful ticket or message operations.
- Transient notification failures should support safe retries.
- Important operations must avoid duplicate processing.
- Errors must be logged without exposing sensitive information.

---

## 9. MVP Scope

The first release will focus on the essential functionality needed to demonstrate a complete customer support workflow.

### P0 — MVP Features

1. Authentication and workspace management.
2. Ticket management.
3. Agent workspace.
4. Customer communication.
5. Public customer support portal.
6. Dashboard and reporting.
7. Customer and team management.

### P1 — Future Enhancements

- In-app notifications.
- Advanced SLA management.
- Escalation workflows.
- Canned responses.
- Knowledge base.
- Customer satisfaction surveys.
- Advanced ticket filters.

### P2 — Advanced Enhancements

- WhatsApp integration.
- AI-assisted ticket categorization.
- AI-generated response suggestions.
- Support automation.
- CRM and e-commerce integrations.
- Multi-channel inbox.
- Advanced analytics.

### P3 — Outside Initial Product Scope

- Native mobile applications.
- Voice and video support.
- AI chatbot.
- Payment processing.
- Enterprise automation builder.
- Extension marketplace.

---

## 10. Acceptance Criteria

The following conditions define important MVP completion expectations.

| ID | Acceptance Criteria |
|---|---|
| AC-01 | A business owner can register and create a workspace. |
| AC-02 | Owners can securely invite team members. |
| AC-03 | Role-based permissions are enforced by the backend. |
| AC-04 | Customers can submit tickets through a public portal. |
| AC-05 | Customers can securely access only their own tickets. |
| AC-06 | Agents can view and manage authorized tickets. |
| AC-07 | Customers and agents can exchange messages. |
| AC-08 | Internal notes remain private. |
| AC-09 | Ticket status and priority changes work according to business rules. |
| AC-10 | Important ticket operations are recorded in audit history. |
| AC-11 | Workspace data remains isolated. |
| AC-12 | Customer access tokens support expiry and revocation. |
| AC-13 | Email failures do not undo successful ticket operations. |
| AC-14 | SLA calculations respect configured timezone and working hours. |
| AC-15 | Real-time updates respect authentication and workspace authorization. |

---

## 11. Approved Technology Direction

The following technology stack has been formally approved.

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
- Zod for validation.
- Socket.IO for real-time updates.
- Recharts for charts and analytics.
- Vitest for unit and integration testing.
- Playwright for end-to-end testing.
- Secure session-based authentication.

### Design Implementation

The 18 Google Stitch HTML/CSS exports will serve as the visual and frontend implementation reference.

They will be progressively converted into:

- React components.
- TypeScript-based screens.
- Reusable layouts.
- Shared UI components.
- Tailwind CSS styling.
- Functional application workflows.

The original Stitch exports must be preserved unchanged as reference material.

---

## 12. Product Success Criteria

ResolveX MVP will be considered functionally successful when:

1. All three user roles can perform their permitted workflows.
2. Businesses can manage tickets through a centralized workspace.
3. Customers can submit and securely track support requests.
4. Agents can communicate with customers and resolve issues.
5. Owners can monitor support operations.
6. Workspace isolation and access controls pass security tests.
7. All 18 primary screens are implemented and connected.
8. Core workflows pass automated and manual testing.
9. The interface works across supported screen sizes.

---

## 13. Open Product Decisions

The following policies require final decisions before their respective implementations:

1. Exact ticket reopening and resolution measurement rules.
2. Agent reassignment restrictions and notification behavior.
3. SLA pause and resume behavior.
4. User notification preferences.
5. Customer satisfaction survey scope.
6. Agent performance reporting scope.
7. Customer access-token expiry and recovery policy.

These decisions must be documented before the affected features are implemented.

---

## 14. Product Development Principle

ResolveX must be developed as a real, functional, secure and maintainable full-stack application.

The project must prioritize:

- Real functionality over decorative mockups.
- Consistent UI/UX across all screens.
- Reusable React components.
- Secure multi-tenant architecture.
- Clear separation of frontend and backend responsibilities.
- Proper validation and error handling.
- Meaningful automated testing.
- Controlled, documented implementation phases.

**Final Product Goal:**

Build a professional customer support and issue resolution platform that demonstrates strong full-stack engineering, thoughtful product design and real-world problem-solving capabilities.
