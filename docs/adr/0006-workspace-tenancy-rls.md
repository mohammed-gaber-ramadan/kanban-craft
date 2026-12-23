# ADR-0006: Workspace multi-tenancy with RLS and application checks

- Status: Accepted (approved by Product Owner)
- Date: 2026-12-22

## Context and problem
Workspaces are the isolation boundary. A single missing filter must not leak another team's data.

## Decision
Shared database and schema. Every tenant row carries `workspace_id`. Two layers:

1. Application: a `WorkspaceContext` extractor resolves membership and role; pure permission functions decide.
2. Database: `ENABLE` + `FORCE ROW LEVEL SECURITY` on tenant tables; policy
   `workspace_id = current_setting('app.workspace_id', true)::uuid`; app role `tc_app` without `BYPASSRLS`.
   Context is set per transaction with `set_config(..., true)` so pooled connections never carry it over.

Foreign ids return 404. Cross-workspace views use dedicated, reviewed queries keyed on `app.user_id`.

## Consequences
- Defence in depth; isolation verified by an endpoint test matrix and a "no context, no rows" test.
- Every tenant query must run inside the tenant transaction helper (enforced by repository API design).
- Private-board visibility is an application rule, not RLS.

## Implementation notes (Phase 1A)
- Policies are explicit per operation (`select`, `insert`, `update`); operations without a policy (all
  `delete`s in Phase 1A) are denied, and `tc_app` holds no `DELETE` grant on tenant tables.
- Helper functions `tc_current_user()` / `tc_current_workspace()` return NULL when unset, so a missing
  context matches nothing; a malformed value raises an error (fails closed).
- Workspace creation uses a *creation context*: the context is set to the new id and policies allow only
  that workspace (created by the caller) and the caller's own owner membership.
- Composite foreign keys `(workspace_id, board_id)` and `(board_id, list_id)` make cross-workspace and
  cross-board relationships impossible regardless of application code.

## Phase 1B additions (migration 0002)
- `tc_workspace_writable()` is required by every insert/update policy on boards, lists and cards, so an
  archived workspace is read-only in the database too (the application also refuses with
  `workspace_archived`). Restoring a workspace is an update of `workspaces`, whose policy does not require it.
- `boards_delete` allows deleting only *archived* boards in the current workspace; `tc_app` gained `DELETE`
  on `boards` only (lists, cards and favourites go by `ON DELETE CASCADE`, which runs outside RLS).
- `board_favorites` is tenant-scoped and per-user (select/insert/delete only for the caller's own rows),
  with a composite foreign key to `(workspace_id, board_id)`.
- `workspaces_update` lets a workspace context edit its own row; permissions (owner/admin edit, owner
  archives) are enforced in `tc_core::permissions` and checked by every handler.
