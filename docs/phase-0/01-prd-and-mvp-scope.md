# 1. Product Requirements Document and MVP Scope

Status: **Approved by the Product Owner (Phase 0)** · Updated 2026-12-22 for the Phase 1A decisions and for the
combined **Alpha milestone (Phase 1D)**, see 1.11

## 1.1 Product summary

**Kanban Craft** is a free, MIT-licensed, self-hostable visual project management tool for **small teams**.
It organises work as boards of lists and cards, updates live for everyone on a board, and is engineered to feel
instant on modest hardware and mid-range phones.

**Product principles**

1. **Fast is a feature.** Every interaction has a performance budget (see document 5).
2. **Small to run.** One application container plus PostgreSQL is a complete installation. No paid services.
3. **Private by default.** No telemetry, no external calls unless an administrator configures them.
4. **Calm, original interface.** Our own design language (document 4); no imitation of any other product.
5. **Grow without rewrites.** Clear module boundaries so API, automation and optional AI can be added later.

> Name: **Kanban Craft** is the public product name, adopted for the v0.1.0 Alpha in place of the earlier
> development name, which contained a third-party trademark (risk R8, ADR-0021). Kanban Craft is an independent
> project; product names in the comparison below belong to their owners.

## 1.2 Strategic objectives (MVP)

| # | Objective | How we will know (measured after MVP, not yet validated) |
|---|---|---|
| O1 | A small team can self-host in minutes | Fresh install to first board in ≤ 10 minutes following the guide (native today; Docker Compose added in MVP hardening) |
| O2 | It feels instant | Performance targets in document 5 met on the reference environment |
| O3 | Live collaboration is trustworthy | No lost updates in concurrency test suite; other users see changes ≤ 250 ms p95 |
| O4 | Workspaces are isolated | 100 % pass of cross-workspace isolation tests on every build |
| O5 | Works well on phones | All MVP journeys pass Playwright on mobile viewports and touch drag-and-drop |
| O6 | Ready for Arabic later | Pseudo-RTL smoke test passes; no physical left/right styling in code |

## 1.3 Competitive landscape (summary)

Facts below reflect general public knowledge at planning time and must be re-verified before any public
comparison.

| Product | Type | What we learn | Our angle |
|---|---|---|---|
| Trello | Commercial SaaS Kanban | Simplicity of boards/lists/cards sets user expectations | Self-hostable, free, faster on low-end devices, original UI |
| Wekan | Open-source, self-hosted | Proves demand for self-hosted Kanban; heavier stack | Lighter footprint, modern UX, real-time with low resources |
| Kanboard | Open-source, minimalist | Very light to run; dated, less real-time feel | Modern interactions + live sync with similar lightness |
| Planka | Open-source, self-hosted Kanban | Close in spirit; check current licence terms | MIT licence, Rust backend efficiency, strong mobile |
| Focalboard | Open-source (Mattermost origin) | Standalone edition's maintenance status is uncertain | Focused, actively designed product |
| Taiga / Plane | Open-source agile/project suites | Broader scope, more complex | Deliberately smaller scope for small teams |
| GitHub Projects, Notion boards | Boards inside larger platforms | Boards as a feature, not the product | Dedicated, faster, self-hosted |

## 1.4 Personas and Jobs to Be Done

| Persona | Context | Jobs to be done |
|---|---|---|
| **Team lead** (primary) | Runs a 3–15 person team; plans weekly work | "When priorities change, I want to rearrange work in seconds so the team always sees the current plan." |
| **Contributor** | Works mostly from laptop, sometimes phone | "When I'm assigned something, I want to see what's expected, update progress and ask questions in one place." |
| **Self-hosting admin** | Technical team member or freelancer running the server | "When I install a tool for my team, I want it to be cheap, safe, easy to back up and upgrade." |
| **Occasional viewer** | Stakeholder or client | "When I check in, I want to understand status at a glance without editing anything." |

## 1.5 Roles and permissions

Workspaces are the collaboration, authorisation and data-isolation boundary. A user may belong to many workspaces.

**Workspace roles**

| Capability | Owner | Admin | Member | Viewer |
|---|:-:|:-:|:-:|:-:|
| Edit workspace name/description | ✓ | ✓ | | |
| Archive / restore workspace | ✓ | | | |
| Invite / remove members, change roles | ✓ | ✓ (not owners) | | |
| Create boards | ✓ | ✓ | ✓ | |
| See workspace-visible boards | ✓ | ✓ | ✓ | ✓ |
| Export workspace data | ✓ | ✓ | | |
| Delete boards (from archive) | ✓ | ✓ | board admin only | |

**Board access**

- Visibility is **Workspace** (all workspace members can see; members and above can edit) or **Private**
  (only explicit board members).
- Board roles: **Board admin** (settings, membership, archive), **Editor** (lists, cards, comments),
  **Viewer** (read-only, cannot comment).
- The board creator becomes board admin. Workspace owners/admins can always manage any board, including private
  ones, for recovery purposes (shown in the UI).
- Each workspace always has at least one owner.

## 1.6 Functional requirements (MVP)

IDs are referenced by the roadmap (document 6).

### Accounts and authentication
- **FR-AUTH-01** Register with email, display name, password (min 10 chars, checked against a bundled list of common passwords).
- **FR-AUTH-02** Sign in / sign out with secure cookie session; "sign out of all sessions".
- **FR-AUTH-03** Sessions expire after 14 days idle and 30 days absolute (configurable).
- **FR-AUTH-04** Rate limiting on sign-in, registration and password recovery (per IP and per account).
- **FR-AUTH-05** Change password (requires current password; revokes other sessions).
- **FR-AUTH-06** Password recovery by single-use, time-limited link sent by email; if the instance has no
  email configured, an administrator can generate a reset link from the command line.
- **FR-AUTH-07** Profile: display name, avatar colour/initials, preferred locale and time zone.
- **FR-AUTH-08** The first registered user becomes **instance administrator** through a concurrency-safe one-time initialisation. Afterwards registration is **invite-only by default**; the administrator can enable open registration (decision D1).

### Workspaces
- **FR-WS-01** Create, edit, archive and restore workspaces.
- **FR-WS-02** Invite by email address; invitation produces a single-use link (emailed if email is configured, always copyable).
- **FR-WS-03** Manage members and roles; leave workspace; owner transfer.
- **FR-WS-04** Workspace switcher showing all workspaces the user belongs to.

### Boards
- **FR-BRD-01** Create, rename, describe, archive, restore and delete (only from archive, with typed confirmation).
- **FR-BRD-02** Board membership and roles; visibility Workspace or Private.
- **FR-BRD-03** Customisation: background from a curated palette of colours and generated gradients; star/favourite.
- **FR-BRD-04** Board search within a workspace (by title) and board list sorted by recent activity.

### Lists
- **FR-LST-01** Create, rename, archive and restore lists.
- **FR-LST-02** Reorder lists by drag and drop (pointer, touch, keyboard).

### Cards
- **FR-CRD-01** Create a card quickly at the bottom or top of a list (title only).
- **FR-CRD-02** Edit title and Markdown description (safe subset rendered; no raw HTML).
- **FR-CRD-03** Move cards within and between lists by drag and drop (pointer, touch, keyboard) and by a "Move to…" dialog.
- **FR-CRD-04** Duplicate a card (choose which parts: checklists, labels, assignees, attachments not copied by default).
- **FR-CRD-05** Archive and restore cards; view archived items per board.
- **FR-CRD-06** Labels: board-level label set (name optional, colour from accessible palette); apply/remove on cards.
- **FR-CRD-07** Assign/unassign board members.
- **FR-CRD-08** Due date (date or date+time, in user's time zone) with "complete" toggle; overdue and due-soon states.
- **FR-CRD-09** Checklists: multiple per card; add, edit, reorder, check items; progress on card tile.
- **FR-CRD-10** Comments: add, edit own, delete own (admins can delete any); Markdown subset; @mention board members.
- **FR-CRD-11** Attachments: upload, download, delete; configurable per-file and per-workspace limits.
- **FR-CRD-12** Activity history per card and per board (who did what, when).

### Collaboration
- **FR-COL-01** Real-time updates for everyone viewing a board (cards, lists, comments, membership).
- **FR-COL-02** Optimistic updates: changes appear immediately; failures roll back with a clear message and retry.
- **FR-COL-03** Concurrent edit safeguards: editing a field that changed meanwhile shows a conflict prompt rather than silently overwriting.
- **FR-COL-04** In-app notifications for: assigned to a card, @mentioned, comment on a card you are assigned to,
  card due within 24 h (assignees), invited to a workspace. Optional email for the same when email is configured (off by default per user).

### Productivity
- **FR-PRD-01** Board filter: by text, label, assignee, due state (overdue, due this week, no date), "my cards".
- **FR-PRD-02** Workspace search across card titles and descriptions the user can access.
- **FR-PRD-03** Board summary panel: cards per list, overdue count, due this week, cards per assignee, checklist completion.
- **FR-PRD-04** "My work" view: cards assigned to me across workspaces, grouped by due state.

### Privacy and administration
- **FR-PRV-01** Export a workspace as JSON (plus attachments as a ZIP) — owner/admin.
- **FR-PRV-02** Delete my account (with handling of sole-owner workspaces); anonymise authored content.
- **FR-PRV-03** Configurable retention: purge archived items and activity older than N days (off by default).
- **FR-PRV-04** Security log of sign-ins, password changes and role changes (visible to the user / instance admin).
- **FR-PRV-05** Documented backup and restore of database and attachment volume.

## 1.7 Non-functional requirements

| Area | Requirement |
|---|---|
| Performance | Budgets and targets in document 5; enforced in CI where measurable |
| Accessibility | Target WCAG 2.2 AA for MVP journeys; full keyboard operation incl. drag-and-drop |
| Responsiveness | 320 px phones to large desktops; touch-friendly targets ≥ 44 px |
| Browsers | Last 2 versions of Chrome, Edge, Firefox, Safari (desktop and iOS/Android) |
| Localisation | English only at MVP; all strings externalised; RTL-ready layout; locale-aware dates/numbers |
| Security | Document 5; GDPR-aligned privacy by design (no compliance claims) |
| Operability | Health endpoints, structured logs, single image, migrations on start, backup scripts |
| Cost | Runs with free/open-source software only; no mandatory external service |

## 1.8 Explicit exclusions from the MVP

Organisations above workspaces · SSO/OAuth/magic links · native apps, PWA, offline editing · calendar and
timeline views · automation · custom fields · board templates · import from other tools · public REST API
tokens and webhooks · AI features · email digests · public/shareable boards · S3 storage driver (abstraction
only) · Arabic translation (architecture ready only) · multi-instance horizontal scaling · formal compliance
certification.

## 1.9 Release tiers

| MVP (this plan) | Post-MVP (v1.x candidates) | Strategic (later) |
|---|---|---|
| Everything in 1.6 | Arabic + RTL release · board templates · calendar view · custom fields · import (CSV/JSON) · public API tokens + webhooks · S3-compatible storage · email digests · PWA | Automation rules · timeline view · optional AI assistance (BYO key, opt-in) · organisations & SSO · plugins · offline-first · horizontal scaling |

## 1.10 Assumptions

- A1 Teams are small (≤ 50 members per workspace, ≤ 3,000 open cards per board) for MVP sizing.
- A2 Self-hosters can run PostgreSQL 16+ (native install today; Docker/Podman images planned for MVP hardening).
- A3 Email (SMTP) may be unavailable; all MVP flows have a no-email fallback.
- A4 One application instance per installation is sufficient for MVP.

## 1.11 Alpha milestone (Phase 1D): scope added and delivered

The Product Owner combined roadmap iterations I4–I7 with richer list actions into one **Alpha** milestone,
delivered after Phase 1C. Requirements above that it covers, and the expanded functionality it adds:

| Requirement | Alpha scope |
|---|---|
| FR-CRD-07 (expanded) | Assign and unassign **several** people per card; only people who can open the board are offered or accepted; assignments are removed automatically when someone loses access. Avatars on card tiles and in card details. |
| FR-CRD-06 (expanded) | Board labels: searchable picker, create/rename/recolour/delete, reusable on every card of the board, multiple per card; 20 accessible colours, colour name always announced, optional patterns for colour-blind mode. |
| FR-CRD-08 (expanded) | Start date, due date (date + time), completion toggle, reminder (none, at due time, 5/15 min, 1/2 h, 1/2 days before); overdue / due soon / done shown with colour **and** text. |
| FR-CRD-09 | Several checklists per card; add, edit, check, delete items; progress bar and tile badge; hide checked items. |
| FR-CRD-11 (expanded) | Local file uploads (limits per file and per workspace), downloads, image previews, web links, removal. |
| FR-CRD-02 (expanded) | **Rich-text** description editor: headings, bold, italic, underline, lists, links, code blocks, images (from the card's attachments), undo/redo. Stored as safe Markdown text; existing descriptions are kept unchanged; no raw HTML is ever rendered. |
| FR-CRD-10 (expanded) | Rich-text comments with @mentions and one level of replies; authors edit their own; authors and board managers delete. Viewers read but cannot comment. |
| FR-CRD-12 | Persistent card activity (who and when): creation, renames, description edits, moves (also between boards), copies, assignments, labels, dates, checklists, comments, attachments, archiving, restoring. Recorded from the Alpha onwards; **no history is invented for existing cards.** |
| FR-COL-01/02 | Live updates over WebSockets for card and list changes, drag and drop, assignments, labels, comments and every card detail, between accounts and between tabs; automatic reconnection with a full refresh; access re-checked when permissions change; optimistic changes reconciled with the server. |
| FR-COL-03 | Card title and description, list name and board settings: a save based on an outdated version is refused, the latest version is loaded and the person's text is kept with a message. Small pickers and toggles (labels, members, dates, checklist items) are last-write-wins (ADR-0020). |
| FR-COL-04 (Alpha subset) | In-app notifications (bell with unread count, mark read): assigned to a card, @mentioned, reply to your comment, activity on cards or lists you **watch**, due-date reminders. Workspace-invitation and email notifications are not part of the Alpha. |
| New: FR-LST-03 | List menu: add card, rename, copy list with its cards, move list to another board in the same workspace (reordering within a board stays drag and drop / keyboard), move all cards to another list, sort by title / newest / oldest / due date, pin to the start, watch, archive list, archive all cards. Moves and copies between boards check edit rights on both boards, keep labels (matched or recreated), and keep only assignees who can open the destination. |
| New: FR-CRD-13 | Watch / unwatch a card; a single "Add to card" menu (Members, Labels, Dates, Checklist, Attachment) and indicator badges on tiles (dates, checklist progress, comments, attachments, description, watching, assignees, labels). |

Still out of scope for the Alpha: **automation** (explicitly excluded), board filters/search across cards and
summaries (I8), account security and privacy features (I9), email notifications, board-level activity feed.
