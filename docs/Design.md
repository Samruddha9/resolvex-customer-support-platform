# ResolveX — Design System and UI Guidelines

**Document:** Design.md  
**Version:** 1.0  
**Status:** Approved  
**Design Reference:** Google Stitch — ResolveX Design System

---

## 1. Design Overview

ResolveX is a modern Customer Support and Issue Resolution Platform designed for small and medium-sized businesses.

The visual direction is **Corporate / Modern**: professional, clean, structured, approachable and easy to use.

The interface is designed for:
- Business owners managing support operations.
- Support agents handling customer tickets.
- Customers submitting and tracking support requests.

The design prioritizes clarity, consistency, accessibility and efficient daily operations.

### Design Principles

1. **Clarity:** Information should be easy to understand and locate.
2. **Consistency:** All screens should use shared design patterns.
3. **Simplicity:** Avoid unnecessary visual decoration.
4. **Accessibility:** Interfaces should be usable by people with different accessibility needs.
5. **Responsiveness:** Screens should adapt to desktop, tablet and mobile.
6. **Efficiency:** Users should be able to complete common tasks quickly.

---

## 2. Brand Identity

| Property | Approved Specification |
|---|---|
| Product name | ResolveX |
| Tagline | Customer support. Under control. |
| Visual direction | Corporate / Modern |
| Default theme | Light |
| Primary font | Inter |
| Icon style | Lucide outline icons |
| Primary brand color | #2563EB |
| Deep navy | #10243A |

### Logo Concept

The proposed logo combines a conversation bubble with a resolution checkmark.

The wordmark uses the name ResolveX.

The logo should communicate communication, reliability and issue resolution.

---

## 3. Color System

All application screens must follow the approved color palette.

### Brand Colors

| Token | Color |
|---|---|
| Primary | #2563EB |
| Primary hover | #1D4ED8 |
| Primary navy | #10243A |
| Soft blue | #60A5FA |
| Pale blue | #DBEAFE |
| On primary | #FFFFFF |

### Neutral Colors

| Token | Color |
|---|---|
| Page background | #F8FAFC |
| Card background | #FFFFFF |
| Primary text | #0F172A |
| Secondary text | #64748B |
| Border | #E2E8F0 |
| Strong border | #CBD5E1 |
| Subtle surface | #F1F5F9 |

### Ticket Status Colors

| Status | Main color | Background | Text |
|---|---|---|---|
| Open | #2563EB | #DBEAFE | #1E40AF |
| In Progress | #7C3AED | #EDE9FE | #5B21B6 |
| Waiting for Customer | #D97706 | #FEF3C7 | #92400E |
| Resolved | #16A34A | #DCFCE7 | #166534 |

### Priority Colors

| Priority | Color |
|---|---|
| Urgent | #DC2626 |
| Urgent background | #FEE2E2 |
| Urgent text | #991B1B |

### Internal Note Colors

| Token | Color |
|---|---|
| Background | #FFFBEB |
| Border | #FDE68A |
| Text | #78350F |

**Color usage rules:**
- Status and priority must always have readable text labels.
- Never communicate ticket status through color alone.
- Maintain sufficient text and background contrast.
- Use primary blue for important actions and interactive states.
- Use deep navy for the main internal application sidebar.

---

## 4. Typography

**Inter** is the exclusive application typeface.

| Style | Size | Weight | Line height |
|---|---:|---:|---:|
| Page heading | 28px | 600 | 36px |
| Mobile page heading | 24px | 600 | 32px |
| Section heading | 20px | 600 | 28px |
| Card heading | 16px | 600 | 24px |
| Body large | 16px | 400 | 24px |
| Body medium | 14px | 400 | 20px |
| Body medium emphasis | 14px | 500 | 20px |
| Label | 14px | 600 | 20px |
| Support text | 13px | 400 | 18px |
| Small support text | 12px | 500 | 16px |

### Typography Rules

- Use consistent Inter typography across all screens.
- Maintain a clear heading hierarchy.
- Use `tabular-nums` for ticket IDs, timestamps, numerical metrics and table figures.
- Avoid unnecessary font variations.
- Use sentence case for headings, labels and buttons.

---

## 5. Icons

ResolveX uses Lucide-style outline icons.

Requirements:
- Consistent outline icon appearance.
- Standard 24 × 24 viewBox.
- Current color inherited through `currentColor`.
- Consistent stroke width and rounded line styling.
- No Material Symbols.
- No mixing unrelated icon styles.
- No emojis as application interface icons.

Use the approved Lucide icon library consistently in React components. If an exported icon is represented as inline SVG, convert or reuse it consistently with the selected implementation.

---

## 6. Layout and Spacing

### Internal Application Layout

The owner and agent workspace follows a desktop-first layout.

| Element | Specification |
|---|---|
| Desktop design target | 1440px |
| Sidebar width | 256px |
| Top navigation height | 64px |
| Content grid | 12 columns |
| Sidebar background | #10243A |
| Main page background | #F8FAFC |

The sidebar is persistent on desktop, with the top navigation remaining sticky.

### Customer-Facing Layout

Screens 09–11 use a separate branded customer-facing layout.

Requirements:
- No internal application sidebar.
- Centered content.
- Clear business branding.
- Simple navigation.
- Trustworthy and accessible customer experience.

### Responsive Breakpoints

- Desktop: 1024px and above.
- Tablet: below 1024px.
- Mobile: below 768px.

On smaller screens:
- Sidebar collapses behind a menu toggle.
- Multi-column layouts stack vertically.
- Tables adapt into scannable card lists where appropriate.
- Forms remain usable.
- Buttons and controls remain accessible.
- Content must not overflow horizontally.

### Spacing Scale

All spacing follows a 4px foundation.

| Token | Value |
|---|---:|
| space-1 | 4px |
| space-2 | 8px |
| space-4 | 16px |
| space-6 | 24px |
| space-8 | 32px |
| space-12 | 48px |

Do not introduce arbitrary spacing values when an existing spacing token is suitable.

---

## 7. Elevation and Shapes

### Elevation

ResolveX uses a low-contrast elevation system.

- Cards use white backgrounds.
- Cards have 1px neutral borders.
- Shadows are minimal.
- Dropdowns, modals and floating popovers may use subtle shadows.
- Avoid heavy shadows, glassmorphism and backdrop blur.

Approved subtle shadow:

`0 1px 2px rgba(15, 23, 42, 0.04)`

### Border Radius

| Element | Radius |
|---|---:|
| Small elements | 4px |
| Buttons and form controls | 8px |
| Cards and tables | 12px |
| Large panels and modals | 16px |
| Avatars and status pills | 9999px |

Use consistent radii throughout the application.

---

## 8. Motion and Micro-interactions

Animations must be subtle and purposeful.

| Interaction | Duration | Timing |
|---|---:|---|
| Hover and state change | 120ms | ease-out |
| Surface entrance | 200ms | cubic-bezier(0.2, 0, 0, 1) |
| Surface exit | 150ms | cubic-bezier(0.3, 0, 1, 1) |

Requirements:
- Avoid unnecessary animations.
- Avoid looping or bouncing effects.
- Respect reduced-motion preferences.
- Keep interactions responsive and predictable.

---

## 9. Voice and Content Guidelines

ResolveX uses professional, direct, approachable and calm language.

### Writing Rules

- Use sentence case.
- Avoid unnecessary technical jargon.
- Keep labels concise.
- Use clear action-oriented wording.
- Avoid generic action labels when a specific label is possible.

Examples:

| Avoid | Preferred |
|---|---|
| Submit | Create ticket |
| OK | Save changes |
| Send | Send reply |
| Add | Invite agent |
| Done | Resolve ticket |

### Sample Data Consistency

Use consistent fictional sample data throughout the design references and demonstrations.

**Business:** Northstar Electronics

**Agents:**
- Shweta Singh
- Kritika Sharma
- Pavan Joshi

**Customers:**
- Yash Chaudhari
- Kapil Patil
- Rahul Mehta

**Ticket references:**
- RX-00248
- RX-00247
- RX-00246
- RX-00245
- RX-00244

Sample data must remain clearly identifiable as demonstration data and must not be presented as real customer information.

---

## 10. Component Design System

ResolveX must use reusable React components rather than implementing the same UI independently across multiple screens.

The exported Stitch component references include:

| Component | Reference variants |
|---|---|
| Badge | badge-numeric, badge-dot |
| Button | button-primary, button-icon, button-with-icon |
| Card | card-elevated, card-action, card-interactive, card-interactive-2 |
| Input Field | input-field-text, input-field-icon |
| Table | table-standard, table-interactive, table-selectable |

The original component sticker sheets are referenced under:

`@components/`

The corresponding exported HTML files must be inspected before implementation. Their markup and styles are visual references, not production React components.

### Required Shared Components

The React application should establish reusable components for:

- Buttons.
- Inputs and form fields.
- Select controls.
- Badges and status indicators.
- Cards.
- Tables.
- Avatars.
- Dropdowns.
- Modals and dialogs.
- Drawers.
- Tabs.
- Pagination.
- Tooltips.
- Toast notifications.
- Loading indicators.
- Empty states.
- Error states.
- Confirmation dialogs.

Components must support consistent styling, accessibility and reusable behavior.

---

## 11. The 18 Approved Screen Designs

The Google Stitch exports are the primary visual reference for the following screens:

1. Owner/Agent Login.
2. Business Registration.
3. Forgot Password.
4. Business Dashboard.
5. Agent Dashboard.
6. Ticket Inbox.
7. Ticket Details and Agent Conversation.
8. Create Ticket.
9. Public Business Support Portal.
10. Customer Ticket Submission.
11. Customer Ticket Tracking and Conversation.
12. Customer Management.
13. Team Management.
14. Reports and Analytics.
15. Notification Center.
16. SLA and Escalation Settings.
17. Canned Responses.
18. Workspace Settings.

### Screen Implementation Rules

- Preserve the approved visual direction.
- Reuse shared components.
- Maintain consistent spacing and typography.
- Preserve the intended information hierarchy.
- Implement functional interactions.
- Include loading, empty, error and success states.
- Ensure responsive behavior.
- Do not introduce unrelated redesigns without approval.

The original Stitch exports must remain unchanged as reference material.

---

## 12. HTML/CSS to React Conversion Guidelines

The exported HTML/CSS files will be used as the starting visual reference for frontend development.

Conversion requirements:

1. Inspect the original HTML and CSS before implementation.
2. Identify repeated patterns across screens.
3. Convert HTML markup into valid JSX/TSX.
4. Replace repeated structures with reusable React components.
5. Convert styles into Tailwind CSS utilities where appropriate.
6. Preserve important visual measurements, colors, typography and spacing.
7. Reuse available assets and icons appropriately.
8. Replace static demonstration interactions with real React state and application behavior.
9. Connect screens to backend APIs when their respective features are implemented.
10. Compare the React implementation with the original Stitch design.

Do not copy all exported markup into one oversized React component.

Do not modify the original exports to make implementation easier.

---

## 13. Accessibility Standards

The target is **WCAG 2.2 AA**.

Requirements:
- Sufficient text contrast.
- Keyboard-accessible navigation.
- Visible focus indicators.
- Proper form labels.
- Accessible validation messages.
- Semantic HTML.
- Meaningful accessible names for icon-only controls.
- Screen-reader-friendly status information.
- No color-only communication.
- Accessible modal and dropdown behavior.
- Respect reduced-motion settings.

Accessibility must be considered during implementation, not postponed until the end.

---

## 14. Responsive and Interaction Quality

Every screen must be reviewed across desktop, tablet and mobile.

Important interaction states include:

- Default.
- Hover.
- Focus.
- Active.
- Disabled.
- Loading.
- Empty.
- Error.
- Success.

Data-heavy screens must remain usable on smaller displays.

Forms must provide clear validation feedback and preserve understandable navigation.

---

## 15. Design Change Management

The approved visual direction and design foundation are frozen.

Any proposed design change must:
1. Identify the reason for the change.
2. Explain which screens or components are affected.
3. Describe the visual or usability impact.
4. Receive explicit user approval before implementation.

The original Stitch exports remain the reference unless a change is approved.

---

## 16. Final Design Objective

The final ResolveX application must provide a cohesive, polished and professional user experience.

All 18 screens should feel like parts of one connected product, rather than separate templates.

The implementation must combine:
- Consistent visual identity.
- Reusable UI components.
- Responsive layouts.
- Accessible interactions.
- Functional application workflows.
- The approved React and Tailwind technology stack.

**Design objective:** Deliver a modern, reliable and professional customer support interface that is visually consistent and practical for everyday business operations.
