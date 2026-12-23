# ADR-0009: Server-authoritative WebSocket synchronisation

- Status: Accepted (approved by Product Owner) · Amended for the Alpha by [ADR-0020](0020-alpha-realtime-and-card-essentials.md)
  (id-only events with refetch instead of a sequence/replay log; version checks kept for text fields)
- Date: 2026-12-22

## Decision
- All mutations go through REST; WebSockets deliver events only.
- One socket per tab carrying the user channel and the current board channel; cookie-authenticated with Origin check.
- Per-board `event_seq` incremented in every write transaction; events published after commit;
  24 h replay log for reconnects; refetch when too far behind.
- Optimistic client updates reconciled by client mutation id; rollback with retry on failure.
- `version` columns; field edits with a stale `expected_version` return 409 and the UI shows a conflict prompt.
- No CRDTs in the MVP. Multi-instance fan-out later through PostgreSQL LISTEN/NOTIFY.

## Consequences
- Simple, predictable consistency model.
- The per-board sequence serialises writes per board (risk R14): acceptable at small-team scale, to be measured.
