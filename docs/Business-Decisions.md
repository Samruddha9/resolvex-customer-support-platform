# ResolveX — Business Decisions

**Document Type:** Business & Product Decision Record  
**Project:** ResolveX — Customer Support & Issue Resolution Platform  
**Status:** Approved Decisions  
**Decision Owner:** Project Owner  
**Last Updated:** 26 December 2026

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

## 8. Implementation Priorities

The following priorities reflect the project owner's approved direction:

1. Security and data protection.
2. Strict multi-tenant workspace isolation.
3. Reliable authentication and session management.
4. Maintainable and modular architecture.
5. Practical user experience.
6. Automated testing and quality assurance.
7. Avoiding unnecessary infrastructure and complexity.

---

## 9. Collaboration Guidelines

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

## 10. Decision Change Management

These decisions represent the approved direction of ResolveX as of the date recorded above.

They are not permanent technical limitations. They may evolve when genuine business or technical requirements justify a change.

However, any proposed change must:

1. Explain the reason for the change.
2. Identify its impact on existing functionality and architecture.
3. Explain any migration or compatibility requirements.
4. Receive explicit approval from the project owner.
5. Be reflected in the relevant project documentation.

---

## 11. Final Statement

ResolveX is being developed as a practical, secure and maintainable customer support platform for small and medium-sized businesses.

The decisions documented here represent the project owner's direction for building the product with a strong balance of usability, security, maintainability and realistic development scope.

**Product decisions should guide implementation, not the other way around.**

---

**Document maintained by:** ResolveX Project Owner  
**Document status:** Approved