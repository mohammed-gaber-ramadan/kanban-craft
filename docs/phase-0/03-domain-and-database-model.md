# 3. Database and Domain Model

Status: **Approved (Phase 0)** · the Phase 1A implementation follows it; see the completion report for what was built · PostgreSQL 16+

## 3.1 Conventions

- Primary keys: **UUIDv7** (time-ordered, index-friendly, safe to expose).
- Every tenant table has `workspace_id uuid not null` + RLS policy (see 3.5). Child rows copy the
  `workspace_id` of their parent so policies never need joins.
- Timestamps `timestamptz`, stored in UTC; display uses the user's time zone.
- Archive = `archived_at timestamptz null` (restorable). Hard delete only where the PRD allows it.
- Optimistic concurrency: `version integer not null default 1`, incremented on every update.
- Ordering: `position text collate "C" not null` (fractional keys, ADR-0008).
- Text sizes bounded by `CHECK` constraints (e.g. card title ≤ 512 chars, description ≤ 50 000).
- `citext` for emails; `pg_trgm` for fuzzy search.

## 3.2 Domain overview

```mermaid
erDiagram
  USER ||--o{ SESSION : has
  USER ||--o{ WORKSPACE_MEMBER : joins
  WORKSPACE ||--o{ WORKSPACE_MEMBER : has
  WORKSPACE ||--o{ INVITATION : issues
  WORKSPACE ||--o{ BOARD : contains
  BOARD ||--o{ BOARD_MEMBER : has
  BOARD ||--o{ LIST : contains
  BOARD ||--o{ LABEL : defines
  LIST ||--o{ CARD : contains
  CARD ||--o{ CARD_LABEL : tagged
  CARD ||--o{ CARD_ASSIGNEE : assigned
  CARD ||--o{ CHECKLIST : has
  CHECKLIST ||--o{ CHECKLIST_ITEM : has
  CARD ||--o{ COMMENT : has
  CARD ||--o{ ATTACHMENT : has
  BOARD ||--o{ ACTIVITY : records
  USER ||--o{ NOTIFICATION : receives
```

**Aggregates and rules (enforced in `tc-core`)**

- *Workspace* — always ≥ 1 owner; archived workspaces are read-only.
- *Board* — belongs to one workspace; private boards visible only to board members (+ workspace owner/admin).
- *List* — belongs to one board; archived lists hide their cards from the board view.
- *Card* — belongs to one list (and therefore one board); can move across lists of the **same board** in MVP.
  Assignees must be able to access the board. Labels must belong to the card's board.
- *Checklist item*, *comment*, *attachment* — belong to a card; inherit its permissions.

## 3.3 Tables

### Identity (not tenant-scoped)

| Table | Key columns |
|---|---|
| `users` | id, email citext unique, display_name, password_hash, avatar_color, locale default 'en', time_zone, is_instance_admin, email_notifications bool, created_at, updated_at, deleted_at |
| `sessions` | id, user_id, token_hash bytea unique, created_at, last_seen_at, idle_expires_at, absolute_expires_at, ip inet, user_agent |
| `password_reset_tokens` | id, user_id, token_hash unique, expires_at, used_at |
| `security_events` | id, user_id null, kind (sign_in, sign_in_failed, password_changed, role_changed, …), ip, created_at, data jsonb |
| `instance_settings` | key text pk, value jsonb (open_registration, limits, smtp flags) |
| `jobs` | id, kind, payload jsonb, run_at, attempts, locked_at, locked_by, last_error |

### Workspaces and boards (tenant-scoped)

| Table | Key columns |
|---|---|
| `workspaces` | id, name, slug, description, created_by, archived_at, created_at, updated_at, version — *RLS keyed on `id`* |
| `workspace_members` | workspace_id, user_id, role (`owner`/`admin`/`member`/`viewer`), joined_at — PK (workspace_id, user_id) |
| `workspace_invitations` | id, workspace_id, email, role, token_hash unique, invited_by, expires_at, accepted_at, revoked_at |
| `boards` | id, workspace_id, title, description, visibility (`workspace`/`private`), background (preset key), created_by, archived_at, event_seq bigint, created_at, updated_at, version |
| `board_members` | board_id, workspace_id, user_id, role (`admin`/`editor`/`viewer`) — PK (board_id, user_id) |
| `board_stars` | user_id, board_id, workspace_id |

### Work items (tenant-scoped)

| Table | Key columns |
|---|---|
| `lists` | id, workspace_id, board_id, title, position, archived_at, version, created_at, updated_at |
| `cards` | id, workspace_id, board_id, list_id, title, description, position, due_at, due_has_time, due_completed_at, archived_at, created_by, version, created_at, updated_at, `search tsvector generated` |
| `labels` | id, workspace_id, board_id, name, color (palette key) |
| `card_labels` | card_id, label_id, workspace_id |
| `card_assignees` | card_id, user_id, workspace_id, assigned_by, assigned_at |
| `checklists` | id, workspace_id, card_id, title, position |
| `checklist_items` | id, workspace_id, checklist_id, card_id, text, position, done_at, done_by; since migration 10 also assignee_id and due_at (both optional, ADR-0027) |
| `comments` | id, workspace_id, card_id, board_id, author_id, body, created_at, edited_at, deleted_at |
| `attachments` | id, workspace_id, card_id, board_id, uploader_id, storage_key, original_name, content_type, size_bytes, sha256, created_at |
| `card_counters` | card_id, workspace_id, checklist_total, checklist_done, comments, attachments — maintained in the same transaction for cheap board loads |

### Collaboration (tenant-scoped)

| Table | Key columns |
|---|---|
| `activities` | id, workspace_id, board_id, card_id null, actor_id, kind, data jsonb, created_at |
| `board_events` | board_id, seq, workspace_id, type, entity_id, data jsonb, created_at — short-lived replay log (24 h) — PK (board_id, seq) |
| `notifications` | id, workspace_id, user_id, kind, card_id null, data jsonb, read_at, created_at |

## 3.4 Key indexes

| Index | Purpose |
|---|---|
| `unique (list_id, position)` on cards; `unique (board_id, position)` on lists | Ordering + collision detection |
| `cards (board_id) where archived_at is null` | Board load |
| `cards using gin (search)`, `cards using gin (title gin_trgm_ops)` | Search |
| `activities (board_id, created_at desc)`, `activities (card_id, created_at desc)` | Activity panels |
| `notifications (user_id, created_at desc) where read_at is null` | Unread badge |
| `workspace_members (user_id)` | Workspace switcher |
| `sessions (token_hash)` unique, `sessions (user_id)` | Session lookup / revoke-all |
| `jobs (run_at) where locked_at is null` | Worker polling |

All foreign keys are indexed. Every hot query must show an index scan in `EXPLAIN` tests (document 5).

## 3.5 Row-Level Security sketch

```sql
alter table cards enable row level security;
alter table cards force row level security;

create policy tenant_isolation on cards
  using      (workspace_id = current_setting('app.workspace_id', true)::uuid)
  with check (workspace_id = current_setting('app.workspace_id', true)::uuid);

-- workspaces: keyed on id; workspace_members: also readable for the current user's own rows
create policy own_memberships on workspace_members
  using (user_id = current_setting('app.user_id', true)::uuid
         or workspace_id = current_setting('app.workspace_id', true)::uuid);
```

- Roles: `tc_owner` (owns schema, runs migrations), `tc_app` (DML only, `NOBYPASSRLS`).
- Context is set per transaction with `set_config(…, true)`; no context ⇒ zero rows.
- A CI test connects as `tc_app` without context and asserts every tenant table returns zero rows.

## 3.6 Board load (≤ 5 queries)

1. Board + caller's effective role (membership check).
2. Open lists ordered by position.
3. Open cards with label ids, assignee ids and `card_counters` (one query, array aggregates).
4. Board labels.
5. Board members (id, name, avatar colour).

Card details (description render, checklists, comments page, attachments, activity page) load lazily when a
card is opened and are cached by TanStack Query.

## 3.7 Write path example: move card

```
BEGIN; set tenant context
  SELECT card FOR UPDATE (check version not required for moves)
  read neighbour positions in target list → generate key (tc-core)
  UPDATE cards SET list_id, position, version = version + 1
  UPDATE boards SET event_seq = event_seq + 1 RETURNING event_seq
  INSERT board_events, activities
COMMIT → publish event to board channel
```

The per-board `event_seq` row update serialises writes **per board**. This is acceptable for small teams
(tens of writes per second per board) and gives strict event ordering; it is listed as risk R14 with a known
alternative (sequence per board via a dedicated table / batched sequence) if measurements demand it.

## 3.8 Data lifecycle

| Data | Default retention | Control |
|---|---|---|
| Archived boards/lists/cards | Kept | Optional purge after 7–3650 days, per workspace (v0.5.0) |
| Activities | Kept | Optional purge after 30–3650 days, per workspace (v0.5.0) |
| Board events (replay log) | 24 h | Fixed, purged by job |
| Sessions | Until expiry | Purged by job after expiry |
| Security events | 180 days | 30–3650 days, instance administrator (v0.5.0) |
| Password reset links | 30 minutes, once | Fixed; only a hash is stored (v0.5.0) |
| Deleted accounts | The row stays, without personal data, so that shared content keeps its order | (v0.5.0, ADR-0034) |
| Attachments | Until deleted | Orphans removed by job; deleted with card/board hard delete |
| Deleted accounts | Personal data erased; authored content shown as "Former member" | Immediate on request |
