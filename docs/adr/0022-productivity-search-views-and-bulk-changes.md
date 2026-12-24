# ADR-0022: Productivity and insights — search, views, saved filters and bulk changes

- Status: Accepted for v0.2.0 Alpha (Phase 1E) — refines ADR-0011; folded into the v0.3.0 Alpha
- Date: 2026-12-23

## Context
Phase 1E adds thirteen productivity features (global search, board filters, My work, board insights, a command
palette, table and calendar views, priorities, sorting, a personal home page, a board activity feed, saved
filters and bulk changes). Constraints: keep the stack and the single-process Windows install, no paid or extra
services, row-level security plus app-level checks for every new read path, no invented history, existing data
preserved, and the initial board JavaScript within 170 KB gzip.

## Decision

### Search (refines ADR-0011)
- Built-in PostgreSQL full-text search: a **generated** `cards.search` tsvector column (title weight A,
  description weight B, `simple` configuration so it works for any language) with a GIN index. Being generated,
  it is filled for existing cards by the migration and can never drift from the card.
- Queries are prefix searches built only from letters and digits (no user text reaches `to_tsquery` syntax),
  combined with a case-insensitive `ILIKE` on the title (wildcards escaped) so partial words still match;
  board titles are matched with the same `ILIKE`.
  Snippets come from `ts_headline` with private-use marker characters that the client turns into `<mark>`;
  nothing is rendered as HTML.
- Global search runs **once per workspace the person belongs to, inside that workspace's RLS context**, so it
  can only ever see rows the person could open anyway; private boards are filtered by the same visibility rule
  as everywhere else. Results are ranked and capped (20 boards; 20 cards by default, at most 50) instead of paginated.
- Comments, checklist items and attachment names are not searched yet (documented limitation).

### Filters, sorting and views
- Board filters and the sort live in the page address (`?q=&m=&l=&p=&d=&s=&mine=&sort=&view=`), so they survive
  reloads and can be bookmarked; unknown values are dropped when parsed.
- Filtering and sorting happen in the browser on the already-loaded board; the keyword also asks the server's
  board search so descriptions match. Sorting is **view-only**: cards keep their stored positions, drag and drop
  is paused while a sort is active, and *Manual order* returns to the stored order. Nothing is written.
- Table and calendar are other views of the same board data and the same filters; they write through the
  existing card endpoints (list move, dates, completion, priority), so permissions and real-time events are
  unchanged.
- Priority is a small integer column (0 = none … 4 = urgent) with a check constraint; existing cards get 0.

### Personal data
- Saved filters are personal rows (`saved_filters`, owner + board) holding the query string; at most one is the
  preferred filter per board and person (partial unique index). Board visits (`board_visits`) remember recently
  viewed boards. Both tables have FORCE RLS limited to the owner and to boards they can still see, and their
  changes are **not broadcast** to other people.

### Home page, My work, insights and activity
- My work and the home page are read-only queries per workspace inside RLS, merged in the server; they refresh
  on notifications, tab focus and every 60 s rather than on every board event (keeps the WebSocket design of
  ADR-0020 unchanged).
- Board insights are computed in the browser from the loaded board (no new endpoint, always consistent with the
  board on screen).
- The board activity feed reads the existing `activity` table with keyset pagination on (created_at, id) and a
  kind filter. Only recorded events are shown; list events are recorded from this version on. Nothing earlier is
  invented, and the feed says so.

### Bulk changes
- One endpoint takes a list of operations; each is checked (every card must be on the board, the person needs
  edit rights) and all run **in one transaction**: either every card changes or none does. The response returns
  the inverse operations, which the client offers as **Undo** (moves return to the original list's end).
- Limits: 250 operations and 200 cards per operation.

### Initial size
- The new views, sheets, the toolbar and less common strings are loaded on demand (`i18n-extra`), keeping the
  initial board JavaScript at about 168.7 KB gzip against the 170 KB budget.

## Consequences
- No new services, extensions or background jobs; one versioned migration
  (`20261224000007_productivity_insights.sql`) that only adds columns, indexes and tables.
- API version raised to 5; a stale browser tab is asked to reload.
- Search quality is "good enough" for small teams (prefix + substring); ranking or other languages' stemming can
  come later without changing the API.
