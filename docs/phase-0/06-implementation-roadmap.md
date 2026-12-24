# 6. Prioritised Implementation Roadmap

Status: **Approved (Phase 0)** · I0 + I1 delivered as **Phase 1A**, I2 as **Phase 1B**, I3 as **Phase 1C**, and
I4 + I5 + I6 + I7 (plus list actions) combined into the **Alpha milestone, Phase 1D** (see 6.5) · No calendar commitments: sizes are relative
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
FR-AUTH-05/06/07, sessions list + revoke, FR-PRV-01..05, admin CLI, backup/restore scripts, retention jobs.

- **AC9.1** Password change revokes other sessions; recovery link is single-use and expires in 30 minutes.
- **AC9.2** Workspace export produces JSON + attachments ZIP that a test re-imports for verification.
- **AC9.3** Backup and restore guide is executed in CI on a seeded instance and data matches.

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
| **Expanded v0.3.0 Alpha** | Phase 1E plus custom fields, templates, timeline/dashboard/map views, automation, Kanban Craft Extensions, workspace theming and five app themes | Published as [v0.3.0 Alpha](https://github.com/mohammed-gaber-ramadan/kanban-craft/releases/tag/v0.3.0-alpha) |
| paused | MCP server milestone (previously agreed next step) | **Paused by the PO** for v0.3.0; retained, not started |
| paused | I9 Account security and privacy | Retained, not started |
| paused | I10 MVP hardening and release candidate | Retained, not started |

Alpha acceptance (replaces AC4–AC7 for this milestone):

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

Replaces AC8.1–AC8.3 for this milestone (ADR-0022):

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
implemented now: the MCP server, I9, I10, Arabic translation, PWA/offline, Docker images, public API tokens and
webhooks, import, email notifications, S3 storage, optional AI assistance, organisations and SSO. Decisions:
ADR-0023 (fields, templates, views), ADR-0024 (automation and jobs), ADR-0025 (extensions), ADR-0026 (themes and
branding).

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
