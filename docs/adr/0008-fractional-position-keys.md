# ADR-0008: Fractional position keys for lists and cards

- Status: Accepted (approved by Product Owner)
- Date: 2026-12-22

## Decision
`position text collate "C"` holding base-62 fractional keys. Clients send intent (target list, before/after
neighbour ids); the server derives the key from neighbour keys within the same transaction and updates one row.
Every position-assigning operation first takes transaction-scoped advisory locks on the affected lists (in
ascending key order) and only then touches rows, so concurrent moves into the same gap are serialised and
always see each other's results. A deferrable unique index `(list_id, position)` remains as a safety net;
a violation, or a card that changed lists between the unlocked read and the lock, returns a conflict and
the client refetches (no lock is ever taken out of order).
When a key exceeds 24 characters, the list is re-keyed under `pg_advisory_xact_lock` and a `list.reindexed`
event is broadcast.

## Consequences
- One-row writes per move; no renumbering storms.
- The algorithm lives in `tc-core` with property tests; the frontend uses the same rules only for optimistic display.

## Phase 1B
Lists are reordered with the same algorithm under the board's list lock. Archived lists and cards keep
their keys (the unique constraints include them), so restoring in place always yields a valid, unique
position and the original order; a card restored or duplicated into another list goes to its end, and a
card duplicated within its list lands directly below the original. Tested with 15 concurrent list moves.

## Validation (Phase 1A)
PostgreSQL integration tests: 24 concurrent moves into one gap, 40 concurrent appends, 60 concurrent
cross-list moves (no deadlock, no lost card) and 160 front insertions with automatic rebalancing.

## Custom fields (2026-12-24)
Custom fields use the same keys, but their column first shipped without `collate "C"`. Migration 9 corrects it.
Their positions have no unique index, so fields that share a key are ordered by ID, on the server and in the browser.
