# 1. Product Requirements Document and MVP Scope

Status: **Approved by the Product Owner (Phase 0)** · Updated 2026-12-22 for the Phase 1A decisions and for the
combined **Alpha milestone (Phase 1D)**, see 1.11 · Updated 2026-12-25 with v0.4.0 (1.14)
· v0.5.0 combines account security and privacy (1.15) with Smarter Kanban (1.17).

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
- **FR-AUTH-02** Sign in / sign out with secure cookie session; "sign out of all sessions". *The list of sessions and signing out everywhere: v0.5.0, see 1.15.*
- **FR-AUTH-03** Sessions expire after 14 days idle and 30 days absolute (configurable).
- **FR-AUTH-04** Rate limiting on sign-in, registration and password recovery (per IP and per account).
- **FR-AUTH-05** Change password (requires current password; revokes other sessions). *v0.5.0.*
- **FR-AUTH-06** Password recovery by single-use, time-limited link sent by email; if the instance has no
  email configured, an administrator can generate a reset link from the command line. *v0.5.0.*
- **FR-AUTH-07** Profile: display name, avatar colour/initials, preferred locale and time zone. *v0.5.0.*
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
- **FR-PRV-01** Export a workspace as JSON (plus attachments as a ZIP) — owner/admin. *Built for v0.4.0, see 1.14.*
- **FR-PRV-02** Delete my account (with handling of sole-owner workspaces); anonymise authored content. *v0.5.0.*
- **FR-PRV-03** Configurable retention: purge archived items and activity older than N days (off by default). *v0.5.0, per workspace.*
- **FR-PRV-04** Security log of sign-ins, password changes and role changes (visible to the user / instance admin). *v0.5.0.*
- **FR-PRV-05** Documented backup and restore of database and attachment volume. *Backups since v0.1.0, restoring in v0.5.0.*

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

Organisations above workspaces · SSO and magic links, and signing in with an outside account · native apps, PWA, offline editing · calendar and
timeline views (calendar view added in v0.2.0, see 1.12; timeline, automation, custom fields and templates added in v0.3.0, see 1.13) · import from other tools · public REST API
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

## 1.12 Productivity and Insights (Phase 1E, v0.2.0 Alpha): scope added and delivered

Phase 1E delivers iteration I8 and expands it. Calendar view moves from the exclusions (1.8) into the product.
Decisions: ADR-0022. Evidence: `docs/reports/phase-1e-completion-report.md`.

| Requirement | v0.2.0 scope |
|---|---|
| FR-PRD-02 (expanded) — Global search | One search box and Ctrl/Cmd+K across every workspace the person belongs to: workspaces, boards, card titles and descriptions with highlighted matches. Built-in PostgreSQL full-text search with an index; only boards the person can open are searched (RLS + visibility). |
| FR-PRD-01 (expanded) — Board filters | Keyword, members, unassigned, only mine, labels, priority, due state (overdue, today, this week, upcoming, none) and open/completed; combinable; kept in the URL; removable chips, match count, *no matches* state and *Clear all*. |
| FR-PRD-04 — My work | Open cards assigned to me across workspaces, grouped overdue / due today / upcoming / no date; find, priority filter, sort, show completed. |
| FR-PRD-03 (expanded) — Board insights | Live counts: totals, open/completed/overdue, per list, per due state, per person (incl. unassigned), per label and per priority; a row filters the board. |
| New: FR-PRD-05 — Command palette | Ctrl/Cmd+K: go to Home, My work, workspaces, members, boards and cards; board commands (filters, insights, activity, select, switch view); create a card in a list or a board from the typed text; theme. Keyboard operable. |
| New: FR-PRD-06 — Table view | Cards as rows (title, list, people, labels, priority, start, due, checklist, status), column sorting, quick edits of list, priority, due date and completion. |
| New: FR-PRD-07 — Calendar view | Month and week; cards on their start and due days; drag to reschedule; unscheduled tray. |
| New: FR-CRD-14 — Priority | Urgent, High, Medium, Low, No priority; on tiles, details, filters, sorting, table, calendar and insights. Existing cards default to No priority. Changes are recorded in the card history. |
| New: FR-PRD-08 — Sorting | Manual (stored order), priority, due date, created, last change, title. Sorting is view-only and never rewrites stored positions; dragging is paused while sorted. |
| New: FR-PRD-09 — Personal home page | Counts (assigned, overdue, due today, due this week), coming up, recent changes by others on my cards, recently viewed and starred boards, open cards per workspace; welcome form when there are no workspaces. |
| FR-CRD-12 (expanded) — Board activity feed | Board-wide history with filters (cards, moves, members, labels, dates, comments, attachments, checklists, lists, archive) and *Load more*. List events are recorded from v0.2.0; nothing earlier is invented. |
| New: FR-PRD-10 — Saved filters | Personal per board: save, apply, rename, delete, choose one preferred filter that opens by default. |
| New: FR-PRD-11 — Bulk changes | Select cards (board or table), then move, assign/unassign, add/remove label, set priority or due date, complete/reopen, archive/restore; every card checked, all or nothing, Undo. |

Not included in v0.2.0: automation, AI, Arabic translation, PWA/offline, Docker, external integrations, search
in comments and attachments, timeline view.

## 1.13 Expanded v0.3.0 Alpha: scope added and delivered

The Product Owner combined the Phase 1E work (v0.2.0, never published separately) with a larger feature set into
one **v0.3.0 Alpha** milestone and **temporarily paused the previously agreed roadmap, including the MCP server
milestone** (see the roadmap, 6.5). Timeline, automation, custom fields and templates move from the exclusions
(1.8) and the post-MVP tiers (1.9) into the product. Decisions: ADR-0023 to ADR-0026. Evidence:
`docs/reports/v0.3.0-alpha-completion-report.md`. Trello screenshots were used only as functional references;
the look stays Kanban Craft's own.

| Requirement | v0.3.0 scope |
|---|---|
| New: FR-FLD-01 — Custom fields | Per board: text, long text, number, date, checkbox, dropdown with coloured options, link. Create, rename, reorder, remove (removal asks for confirmation and says how many cards hold a value), defaults for new cards, *show on card front*. Values in card details, table columns, filters, sorting, search, templates and automation. Changes are recorded in the card history. |
| New: FR-TPL-01 — Templates | Save a card or a whole board as a template; create a card or a board from one. Gallery by category, personal or shared with the workspace; edit, duplicate, delete (author or workspace admin). Keeps description, labels, priority, custom fields and checklists; assignments, dates and attachments are copied only when chosen and only where the person has the rights. Ten original starter templates (software development, Scrum, bug tracking, project management, marketing, personal productivity, card templates). |
| New: FR-VIEW-01 — Complete board views | Board, Table, Calendar, **Timeline** (day/week/month, grouped by list or member, drag to reschedule with edit rights), **Dashboard** (interactive charts for status, priorities, deadlines, workloads, labels, custom fields and checklist completion; a chart bar filters the board) and **Map** (cards with a place name or coordinates as pins; filters apply; a pin opens its card). All views update live. |
| New: FR-MAP-01 — Map provider | The map draws pins on a built-in neutral background with no external calls. An administrator may configure a tile server (`TC_MAP_TILES`); only tile images are fetched and no card data is ever sent to it. Addresses are not geocoded by an outside service. |
| New: FR-AUT-01 — Automation | Rules (on events), scheduled (daily/weekly/monthly at a local time in a time zone), due-date (before/after due), card buttons and board buttons, suggestions from repeated manual work, a run report and an activity feed that names the automation. Visual builder: trigger → conditions (AND/OR groups) → actions → review and switch on. Edit, duplicate, enable/disable, delete, test (dry run) and run now. Contextual shortcuts in the card and list menus. |
| FR-AUT-02 — Automation triggers | Card created (in a list), list created, card moved (to/from a list), member added/removed, label added/removed, priority changed, custom field changed, checklist completed, due date set, card completed/reopened, comment added (optionally with text), schedule, due date, button. |
| FR-AUT-03 — Automation actions | Create card (optionally from a card template, which also gives recurring tasks), copy, move, rename, append to description, archive, assign/unassign, add/remove label, set priority, set custom field, set/clear dates, add checklist, check all items, complete/reopen, comment, notify, sort list, send a board summary report. Safe variables only: `{card.title}`, `{card.list}`, `{board.name}`, `{date}`, `{member.name}`, `{trigger.member}`. **No scripts or shell commands are ever run.** |
| FR-AUT-04 — Automation safety | Durable PostgreSQL job queue with a small in-process scheduler; time zones; missed runs older than 24 h are recorded as missed instead of run late; retries with back-off (3 attempts); duplicate prevention by unique job keys; loops stop at depth 5; limits per run (cards), per board (100 automations) and per hour (runs). Runs act with the author's current permissions (a button: the presser's) inside the workspace's RLS context; an author who lost edit rights has the automation switched off. |
| New: FR-EXT-01 — Kanban Craft Extensions | A catalogue of built-in, versioned extensions with manifests (permissions, surfaces, settings): enhanced calendar, time tracking and estimates, dependencies and blockers, repeating tasks, voting, WIP limits, dashboard widgets, calendar export (.ics). Board managers turn them on per board with settings; workspace owners/admins can block one for the workspace. Core features never depend on an extension switch. No third-party executable code and no public marketplace. |
| New: FR-WS-05 — Workspace theming | Logo or icon, brand and accent colours, navigation style, header and sidebar styling, default board background; live preview, save and reset. Brand colours must keep readable contrast. Board backgrounds and personal accessibility preferences are preserved. |
| New: FR-ACC-05 — App themes | Kanban Classic, Ocean, Forest, Slate and Aurora, each with Light, Dark and System appearance; one central set of colour tokens, live previews, saved per person, applied immediately. Workspace branding only overrides the designated accent tokens and never the personal theme, light/dark choice or contrast. |

Not included in v0.3.0 (the MCP server and personal access tokens followed in Phase 1G, see the roadmap, 6.5; the rest is
kept on the roadmap, not implemented): the MCP server milestone, I9 account security and
privacy, I10 MVP hardening, AI features, Arabic translation, PWA/offline, Docker images, external integrations,
public API tokens and webhooks, import, email notifications, geocoding of addresses, third-party extensions.

## 1.14 v0.4.0 Alpha scope

See ADR-0027 through ADR-0033 and the [release notes](../releases/v0.4.0-alpha.md).

| Requirement | v0.4.0 scope |
|---|---|
| New: FR-INT-01 — AI assistants (MCP) | `POST /mcp` with tools for boards, lists, cards, checklists, dates, comments, labels, people and card buttons. They follow the same rules as the web app and never exceed the rights of the person. No access to the database or to files of the computer. |
| New: FR-INT-02 — Access tokens | Personal, with chosen permissions, workspaces and end date; shown once, stored as a hash, revocable at once. |
| New: FR-INT-03 — Clients | Claude Code and Codex with a token; Claude Desktop with an extension (tried by the PO); ChatGPT with OAuth sign-in through OpenAI's Secure MCP Tunnel (**not yet tried with a real ChatGPT account**). |
| FR-CRD-06 to 09, 13 (expanded) — Card details | Two columns, two tabs on small screens; checklist items with a person and a deadline, also in My work and the calendar; *Add* in the header; start times; one date and time picker; copying a link to a card. |
| FR-LST-03, FR-CRD-03 (expanded) | Move one card to another board; add several cards from lines of text. |
| FR-WS-05 (expanded) | Ten logo templates in the colours of the workspace; pictures are made to fit. |
| FR-PRV-01 — Workspace export | ZIP (data and uploaded files) or JSON, for owners and admins, with format version, manifest, counts and SHA-256 checksums. Runs in the background, is kept for an hour for the person who asked, and is recorded. A portable copy of one workspace, not a backup of the installation; there is no import. |
| New: FR-HLP-01 — Help Center | Guide inside the app with categories, full-text search, links to single articles, numbered pictures of sample data, copy buttons, and Help beside complex screens. Works without internet and before signing in. |

## 1.15 v0.5.0 Alpha scope

**Implemented — release candidate.** Not published yet. See ADR-0034 to ADR-0036, the
[combined release notes](../releases/v0.5.0-alpha.md).

| Requirement | v0.5.0 scope |
|---|---|
| FR-AUTH-02 (completed) — Sessions | List of the own sessions with browser, system and last use; end one, all others, or everything. An open page of an ended session closes at once. No network addresses, no places. |
| FR-AUTH-05 — Change password | Needs the current password, ends the other sessions, keeps this one. Access tokens and connected apps stay unless the person chooses otherwise. |
| FR-AUTH-06 — Recovery | Link of 256 random bits, stored as a hash, once, 30 minutes; a new one cancels the old. By email with an optional SMTP server; otherwise the administrator makes it on the command line. Neutral answers, limits per address and per account. |
| FR-AUTH-07 — Profile | Display name, avatar colour and initials, format of dates and numbers, time zone. Stored times never change; days without a time stay the same day. |
| FR-PRV-02 — Delete the account | Shows first what will happen. Shared content stays as from "Former member"; the only owner of a shared workspace and the last administrator hand over first; workspaces of one person go with the account. Typed text is never rewritten, and the page says so. |
| FR-PRV-03 — Retention | Per workspace, owners and admins: archived items after 7 to 3650 days, activity after 30 to 3650. Off by default, preview, first run after at least 24 hours, small steps, recorded. |
| FR-PRV-04 — Security log | For the person their own events, for the instance administrator all, without names of workspaces they aren't in. Kept 180 days, adjustable from 30 to 3650. |
| FR-PRV-05 (completed) — Restore | Verified backups with checksums; a rehearsal beside the data; going back with a safety backup, a swap at the end, and the old data kept. Deleted accounts are deleted again. Rehearsed in the quality check. |
| New: FR-ADM-01 — Administrator commands | `reset-link`, `make-admin`, `retention`, `check-data`, `check-config` on the computer Kanban Craft runs on. Nothing of it is reachable over the network. |

## 1.16 What is still open for the MVP

Compared with 1.6 and 1.7, on 2026-12-28. Releases as in the [roadmap](06-implementation-roadmap.md#release-sequence).

| Open | Requirement | Planned |
|---|---|---|
| Email for invitations and notifications | FR-WS-02, FR-COL-04 (optional parts) | After the MVP unless the PO decides otherwise |
| Conflict warning for small card fields such as labels and dates | FR-COL-03 (part) | After the MVP unless the PO decides otherwise |
| Reordering checklist items | FR-CRD-09 (part) | Not scheduled |
| Container image, installation guide for servers, HTTPS | 1.2 O1, 1.7 | v0.9.0 |
| Full benchmark, accessibility and security review, other browsers and real phones | 1.7 | v0.9.0 |

## 1.17 v0.5.0 Alpha scope — Smarter Kanban

**Implemented — release candidate.** Not published yet. See ADR-0037 to ADR-0039, the
[combined release notes](../releases/v0.5.0-alpha.md).

The rule for all of it: Kanban Craft stays a simple board. Nothing here is mandatory, adds a page to the navigation, or shows on a card
that doesn't use it.

| Requirement | v0.5.0 scope |
|---|---|
| FR-CRD-09, FR-COL-04 (expanded) — Checklist follow-up | Notices for assignments, reminders and overdue items, once each, with one switch. An item can become a card and stays as a link to it. |
| FR-AUT-02 (expanded) — Triggers | Checklist item assigned, ticked or overdue; checklist completed. |
| New: FR-CRD-15 — Card relationships | Related and duplicate cards across boards of a workspace, with preview. Dependencies refuse circles, tell people when they can continue, and show on the Timeline when switched on. |
| FR-PRD-02 (expanded) — Search | Also in comments, names of attached files and checklist items, always within what the person may see. |
| FR-PRD-01 (expanded) — Filters | Blocked, blocking, related, duplicate, linked and unlinked cards. Saved filters can be shared with a board. |
| FR-TPL-01 (completed) — Templates | A board becomes a template in the app: structure, structure and cards, or chosen parts. Preview before use. Copies of cards take chosen parts along. |
| New: FR-PRV-06 — Workspace import | Exports from v0.4.0 on become a new workspace, after checks and a preview. No accounts, access or invitations come from a file; automations come in turned off. All or nothing. |
| New: FR-PRV-07 — CSV import | Rows become cards after choosing what the columns are. Never changes existing cards, asks when a date is ambiguous, lists what needs a look. |

## 1.18 v0.7.0 Alpha scope — Crafty across boards and workspaces

**Published.** Answers across boards were not tested with a real AI account. See [ADR-0046](../adr/0046-crafty-across-boards-and-workspaces.md), the
[release notes](../releases/v0.7.0-alpha.md) and the [acceptance sheet](../testing/crafty-across-acceptance.md).

The rule for all of it: Kanban Craft counts, the AI explains. Everything useful on Home works without AI, and across boards nothing can be changed.

| Requirement | v0.7.0 scope |
|---|---|
| New: FR-AI-01 — Crafty on Home and My work | A question box, questions to start with, and the conversation beside the page. Nothing is sent before a person asks. |
| New: FR-AI-02 — Scope | Everything, workspaces, boards, only mine, due date, priority, blocked. Visible, changeable, never stored. Another scope is another conversation. |
| New: FR-AI-03 — Sources | Cards, checklist items, boards and workspaces in an answer are links the server vouches for, with the way back to the conversation. |
| New: FR-AI-04 — Permissions across workspaces | The intersection of membership, board roles, private boards, scope and the workspaces allowed for the provider; looked at again with every question, during an answer and on return. |
| New: FR-PRD-12 — How projects are doing | A state per board from fixed rules, with its reasons. No scores. |
| New: FR-PRD-13 — Reports to copy | Nine reports without AI, with the days and boards they cover. |
| Left out | Changes across boards, scheduled briefings, saved conversations, more providers. See the [roadmap](06-implementation-roadmap.md#release-sequence). |
