# Kanban Craft Extensions — interface version 1

Extensions add optional features to a board. They are **built into Kanban Craft**: nothing is downloaded, there
is no marketplace and no third-party code runs. Turning an extension off never removes a core feature or data.

## Who can do what

| Role | Can |
|---|---|
| Board admin (or workspace owner/admin) | Turn an extension on or off for a board and change its settings |
| Workspace owner or admin | Block an extension for the whole workspace (Workspace settings → Appearance) |
| Everyone with access to the board | Use the extension's features within their normal board rights |

## Manifest

Every extension is described by a manifest, served at `GET /api/extensions`:

| Field | Meaning |
|---|---|
| `id` | Stable identifier, e.g. `time-tracking` |
| `version` | Semantic version of the extension |
| `interface` | Extension interface version it targets (currently `1`) |
| `name`, `description`, `category` | Shown in the catalogue |
| `permissions` | What it reads or changes, e.g. `cards:read`, `cards:write:time`, `lists:write:limits` |
| `surfaces` | Where it appears: `card-section`, `tile-badge`, `table-column`, `list-header`, `list-menu`, `calendar-view`, `dashboard-widget`, `board-menu` |
| `settings` | Typed settings: `{ key, kind: "boolean" \| "choice" \| "number", default, choices?, min?, max? }` |

Board state (`GET /api/workspaces/{ws}/boards/{board}/extensions`) adds `enabled`, `allowed` (not blocked by the
workspace) and `values` (the board's settings). Changes: `PATCH …/extensions/{id}` with `{ enabled?, settings? }`.
Settings are checked against the manifest; unknown keys and wrong types are refused. Workspace blocking:
`PUT /api/workspaces/{ws}/extensions/{id}` with `{ allowed }`.

## Built-in extensions

| Id | Name | Settings |
|---|---|---|
| `enhanced-calendar` | Enhanced calendar | week start, show weekends, show completed, colour by |
| `time-tracking` | Time tracking and estimates | show on tiles |
| `dependencies` | Dependencies and blockers | warn when completing a blocked card |
| `repeating-tasks` | Repeating tasks | — |
| `voting` | Voting | show on tiles |
| `wip-limits` | Work-in-progress limits | when a list is full: warn or ask |
| `dashboard-widgets` | Dashboard widgets | throughput, aging, estimates |
| `calendar-export` | Calendar export (.ics) | include completed cards |

## Adding an extension (developers)

1. Add a manifest to `catalog()` in `crates/tc-store/src/extensions.rs`, with the fewest permissions it needs.
2. Store its data in a table with `workspace_id` and FORCE RLS, and add the table to the isolation tests.
3. Expose changes through normal endpoints that check board rights — never through the extension switch alone.
4. Show its interface only when the board state says `enabled && allowed`.
5. Raise `version` when its behaviour or settings change; raise `INTERFACE_VERSION` only when the manifest
   format changes.
