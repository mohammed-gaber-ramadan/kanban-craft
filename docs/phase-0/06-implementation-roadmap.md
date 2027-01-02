# 6. Prioritised Implementation Roadmap

Status: **Approved (Phase 0)** · I0 + I1 delivered as **Phase 1A**, I2 as **Phase 1B**, I3 as **Phase 1C**, and
I4 + I5 + I6 + I7 (plus list actions) combined into the **Alpha milestone, Phase 1D** (see 6.5) · Where we are and what
comes next: [release sequence](#release-sequence) and [recommended next steps](#recommended-next-steps) · No calendar commitments: sizes are relative
(S ≈ a few days of focused work, M ≈ about a week, L ≈ more than a week) and will be re-estimated after
Iteration 1 provides real velocity data.

## 6.1 Sequence overview

```mermaid
flowchart LR
  I0[I0 Foundation] --> I1[I1 Vertical slice]
  I1 --> I2[I2 Board essentials]
  I1 --> I3[I3 Members & isolation]
  I2 --> I4[I4 Real-time & concurrency]
  I3 --> I4
  I4 --> I5[I5 Card details]
  I5 --> I6[I6 Comments, activity, notifications]
  I5 --> I7[I7 Attachments]
  I6 --> I8[I8 Search, filters, summaries]
  I7 --> I8
  I8 --> I9[I9 Account security & privacy]
  I9 --> I10[I10 MVP hardening & release candidate]
```

Each iteration ends with a working, demonstrable build and a short PO review.

## 6.2 Iterations

### I0 — Foundation (M)
Repository skeleton (Cargo workspace, `web/`, `scripts/`), local CI script, a native PostgreSQL 16 cluster for
development (no Docker), first migration (roles, extensions), `/healthz` and `/readyz`, SPA shell with design
tokens, i18n setup, logical-property lint rule, shadcn/ui initialised with our theme.

- **AC0.1** `scripts/ci.ps1` runs format, lint, tests and builds successfully on a clean checkout.
- **AC0.2** `scripts\setup-db.ps1` then `scripts\start.ps1` start PostgreSQL and the native server on Windows; `/readyz` returns 200 after migrations. (Docker Compose moves to I10, subject to approval.)
- **AC0.3** The SPA shell renders in light and dark themes, and in the pseudo-RTL locale without layout breakage.

### I1 — Vertical slice (L) — *the first usable increment*
FR-AUTH-01/02/03/04 (basic), FR-WS-01 (create), FR-BRD-01 (create), FR-LST-01 (create), FR-CRD-01, FR-CRD-03
(drag between lists), persistence. RLS on all tables created so far.

```gherkin
Scenario: First usable increment
  Given I have registered with a valid email and password
  When I sign in
  And I create a workspace named "Studio"
  And I create a board named "Launch"
  And I add the lists "To do", "Doing" and "Done"
  And I add the cards "Brief" and "Draft" to "To do"
  And I drag "Draft" from "To do" to "Doing"
  Then "Draft" appears in "Doing" immediately
  When I refresh the page
  Then I am still signed in
  And "Draft" is in "Doing" and "Brief" is in "To do", in the same order
```

- **AC1.2** Drag-and-drop works with mouse, touch (mobile viewport) and keyboard.
- **AC1.3** Sign-in is rate limited; wrong credentials give a uniform error.
- **AC1.4** A second user cannot read the first user's workspace, board, lists or cards (API and RLS tests).
- **AC1.5** Board load uses ≤ 5 queries (asserted in tests); bundle budget check in place.

### I2 — Board essentials (M)
FR-LST-01/02 (rename, archive, reorder), FR-CRD-02 (title + description), FR-CRD-05 (archive/restore),
FR-CRD-04 (duplicate), FR-BRD-01/03/04 (edit, archive, delete, backgrounds, star, board search),
FR-WS-01 (edit, archive), FR-WS-04 (switcher).

- **AC2.1** Lists reorder by drag on all inputs; order persists after refresh.
- **AC2.2** Archive shows Undo for 6 s; archived items are restorable from the archive view.
- **AC2.3** Deleting a board requires it to be archived first and typing its name.

### I3 — Members, permissions and isolation hardening (M)
FR-WS-02/03, FR-BRD-02, FR-AUTH-08, role matrix enforcement, private boards, isolation test matrix covering
all endpoints, RLS "no context ⇒ no rows" test.

- **AC3.1** Each role in the matrix (document 1) can do exactly what the matrix allows — tested per action.
- **AC3.2** An invitation link works once, expires, and can be revoked; works without email configured.
- **AC3.3** Private boards are invisible (404) to workspace members who are not board members.

### I4 — Real-time and concurrency (L)
FR-COL-01/02/03, WebSocket hub, per-board sequence, reconnect replay, optimistic reconciliation, conflict
prompt, light presence.

- **AC4.1** Two browsers on the same board see each other's card moves and edits without refresh.
- **AC4.2** After a 30 s network drop, the client catches up without a full reload (or refetches if too far behind).
- **AC4.3** Simultaneous edits of the same card title produce a conflict prompt; no silent overwrite.
- **AC4.4** A failed optimistic move rolls back and shows a retry toast.

### I5 — Card details (M)
FR-CRD-06/07/08/09: labels, assignees, due dates, checklists; card tile badges.

- **AC5.1** Labels, assignees, due date and checklist progress appear on the tile and update live.
- **AC5.2** Due dates display in the user's time zone; overdue/due-soon states use colour **and** text.

### I6 — Comments, activity and notifications (M)
FR-CRD-10/12, FR-COL-04, background job runner, optional SMTP.

- **AC6.1** @mentions notify the mentioned member in-app in real time.
- **AC6.2** Card and board activity show who did what and when, paginated.
- **AC6.3** Due-within-24 h notifications are generated once per card per due date.

### I7 — Attachments (M)
FR-CRD-11, `BlobStore` local driver, quotas, validation, configurable storage path.

- **AC7.1** Upload, download and delete work for permitted roles; others get 404.
- **AC7.2** Files over the limit are rejected before being fully stored; quota is enforced per workspace.
- **AC7.3** HTML/SVG uploads are never rendered inline; filenames with path characters are stored safely.

### I8 — Search, filters and summaries (M)
FR-PRD-01/02/03/04, command palette.

- **AC8.1** Board filters combine (label + assignee + due state) and are reflected in the URL.
- **AC8.2** Workspace search returns only cards the user may access; median response ≤ 100 ms on Medium dataset (to be measured).
- **AC8.3** Summary panel numbers match the board contents in tests.

### I9 — Account security and privacy (M)
FR-AUTH-05/06/07, sessions list + revoke, sign out everywhere (rest of FR-AUTH-02), FR-PRV-02..04, admin CLI, tested
restore (rest of FR-PRV-05), retention jobs. **Included in v0.5.0 Alpha** (PRD 1.15). Workspace export (FR-PRV-01) moved forward into v0.4.0; making backups
exists since v0.1.0.

- **AC9.1** Password change revokes other sessions; recovery link is single-use and expires in 30 minutes. *Met; tested against the API and in the browser.*
- **AC9.2** *Delivered early in v0.4.0:* workspace export produces JSON + attachments ZIP that a test rebuilds and compares.
- **AC9.3** Backup and restore guide is executed in CI on a seeded instance and data matches. *Met in the local quality check; the job on GitHub
  runs for the first time when the changes are pushed.*

### I10 — MVP hardening and release candidate (M)
Docker image and Docker Compose (subject to Product Owner approval), full benchmark run and results published, accessibility audit, cross-browser E2E, self-hosting guide, upgrade
test from an earlier build, security review against ASVS L1 checklist, trademark review item raised.

- **AC10.1** All MVP acceptance criteria pass; benchmark results recorded with "met / not met" per target.
- **AC10.2** No critical/high vulnerabilities open; no axe violations on MVP screens.
- **AC10.3** A new user can self-host following the guide in ≤ 10 minutes (timed walkthrough).

## 6.3 Risk register

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | Rust compile times slow iteration | Medium | Medium | Split crates, `sqlx` offline mode, fast linker (lld), incremental builds, keep `tc-core` I/O-free |
| R2 | RLS adds complexity or slows queries | Medium | High | Simple equality policies, transaction-scoped context helper used everywhere, `EXPLAIN` tests, isolation matrix |
| R3 | Touch drag-and-drop feels poor on phones | Medium | High | Build and test on real devices in I1; long-press tuning; lane-per-screen phone layout |
| R4 | Real-time consistency bugs | Medium | High | Server-authoritative design, per-board sequence, replay/refetch fallback, two-client E2E tests |
| R5 | Position keys grow long | Low | Low | Rebalancing under advisory lock; property tests |
| R6 | Malicious attachments | Medium | High | Validation, nosniff, attachment disposition, no inline SVG/HTML, limits; optional virus-scan hook later |
| R7 | Scope creep delays MVP | High | High | Frozen MVP list (document 1); changes only via PO decision |
| R8 | Third-party trademark in the development name | — | — | **Closed**: renamed to Kanban Craft before the public v0.1.0 Alpha (ADR-0021) |
| R9 | Knowledge concentrated in one implementation agent | Medium | Medium | ADRs, tests as specification, short docs per module |
| R10 | Self-hosters without email | High | Low | Copyable invite links, admin CLI password reset |
| R11 | Docker Desktop licence terms for larger organisations | Low | Low | Document Podman / Docker Engine on Linux as free alternatives |
| R12 | Bundle size creep (Radix, i18n, Markdown) | Medium | Medium | size-limit budgets, route splitting, lazy card-detail and Markdown code |
| R13 | Arabic later forces refactor | Low | Medium | Logical-property lint, externalised strings, pseudo-RTL tests from I0 |
| R14 | Per-board sequence becomes a write hotspot | Low | Medium | Acceptable for small teams; measure in I4; alternative sequencing design documented |
| R15 | Performance targets prove unrealistic | Medium | Medium | Measure early (I1, I4); adjust targets with PO using evidence rather than assumptions |

## 6.4 Dependencies and prerequisites for Phase 1

- Local tools (all free): Rust stable toolchain, Node.js LTS, PostgreSQL 16+, Git. Docker is not needed until MVP hardening.
- Local Git repository inside `app/` (no remote) — decision D5, done in Phase 1A.
- PO availability for a short review at the end of each iteration.

## 6.5 Progress and the combined Alpha milestone

| Phase | Iterations | State |
|---|---|---|
| 1A | I0 Foundation, I1 Vertical slice | Accepted |
| 1B | I2 Board essentials | Accepted |
| 1C | I3 Members, permissions, isolation + quality launchers | Accepted |
| **1D — Alpha** | **I4 Real-time, I5 Card details, I6 Comments/activity/notifications, I7 Attachments, list actions** | Accepted with remediation |
| **v0.1.0 Alpha** | Remediation (assignments released when leaving a private board or losing admin rights; two-session drag and reconnection verified) and the first Windows package | Approved |
| **v0.1.0 Alpha — public preparation** | Rename to Kanban Craft, public README with screenshots of sample data, rebuilt package | Published by the PO |
| **1E — v0.2.0 Alpha** | **I8 Search, filters, summaries** expanded: global search, command palette, filters with saved filters, sorting, priorities, table and calendar views, My work, home page, board insights, board activity feed, bulk changes | Delivered; not published separately (folded into v0.3.0) |
| **Expanded v0.3.0 Alpha** | Phase 1E plus custom fields, templates, timeline/dashboard/map views, automation, Kanban Craft Extensions, workspace theming and five app themes | Published |
| **Card Details V2** | Responsive card, checklist items with a person and a deadline | **Accepted** with deferred UX improvements and outstanding manual acceptance verification, both moved into 1G. Included in v0.4.0 Alpha |
| **1G — Advanced MCP, productivity and UX** | MCP server, access tokens, Developer integrations, start times, one date and time picker, Add content at the top, checklist items in My work and the calendar, moving a card to another board, adding several cards | Included in v0.4.0 Alpha |
| **1G follow-ups** (PO requests, 2026-12-25) | **Add** in the card's header; workspace logo templates; Claude Desktop extension | Included in v0.4.0 Alpha. The extension was tried in Claude Desktop |
| **v0.4.0 additions** (PO requests, 2026-12-25) | ChatGPT through OpenAI's Secure MCP Tunnel, with OAuth sign-in; workspace data export (from I9); Help Center | Included in v0.4.0 Alpha. ChatGPT has been tested with a stand-in |
| **v0.5.0 Alpha — Smarter Kanban** | Account security, privacy, backup and restore, checklist notices, card relationships, search, templates, and workspace and CSV import | Combined public release |
| **v0.6.0 Alpha (combined)** (PO requests, 2026-12-28 / 2026-12-29) | External AI assistant parity (86 MCP tools + human approvals + import handoffs), Crafty (the assistant on boards, with a personal ChatGPT plan or the admin-managed Organization Claude), backups from the app, and a steadier Timeline with links, custom repeats and time against an estimate | [v0.6.0 Alpha release notes](https://github.com/mohammed-gaber-ramadan/kanban-craft/releases/tag/v0.6.0-alpha) |
| **v0.7.0 Alpha — Crafty across boards and workspaces** (PO request, 2027-01-01) | Crafty on Home and My work, read-only: scopes, sources, project health by rules, reports to copy | Published. Live AI checks are open. [Release notes](https://github.com/mohammed-gaber-ramadan/kanban-craft/releases/tag/v0.7.0-alpha) |
| **v0.9.0 Beta** | I10 MVP hardening and deployment readiness | Not started |
| **v1.0.0** | Stable MVP | Not started |

### Release sequence

The [v0.7.0 Alpha release](https://github.com/mohammed-gaber-ramadan/kanban-craft/releases/tag/v0.7.0-alpha) is the latest. Later milestones are proposals, with scope and timing subject to Product Owner review.

| Release | What it brings | State |
|---|---|---|
| **v0.4.0 Alpha** | MCP integrations (Claude Code, Codex, Claude Desktop, ChatGPT), card improvements (Card Details V2, start times, one date picker, moving cards to other boards, several cards at once), workspace export, Help Center | Published |
| **v0.5.0 Alpha — Smarter Kanban** | Account security, privacy, backup and restore, checklist notices, card relationships, search, templates, and workspace and CSV import | Combined public release |
| **v0.6.0 Alpha — AI assistants and Crafty (combined)** | Assistant parity through MCP (86 tools); personal ChatGPT plan; admin-managed Organization Claude API provider (starts disabled) | Published |
| **v0.6.1 Alpha** | Keyboard focus fix and release verification | Published |
| **v0.7.0 Alpha — Crafty across boards and workspaces** | Read-only cross-board and cross-workspace briefings on Home and My work, personal briefings, project intelligence, context selection and source references | Published. [Release notes](../releases/v0.7.0-alpha.md), [acceptance sheet](../testing/crafty-across-acceptance.md). Live provider verification remains open |
| **v0.7.1 Alpha** | Product Owner feedback, reliability and UX refinements | Proposed |
| **v0.8.0 Alpha** | Cross-board AI actions, editable execution plans, approvals and undo | Proposed for separate approval after read-only validation |
| **v0.8.1 Alpha** | Additional AI providers and local Ollama integration | Proposed for separate approval |
| **Flexible project management** | *Proposal.* Optional child cards, milestones and approvals | **On hold** (PO, 2026-12-28) |
| **v0.9.0 Beta** | MVP hardening and deployment readiness: container image and compose file (if approved), sharing over HTTPS, full benchmark, accessibility and security review, code signing if approved (I10) | Not started |
| **v1.0.0** | The stable MVP: every MVP requirement met or knowingly dropped by the PO | Not started |

### Recommended next steps

1. **Finish the live Crafty pilot.** In an approved test workspace, verify a read, a proposed card or checklist change, confirmation, and cancellation through Organization Claude. Verify that confirmation applies the intended change once and cancellation leaves the data intact. Check that a restricted user cannot read or change inaccessible cards. Exercise an eligible personal ChatGPT plan separately and record the results. Physical phones, Safari, Firefox, a screen reader and live SMTP remain open acceptance checks.
2. **Validate reading across boards.** v0.7.0 was built and tested with stand-ins. Run the 20 prompts of the [acceptance sheet](../testing/crafty-across-acceptance.md#live-checks-to-do) live, in the same pilot. Use v0.7.1 for what comes out of it. Consider changes across boards (v0.8.0) only after that.

### AI follow-ups

v0.6.0 Alpha shipped assistant tool parity, approval and import handoffs, board-level Crafty, in-app backup scheduling and restore, and Timeline improvements. Parts 3 to 5 and hosted AI are deferred proposals.

The [release notes](https://github.com/mohammed-gaber-ramadan/kanban-craft/releases/tag/v0.6.0-alpha) record Windows startup, the 17-check upgrade from v0.5.0 Alpha, and the scope of the live Organization Claude check.

| Part | Proposal | To settle first |
|---|---|---|
| **2. Organization Claude (API)** | Admin-configured Claude Console Developer API key for Crafty | Shipped in v0.6.0 Alpha. Live answers were verified in an allowed workspace. Live actions are still to be verified |
| **3. Personal API keys & more providers** | Personal keys, OpenAI API, DeepSeek, Qwen | Deferred. Needs budgets, data-routing rules, and explicit billing design |
| **4. Ollama** | Models on the server Kanban Craft runs on, or in the private network | Deferred. Needs model selection, allowlists, and concurrency controls |
| **5. The full agent** | Plans, previews that can be edited, changes carried out after approval, safe undo, reports, with every supported provider | Deferred. Builds on the approvals from Part 1 |
| **Crafty across boards** | Add Crafty to Home and My work so people can ask questions across the workspaces and boards they can access | Reading: published in v0.7.0, not yet tested with a real AI account. Changing across boards: proposed for v0.8.0, after reading is validated |
| **B2B hosted AI** | Kanban Craft-owned Console credentials, tenant-level metering and limits, and paid AI plans with included allowances | Deferred follow-up. Subscriptions, pricing, billing, and customer onboarding stay outside v0.6.0 Alpha; future margins must not rely on pilot subscriber credits |

**After the MVP** (not scheduled, each needs its own decision):

### AI assistant capabilities and import follow-up

The product goal is for authorized AI assistants to handle the same work available to a person using the website, subject to the user's permissions. Part 1 of v0.6.0 closed most gaps; the [MCP tool catalog](../guides/mcp-tools.md) lists the supported operations.

Workspace imports in v0.5.0 create a new workspace and leave imported automations disabled for review. A future merge into an existing workspace requires conflict handling, permission mapping, preview and explicit confirmation. Review the remaining import limitations in the workspace import guide before planning that work.

- Imported people are represented as names and assignments must be restored manually. JSON exports do not contain attachment files.
- CSV import creates cards, supports UTF-8 files up to 20 MB and 5,000 rows, and does not accept XLSX or files from other applications.
- Templates support up to 500 cards. Search does not index attachment contents. Checklist notifications do not include email.
- Verification remains for real phones, Safari, Firefox, a screen reader, real SMTP delivery, real ChatGPT and other AI clients. The Windows package is unsigned. Scheduled backups shipped in v0.6.0 Alpha. Built-in backup encryption and two-factor authentication remain future work.

- *Advanced work management:* importing files of other tools; search in the contents of attached files; public API webhooks.
- *Reach:* email notifications, Arabic with right-to-left layout, installable app and offline use, S3 storage.
- *Larger organisations:* organisations above workspaces, single sign-on, several server instances.

Alpha acceptance (replaces AC4–AC7 for this milestone; evidence in `docs/reports/phase-1d-completion-report.md`):

- **AC-A1 Assignments** Several eligible people per card; people without board access are refused (API, RLS)
  and removed automatically when they lose access; avatars on tiles and details.
- **AC-A2 Live sync** Two accounts and two tabs see card/list changes, drags, assignments, labels, comments and
  card details without refresh; reconnection refreshes; revoked access leaves the board; events contain no content.
- **AC-A3 Card details** "Add to card" menu with members, labels (searchable, editable, accessible colours),
  dates (start, due, complete, reminder), several checklists with progress, attachments (upload, download,
  preview, link, remove); indicators on tiles.
- **AC-A4 Rich text** Editor with headings, bold, italic, underline, lists, links, code, images, undo/redo;
  existing descriptions display unchanged; scripts, raw HTML and foreign images never render.
- **AC-A5 Comments and activity** Rich comments with @mentions and replies; edit/delete by permission;
  notifications for mentions, replies, assignments, watched items and reminders; activity history with who and
  when for every listed event; no invented history for existing cards.
- **AC-A6 List actions** Add, rename, copy with cards, move to another board, move all cards, sort (4 ways),
  pin, watch, archive list, archive all cards; cross-board moves and copies keep integrity and permissions.
- **AC-A7 Non-functional** All 15 quality gates pass; initial board JavaScript ≤ 170 KB gzip; no axe
  violations on the new screens; isolation tests cover every new table.

Deferred from I4–I7 to later iterations: conflict warnings for the small card fields (labels, dates, checklist
items are last-write-wins; titles and descriptions already warn, AC4.3), board-level activity feed and pagination (AC6.2 part), emailed notifications and a
background job runner (reminders are created on demand), `BlobStore` trait and the S3 driver, light presence.
**Automation remains out of scope.**

### Phase 1E — Productivity and Insights (v0.2.0 Alpha)

Replaces AC8.1–AC8.3 for this milestone (ADR-0022; evidence in `docs/reports/phase-1e-completion-report.md`):

- **AC-E1 Search** Global search and Ctrl/Cmd+K find boards and cards by title and description with highlights;
  people never see boards they cannot open (API tests for private boards, other workspaces and removed members).
  Measured: p50 4.9 ms / p95 7.2 ms on the Medium dataset (target AC8.2: median ≤ 100 ms).
- **AC-E2 Filters and sorting** Combinable filters in the URL with chips, counts, empty state and *Clear all*;
  saved personal filters with a preferred one per board; view-only sorting that never rewrites positions.
- **AC-E3 Views** Table and calendar views of the same filtered cards, lazily loaded, with quick edits and
  drag-to-reschedule; priorities everywhere, existing cards *No priority*.
- **AC-E4 Personal pages** Home page and My work across workspaces with only permitted cards.
- **AC-E5 Insights and activity** Insight numbers match the board (tests); board feed with filters and paging; no
  invented history.
- **AC-E6 Bulk changes** All or nothing, permission-checked for every card, Undo.
- **AC-E7 Non-functional** 15/15 quality gates; initial board JavaScript ≤ 170 KB gzip; no axe violations on new
  screens; new tables in the isolation tests; upgrade from v0.1.0 keeps all data.

### Expanded v0.3.0 Alpha

The PO paused the agreed roadmap (including the MCP server milestone) and combined Phase 1E with the features
below into one milestone. Every previously approved future feature stays on the roadmap and is **not**
part of v0.3.0: the MCP server (since built in Phase 1G), I9, I10, Arabic translation, PWA/offline, Docker images, public API tokens and
webhooks, import, email notifications, S3 storage, optional AI assistance, organisations and SSO. Decisions:
ADR-0023 (fields, templates, views), ADR-0024 (automation and jobs), ADR-0025 (extensions), ADR-0026 (themes and
branding). Evidence: `docs/reports/v0.3.0-alpha-completion-report.md`.

- **AC-V1 Custom fields** Seven types with create/edit/reorder/remove, defaults and card-front visibility; values
  in details, table, filters, sorting, search, templates and automation; removal needs confirmation; existing cards
  keep their data.
- **AC-V2 Templates** Card and board templates, gallery by category, personal or workspace-shared, edit/duplicate/
  delete, optional copying of assignments/dates/attachments limited by permissions; ten original starters;
  private templates never visible to others (tests).
- **AC-V3 Views** Board, Table, Calendar, Timeline, Dashboard and Map on the same filtered cards, all live; map
  sends no card data to outside services.
- **AC-V4 Automation** Rules, scheduled, due-date, card and board buttons, suggestions, reports and activity;
  visual builder; durable jobs with time zones, missed runs, retries, duplicate prevention, loop detection and
  limits; current permissions and tenant isolation enforced at execution (tests); no scripts or shell commands.
- **AC-V5 Extensions** Eight built-in versioned extensions with documented manifests, per-board switches and
  settings, workspace blocking; core features unaffected.
- **AC-V6 Themes** Five app themes × light/dark/system, workspace branding of accent tokens only, contrast
  checked (axe on every theme).
- **AC-V7 Non-functional** 15/15 quality gates; initial board JavaScript ≤ 170 KB gzip; new tables in the
  isolation tests; fresh install, upgrade from published v0.1.0 and from the local v0.2.0 schema keep all data.

### Card Details V2 — responsive card and advanced checklists

**Status** Included in v0.4.0 Alpha. See ADR-0027 and the [card details guide](../guides/card-details.md).

- Card panel in two columns on a computer and two tabs on tablets and phones; properties edited where they are shown.
- Checklist items with one person and one due date and time.
- Card buttons that say what they do and what happened.
- “+N more” for labels and members, an Add content menu, and foldable sections.

Items in My work and the calendar were added in Phase 1G. Other possible steps for checklist deadlines, none of them
started: notify the person who gets an item; reminders before the deadline; automation triggers for an assigned or
overdue item. Each needs its own approval.

### Phase 1G — Advanced MCP integration, productivity and UX

**Status** Included in v0.4.0 Alpha. See ADR-0028, ADR-0029, and the [MCP tool list](../guides/mcp-tools.md).

- **AC-G1 MCP** Claude Code, Codex and other clients work with cards, checklists, dates, comments and card buttons through
  `POST /mcp`, with 51 tools that use the same rules as the web app and never exceed the person's own rights.
- **AC-G2 Tokens** Personal access tokens with chosen permissions and an end date, shown once and stored as a hash.
- **AC-G3 Dates** Start times, UTC storage, display in the viewer's time zone; no time invented for old starts.
- **AC-G4 One picker** The app's own calendar and time picker in place of every browser-native date and time field.
- **AC-G5 Add content** At the top of the card on every screen size.
- **AC-G6 Productivity** Checklist items in My work, home and calendar; card links; one card to another board; several
  cards at once; more starter templates.

**Additional improvements in v0.4.0:**

- **Add** stands in the card's header before Watch, Actions and Close; the Content heading is gone
  (report). It replaces the place named in AC-G5.
- Ten logo templates for workspaces; larger pictures are fitted. Start and end dates stay on one line.
- ChatGPT through OpenAI's Secure MCP Tunnel with OAuth sign-in, ADR-0031, [guide](../guides/chatgpt.md),
  report. Tested with OpenAI's own tunnel program and a stand-in for ChatGPT;
  a real ChatGPT account is still to be tried by the PO.
- An extension for Claude Desktop, ADR-0030, [guide](../guides/claude-desktop.md),
  report. The PO tried it in Claude Desktop on 2026-12-25: works.

### v0.4.0 additions — workspace export and Help Center

**Status** Included in v0.4.0 Alpha. See ADR-0032 and ADR-0033.

- **AC-X1 Export** Owners and admins download a workspace as ZIP (data and files) or JSON, with version, manifest and
  checksums. Private boards stay with those who may export; other workspaces and secrets are never in it. ADR-0032,
  [guide](../guides/workspace-export.md).
- **AC-X2 Proof** A test rebuilds workspaces from the export alone and compares them with the database, also a large one.
- **AC-X3 Help Center** Searchable guide in the app for everything it does, with numbered pictures of sample data, links to
  single articles, copy buttons, and Help beside complex screens. Works without internet and before signing in. ADR-0033.
- **AC-X4 Right by test** Links, pictures and every name of a button or screen in the articles are compared with the app.

**Follow-up proposals.** None is started, and each needs its own approval:

- Custom fields through MCP.
- Mark changes made through an access token in the history.
- Turn all old day-only starts into exact times ([three choices](../guides/database-upgrades.md#old-start-dates)).
- Workspace rules for tokens, such as a longest lifetime or switching them off. Fits the Security & Privacy milestone.
- A read-only connection to a code host, to show the state of a linked pull request.

## 6.6 Backlog

The four items below were approved for implementation on 2026-12-24 and are **merged into GitHub `main`** at `d850ee8`
with [PR #1](https://github.com/mohammed-gaber-ramadan/kanban-craft/pull/1), together with the contrast fix for the
“Apply appearance” button and its browser test (local commits `d1fd324` and `c42c0f4`). All 46 browser tests passed in
the pull request’s CI. These fixes ship in v0.4.0 Alpha. The “Today” paragraphs describe
the app before the change.

Evidence, 2026-12-24: the full local suite passed 15 of 15 checks (133 Rust tests with 1 ignored, 126 web unit tests,
46 browser tests; initial board JavaScript 167.7 KB gzip). The 46 browser tests also passed on an `en_US.UTF-8`
database. The intermittent “Apply appearance” contrast failure did not appear in these runs; its accessibility
assertion is unchanged.

### Support non-C PostgreSQL collations

**Status** Merged into GitHub `main` (`d850ee8`); not in a release yet. Migration 9 makes the position column bytewise.
The failure was reproduced on `en_US.UTF-8` first. Tests: `crates/tc-store/tests/field_order.rs` (creation, reordering,
duplicates and upgrade on both collations) and `web/src/features/v3/fieldFormat.test.ts` (browser order, card badges). Reference:
PostgreSQL collation handoff.

Make fractional position keys sort bytewise across supported PostgreSQL database collations. Custom-field
ordering is the confirmed failure. Audit position comparisons and queries that allocate, read, or reorder keys.

**Today** The browser CI job uses the same `C` collation as the Windows installer, and all 37 browser tests passed
with that setup. The later successful rebuild confirms only that the app compiles. Support for other collations still
needs its own regression coverage. From reading the code (not yet reproduced): under an English collation the third and
later fields on a board can be saved with the same position key as the second, because `max(position)` returns the
wrong last key.

**Decisions (PO, 2026-12-24)**

- **Order** Sort custom fields by position key in bytewise order, then by immutable field ID ascending when two
  fields share a position. Apply this wherever custom fields are ordered, on the server and in the browser. Known
  places without the tie-breaker: the card template query and the field lists in card details, filters, the fields
  panel, the table and the dashboard.
- **Upgrades** Preserve existing field values.
- **Regression coverage** Use at least three custom fields with mixed-case position keys and one deliberately
  duplicated position.

**Acceptance criteria**

- PostgreSQL 16 with `C` and with `en_US.UTF-8` returns the same field order, including the tie-breaker and after
  fields are created and reordered.
- A new field goes last with its own position, and card badges follow the same order on both collations.
- Upgrading an existing database, including one with duplicate positions, preserves stored field values and position
  keys and yields consistent ordering.
- Each database’s configured collation and locale-aware sorting for user-facing text stay intact.

### Add clear tooltips to the board view switcher

**Status** Merged into GitHub `main` (`d850ee8`); not in a release yet. Tests: `web/e2e/refinements.spec.ts`
(“board views”), at 1440 and 700 px with a mouse and at 320, 390 and 820 px with touch.

Users should be able to identify each board view and understand what it does before switching. Today the selected view
shows its name; below very wide screens the other five show only an icon.

**Decisions (PO, 2026-12-24)**

- **Desktop** Keep the compact view switcher. Use the existing design-system Tooltip component for all six views, on
  hover and keyboard focus.
- **Touch layouts** Show visible labels for all six views: Board, Table, Calendar, Timeline, Dashboard, and Map. Let
  the controls wrap on narrow screens. Today the toolbar scrolls sideways on phones instead.

Suggested tooltip copy:

- Board — Organize cards in lists.
- Table — Review and edit cards in a grid.
- Calendar — See scheduled cards on a calendar.
- Timeline — See when work starts and ends.
- Dashboard — Review progress, deadlines, and workload.
- Map — See cards with saved locations on a map.

**Acceptance criteria**

- Each view has an accessible name independent of the tooltip.
- The active view is visually distinct and announced as active by screen readers, on desktop and touch layouts.
- Hovering or focusing a control leaves the current view selected.
- The hints fit on desktop without clipping.
- On touch layouts all six labels are visible without scrolling the switcher sideways, readable, and easy to tap, also
  on narrow screens.
- The first page of a board stays within its 170 KB gzip JavaScript budget (167.31 KB on 2026-12-24).

### Standardize dropdowns across the application

**Status** Merged into GitHub `main` (`d850ee8`); not in a release yet. All 33 native dropdowns were replaced. Tests:
`web/e2e/refinements.spec.ts` (“dropdowns”), light, dark and phone.

**Known cost** Opening the Table view takes longer, because every row now holds the shared menus. Rough measurement on
the development PC, v0.3.0 page against this one, repeat openings: about 0.13 s against 0.26 s with 100 cards, and
0.5–1.1 s against 1.1–1.5 s with 500 cards.

Use the existing design-system Select/SelectField components for value-selection dropdowns. Audit the whole
application for controls that still open a browser-native dropdown. A search on 2026-12-24 found 33 native `<select>`
elements in 16 files; one of them is the shared control behind most automation rule-builder selectors.

Start with:

- **Table** List and Priority.
- **Card details** Priority.
- **Board filters** Sort this view.
- **Board activity** Show.
- **Automation** Card to try it on, and the selectors in the rule builder.
- **Custom fields** Type, default values, and dropdown field values.
- **My work** Priority, Sort by, and Workspace when shown.
- **Workspace settings** Navigation, Header, and Background for new boards.

The search also found native dropdowns in custom-field filters, bulk changes, Timeline, templates, extension settings,
card relations and repetition, and the text editor.

**Decisions (PO, 2026-12-24)**

- **Menu width** The menu may grow wider than its trigger for long titles, within the available viewport. A title that
  still does not fit wraps, so users can tell similar cards apart before selecting one. The trigger and table rows
  keep their normal widths. Today the shared menu is as wide as its trigger and shortens longer text.
- **Date pickers** Browser-native date pickers stay as they are. *Superseded in Phase 1G, which the Product Owner asked to
  replace them.*

**Acceptance criteria**

- Dropdowns follow the same visual system in light and dark themes.
- Existing options, saved values, permissions, and inline-edit behavior are preserved.
- Keyboard navigation, focus return, and disabled and empty states are verified.
- Menus open correctly and stay usable on narrow screens and inside scrolling tables, panels, and dialogs.
- Two long card titles that differ only near the end can be told apart in the open menu, and opening it does not change
  the width of the trigger or the table row.
- Every dropdown keeps an accessible name, including those without a visible label.
- Action menus stay on their design-system component.

### Let users add a card location from Google Maps

**Status** Merged into GitHub `main` (`d850ee8`); not in a release yet. Tests: `web/src/lib/map-links.test.ts` and
`web/e2e/refinements.spec.ts` (“location”). The tests use made-up links and a stand-in for the Google Maps page.

Add a clear “Open Google Maps” action to the Location section in card details. The user finds a place or drops a pin,
copies the link, pastes it into Kanban Craft, reviews the resulting location, and saves it with “Set location.” Build
on the existing coordinate and map-link input.

**Today** The input reads the first pair of numbers in a link. In a check with made-up links on 2026-12-24, a Google
Maps place link gave the center of the visible map instead of the pin, and a search link with an encoded comma
(`%2C`) was not recognized.

**Decisions (PO, 2026-12-24)**

- **Accepted links** Import a Google Maps link only when it identifies an unambiguous place or pin with usable
  coordinates. If a place link contains both pin coordinates and a map viewport center, use the pin.
- **Rejected links** Reject area-only links and other links that do not identify a single location. A rejected import
  never replaces the card’s existing location.
- **Help text** Suggested copy: “This link does not identify a specific pin. In Google Maps, select a place or drop a
  pin and copy its link, or paste the latitude and longitude.”
- **Scope** Local link parsing and an optional, user-initiated “Open Google Maps” action. The app makes no requests to
  Google during import and requires no API credentials.

**Acceptance criteria**

- A supported link can be imported, reviewed, saved, and displayed as the correct pin in Map view. The parsed location
  is shown for review before the user selects “Set location.”
- A rejected link shows the help text and leaves the saved location unchanged.
- For a short link that cannot be resolved locally, the app guides the user to open it in Google Maps and copy the full
  link or the coordinates.
- Manual coordinate entry, pin placement in Map view, and existing edit permissions are preserved.
- Kanban Craft sends no card or workspace details when it opens Google Maps: the link carries no place name or other
  card text, and no referring address.
- Regression tests cover a place link whose pin differs from its viewport center, an area-only link, invalid
  coordinates, and a short link that cannot be resolved locally.

Automatic short-link resolution, address search or autocomplete, and embedded maps are
[separate proposals](#separate-proposals-for-future-review).

### Separate proposals for future review

Not part of the four items above. Each needs its own PO approval.

- **Design-system date picker** Done in Phase 1G (ADR-0028).
- **Automatic short-link resolution** Following `maps.app.goo.gl` links needs a network request to Google.
- **Address search or autocomplete** Needs network requests and, with Google’s services, API credentials. The same
  applies to any other background lookup.
- **Embedded Google Maps** Loads content from Google and needs a change to the app’s content security policy; Google’s
  official embed services also need API credentials.
