# ADR-0020: Alpha real-time sync, card essentials storage and rich text

- Status: Accepted for the Alpha milestone (Phase 1D) — amends ADR-0009 and ADR-0010; awaiting PO review
- Date: 2026-12-22

## Context
Phase 1D combines roadmap iterations I4–I7 (real-time, card details, comments/activity/notifications,
attachments) plus richer list actions into one Alpha milestone. ADR-0009 planned per-board sequence numbers,
a 24 h replay log and version-checked edits. For a single-instance, small-team Alpha we chose a simpler design
that is easier to prove correct, and recorded where it differs.

## Decision

### Real-time (amends ADR-0009)
- All changes still go through REST. One WebSocket per tab (`GET /api/ws`), cookie-authenticated, Origin
  checked against the allowed origins, messages capped at 4 KB, heartbeat every 25 s.
- A tab subscribes to the boards it shows; the server checks board access on subscribe and again whenever
  membership or visibility changes. Losing access sends `revoked` and the tab leaves the board.
- After a successful write, middleware publishes a small event: kind, board id, card id and the id of the tab
  that made the change (`X-TC-Client`). **Events carry ids only, never content**, so nothing can leak to a
  subscriber beyond "something changed"; each tab refetches through the normal, permission-checked REST
  endpoints. Personal notifications go to a per-user topic.
- Reconciliation: the tab that made a change applies it optimistically and skips its own echo; other tabs
  batch events for 120 ms and refetch. A refresh waits while a drag is in progress. A reconnect or a slow
  consumer (`resync`) reloads everything, which replaces ADR-0009's replay log.
- Concurrent edits: the server is authoritative. Card titles and descriptions, list names and board and
  workspace settings keep the `expected_version` check from earlier phases: a stale save is refused, the
  latest version is loaded and the person's own text is kept with a message (FR-COL-03). Small toggles and
  pickers (labels, members, dates, checklist items, pins, watches) are last-write-wins; everyone converges
  within one refetch.
- Single instance: the hub is in-process (tokio broadcast). Multi-instance fan-out (PostgreSQL LISTEN/NOTIFY)
  stays a later step, as in ADR-0009.

### Card essentials
- New tables (migration 5): `card_assignees` (cascade-deleted with workspace membership; pruned when board
  access is lost), board `labels` (20 named palette colours, each with a ≥ 4.5:1 text contrast and an optional
  pattern for colour-blind mode), `card_labels`, `checklists`/`checklist_items`, `attachments` (file or link),
  `comments` (one level of replies, soft delete), `card_watchers`/`list_watchers`, append-only `activities`,
  and `notifications`. All have forced row-level security with the existing workspace context.
- Activity is recorded from Phase 1D onwards only. Existing cards get **no** invented history.
- Due-date reminders are created when a person's notifications are read (no background job runner yet);
  a unique index guarantees one reminder per card, person and due date.

### Attachments (amends ADR-0010)
- Files are stored on local disk under `TC_DATA_DIR/attachments/<workspace>/<random id>`, written to a
  temporary file and renamed, with a SHA-256 recorded. The `BlobStore` trait is deferred until a second driver
  exists. Limits: 25 MB per file and 2 GB per workspace (configurable).
- A file keeps an image type only if its first bytes prove it (PNG, JPEG, GIF, WebP); only those preview
  inline. Everything else downloads as `application/octet-stream` with `nosniff`, a sandboxing CSP and a safe
  file name. Links accept http(s) only.
- `scripts\backup-db.ps1` also copies the attachment folder.

### Rich text
- Descriptions and comments stay stored as text in a small Markdown subset (headings, bold, italic,
  underline, lists, links, code blocks, images, mentions). Existing descriptions need no conversion.
- The editor is a light contentEditable surface that converts to and from that subset; rendering builds React
  elements from a parsed tree — never raw HTML — and images may only point at attachment files served by this
  same Kanban Craft server (which are themselves permission-checked); external images are not loaded.

## Consequences
- Simple, verifiable consistency and permission model; slightly more refetching than a delta protocol
  (board load stays ≈ 20 ms p95 on 500 cards).
- Simultaneous changes to the small fields (labels, dates, checklist items...) are not flagged; the last one wins.
- Attachment files of a permanently deleted board stay on disk until a clean-up job exists.
