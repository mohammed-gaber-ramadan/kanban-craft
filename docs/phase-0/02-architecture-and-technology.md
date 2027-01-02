# 2. System Architecture and Technology Decisions

Status: **Approved by the Product Owner (Phase 0)** · Updated 2026-12-22 for the Phase 1A decisions · Decisions are recorded as ADRs in `docs/adr/`.

## 2.1 Approved direction

A **modular monolith** written in **Rust (Axum)** that serves a **React + TypeScript (Vite)** single-page
application, stores everything in **PostgreSQL** through **SQLx**, pushes live changes over **WebSockets**, and
runs **natively** (one server binary + PostgreSQL 16+) during MVP development; a single Docker image with **Docker Compose** is introduced during MVP hardening, before the first self-hostable release, subject to Product Owner approval (ADR-0012).
No Redis, message broker, search cluster, Kubernetes or paid service.

## 2.2 Context and containers

```mermaid
flowchart LR
  U[Browser: desktop, tablet, phone] -- HTTPS REST/JSON --> APP
  U -- WSS board + user channels --> APP
  subgraph Host[Self-hosted machine]
    RP[Optional reverse proxy: Caddy or nginx, TLS]
    APP[kanban-craft app container: Axum + static SPA]
    DB[(PostgreSQL 16+)]
    VOL[(Attachment volume)]
  end
  U -.-> RP -.-> APP
  APP -- SQLx pool --> DB
  APP -- BlobStore --> VOL
  APP -. optional SMTP .-> MAIL[Mail server]
```

## 2.3 Backend structure

Cargo workspace with four crates, layered so the domain can be tested without I/O:

| Crate | Responsibility | Depends on |
|---|---|---|
| `tc-core` | Domain types, validation, permission rules, position-key algorithm, event types. No I/O. | — |
| `tc-store` | SQLx repositories, migrations, tenant transaction helper, `BlobStore` trait + local filesystem driver, job queue | `tc-core` |
| `tc-http` | Axum routers, extractors (session, workspace context), WebSocket hub, OpenAPI description | `tc-core`, `tc-store` |
| `tc-app` | Binary: configuration, wiring, background workers, admin CLI (`migrate`, `reset-password`, `backup-check`) | all |

Inside each crate, code is grouped by **module**: `identity`, `workspaces`, `boards`, `cards`
(lists, cards, labels, checklists), `collaboration` (comments, activity, realtime), `attachments`,
`notifications`, `search`, `admin`. Modules talk through service functions, never through each other's tables.

**Request path:** `HTTP → session extractor → workspace context (membership + role check) → service → repository
(inside a tenant transaction) → commit → publish events to realtime hub`.

Key libraries (all open source): tokio, axum, tower-http (compression, static files, tracing, timeouts),
sqlx (postgres, migrations, offline mode), argon2, governor (in-process rate limiting), serde, uuid (v7),
time, tracing, lettre (optional SMTP), utoipa (OpenAPI), infer (file-type sniffing).

## 2.4 Frontend structure

| Concern | Choice | Why |
|---|---|---|
| Build | Vite + TypeScript (strict) | Fast builds, small output |
| UI | Tailwind CSS v4 + shadcn/ui (Radix primitives), our own tokens | Accessible primitives, code lives in our repo, original look |
| Routing | Minimal in-house hash router (`web/src/lib/router.tsx`, Phase 1A) | Replaced React Router to cut ≈30 KB gzip from the bundle; hash URLs survive refresh on any static host (ADR-0004 amendment) |
| Server state | TanStack Query; board data normalised in its cache and patched by WebSocket events | One source of truth, no extra global store |
| Drag and drop | dnd-kit (pointer, touch with long-press, keyboard sensors) behind a small adapter | Accessible, swappable |
| Long lists | TanStack Virtual for lists with many cards | Large-board performance |
| API types | TypeScript types generated from the backend's OpenAPI document | Backend and frontend stay in sync |
| i18n | i18next with lazy-loaded JSON namespaces; `Intl` for dates, numbers, relative time | Externalised strings, Arabic-ready |
| Direction | `dir` on `<html>`, CSS logical properties only (`ms-/me-/ps-/pe-/start-/end-`), lint rule bans physical left/right utilities | RTL without refactoring |
| Markdown | Small Markdown renderer with HTML disabled + sanitiser | Safe user content |

Folder layout: `src/app` (shell, routing, providers), `src/features/<module>` (components, hooks, API calls),
`src/components/ui` (shadcn), `src/lib` (api client, realtime client, i18n, position keys), `src/locales/en`.

## 2.5 Multi-tenancy and isolation (two layers)

1. **Application layer.** Every workspace-scoped route resolves a `WorkspaceContext` (user, workspace, role)
   from the session and URL, and services check permissions with pure functions in `tc-core`.
   Requests for resources in another workspace return **404** (no existence leaks).
2. **Database layer — Row-Level Security.**
   - Every tenant table carries `workspace_id` and has `ENABLE` + `FORCE ROW LEVEL SECURITY`.
   - The app connects as role `tc_app` (no `BYPASSRLS`, not table owner). Migrations run as `tc_owner`.
   - Each tenant request runs inside a transaction that first calls
     `select set_config('app.user_id', $1, true), set_config('app.workspace_id', $2, true)`.
     `true` = transaction-local, so pooled connections never leak context (safe with SQLx pools and, later,
     PgBouncer transaction mode).
   - Policy: `workspace_id = current_setting('app.workspace_id', true)::uuid`. Missing context ⇒ no rows.
   - Cross-workspace reads (workspace switcher, "my work") use dedicated, reviewed queries over
     `workspace_members` filtered by `app.user_id`.
   - Board-level privacy (private boards) is enforced in the application layer and covered by tests.

## 2.6 Authentication and sessions

- Passwords hashed with **Argon2id** (parameters tuned to ~50–100 ms on reference hardware, stored in PHC format).
- Session = 256-bit random token in cookie `__Host-tc_session` (`HttpOnly`, `Secure` in production, `SameSite=Lax`,
  `Path=/`). Only its SHA-256 hash is stored in `sessions`.
- Idle timeout 14 days, absolute 30 days; rotated on sign-in and password change.
- CSRF: `SameSite=Lax` + `Origin` check on every state-changing request + required custom header `X-TC-Request`.
- Rate limits (in-process, no Redis): sign-in 10/min per IP and 5/min per account; registration 5/h per IP;
  recovery 3/h per account. Progressive delay after failures. Uniform responses to avoid account enumeration.

## 2.7 Ordering: sortable position keys

- Lists and cards hold `position TEXT COLLATE "C"`: base-62 fractional keys (a key can always be generated
  strictly between two neighbours).
- Clients send **intent** (`before_id` / `after_id` / target list), not keys. The server reads neighbour keys in
  the same transaction, generates the key, and writes one row.
- Unique index `(list_id, position)`; on a rare collision (two concurrent moves into the same gap) the server
  retries with a jittered key.
- **Rebalancing:** if a key exceeds 24 characters, the list is re-keyed evenly inside a transaction holding
  `pg_advisory_xact_lock(hash(list_id))`; clients receive a `list.reindexed` event.
- Property tests in `tc-core` check ordering invariants for random insert/move sequences.

## 2.8 Real-time synchronisation

- One WebSocket per browser tab, multiplexing a **user channel** (notifications) and the **board channel** of the
  open board. Authenticated by the session cookie on upgrade, with `Origin` check.
- **Server-authoritative:** all changes go through the REST API; the WebSocket only delivers events.
- Each board has a monotonically increasing `event_seq`, incremented inside every write transaction for that
  board, so events are strictly ordered per board. Events are published only **after commit**.
- Event shape: `{ board_id, seq, type, entity_id, version, actor_id, data }`.
- **Reconnect:** client sends its last `seq`; server replays from the board event log (kept 24 h) or tells the
  client to refetch the board if it is too far behind.
- **Optimistic UI:** the client applies the change locally, sends the request with a client mutation id, and
  reconciles when the response or the echoed event arrives; on error it rolls back and shows a toast with retry.
- **Concurrency safeguards:** cards, lists and boards carry a `version`. Field edits send `expected_version`; a
  mismatch returns `409` with the current value, and the UI shows a merge prompt for text fields. Moves never
  conflict (position is re-derived server-side).
- Fan-out across multiple app instances is a post-MVP concern; PostgreSQL `LISTEN/NOTIFY` is the planned path.

## 2.9 Attachments

- `BlobStore` trait (`put`, `get` (stream), `delete`, `exists`); MVP driver: **local filesystem** under
  `TC_DATA_DIR/attachments` (a Docker volume once containers are introduced). S3-compatible driver post-MVP.
- Upload is streamed with a hard size limit (default 25 MB per file, configurable) and per-workspace quota
  (default 5 GB, configurable).
- Stored under a random UUID path; original filename is sanitised and kept only in the database.
- Content type is sniffed from bytes; downloads go through an authorised endpoint with
  `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`. Only raster images
  (PNG, JPEG, GIF, WebP) may be shown inline as previews; SVG and HTML are never rendered inline.

## 2.10 Background work, email, search

- **Jobs:** a `jobs` table consumed by in-process workers with `FOR UPDATE SKIP LOCKED` (emails, due-soon
  notifications, retention purge, orphaned-file cleanup). No external queue.
- **Email (built in v0.5.0, ADR-0034):** optional SMTP via configuration, for password resets only. Without it,
  password resets use the admin CLI; nothing breaks. Invitations and notifications don't use email.
- **Cleaning (built in v0.5.0, ADR-0034 and ADR-0035):** the background worker applies the retention rules of the
  workspaces, in small steps, and removes old security events and expired recovery links.
- **Administration (v0.5.0):** commands of the server program on its own computer, through `scripts/admin.ps1`. They
  use the same store functions as the API. There is no remote administration endpoint. Restoring (ADR-0036) is a script.
- **Search (built in v0.2.0, ADR-0022):** PostgreSQL full-text search on a generated `cards.search` `tsvector`
  (title weight A, description weight B, `simple` configuration — language-neutral, suits future Arabic) with a
  GIN index, plus an escaped `ILIKE` substring match on titles (no extension needed; `pg_trgm` stays an option).
  Global search runs per workspace inside that workspace's RLS context, so results can only contain what the
  person may open.

### 2.10.1 Productivity features (v0.2.0, Phase 1E)

- **New module** `tc-store::productivity` / `tc-http::productivity`: global and board search, My work, the home
  dashboard, the board activity feed (keyset pagination), personal saved filters, card priority and bulk
  changes. Routes: `/api/search`, `/api/my-work`, `/api/dashboard`, and under a board `/search`, `/activity`,
  `/filters`, `/cards/bulk`, `/cards/{id}/priority`. API version 5.
- **Data:** `cards.priority` (0–4, default 0), `cards.search` (generated), `saved_filters` and `board_visits`
  (both personal, FORCE RLS, owner-only and limited to boards still visible, never broadcast in real time).
- **Bulk changes** run every operation in one transaction (all or nothing) after checking every card is on the
  board and the person may edit it, and return inverse operations for Undo.
- **Web:** view state (filters, sort, view) lives in the URL query; filtering, sorting and board insights run in
  the browser on the loaded board; sorting never writes positions. The toolbar, filter/insights/activity
  sheets, bulk bar, table and calendar views and less common strings are lazy chunks, keeping the initial board
  JavaScript within the 170 KB gzip budget. The home page and My work refresh on notifications, focus and every
  60 s.

### 2.10.2 Expanded v0.3.0 Alpha

- **New store/HTTP modules:** `fields` (custom fields and values, location, estimates, time entries,
  dependencies, votes, recurrence, WIP limits), `templates`, `extensions` (catalogue, switches, calendar
  export, workspace theme and logo), `branding` (theme validation and contrast) and `automation` (definitions,
  engine, runs, suggestions). API version 6. One migration (`20261225000008_custom_fields_templates_automation.sql`)
  that only adds tables, columns, functions and policies; existing rows keep their values.
- **Data:** every new tenant table carries `workspace_id` and FORCE RLS (custom fields and values, templates,
  extension switches, votes, time entries, dependencies, logos). Private templates are visible only to their
  author (RLS + application checks).
- **Automation (ADR-0024):** activity rows enqueue matching rule jobs through a trigger with a unique dedupe key;
  an in-process worker (`TC_AUTOMATION_WORKER`, poll `TC_AUTOMATION_POLL_SECONDS`) claims jobs with
  `FOR UPDATE SKIP LOCKED` via SECURITY DEFINER functions that return only scheduling data, then runs each job as
  the author inside `begin_workspace` (RLS) after re-checking edit rights. Retries back off; loops stop at depth 5;
  per-run card and per-hour run limits (`TC_AUTOMATION_MAX_CARDS`, `TC_AUTOMATION_RUNS_PER_HOUR`). Activity
  rows written by a run carry its automation id, shown as the automation's name.
- **Map:** Web Mercator projection drawn in the browser on a neutral background. `TC_MAP_TILES` (optional,
  admin) adds a tile server whose origin is added to the CSP `img-src`; only tile coordinates are requested.
- **Themes (ADR-0026):** `[data-theme]` token blocks for five themes × light/dark; workspace branding sets only
  `--ws-*` accent variables and navigation/header styles, checked for contrast on save.
- **Web:** Timeline, Dashboard and Map are one lazy chunk; fields, templates, automation, extensions and theme
  editors are another; the initial board JavaScript stays within 170 KB gzip.

## 2.11 Extensibility and future AI boundary

- Domain events (the same events used for real-time and activity) are the integration point for automation
  (built in v0.3.0) and later for webhooks and AI.
- An `integrations` module will hold provider-agnostic interfaces (OpenAI-compatible, Anthropic, Google, local
  Ollama), **disabled by default**, enabled only by an instance administrator, with API keys encrypted at rest
  (AES-256-GCM using `TC_SECRET_KEY`). **Not built in the MVP**; the MVP only reserves the module boundary and the
  encrypted-settings mechanism if needed earlier.

## 2.12 Configuration and deployment

- Configuration via environment variables (each also accepts a `*_FILE` variant for secrets).
- **Development and MVP iterations (now):** native Windows/macOS/Linux processes — the Rust server
  binary and a locally running PostgreSQL 16+ with a dedicated database and restricted role
  (`scripts/setup-db.ps1`). No Docker required.
- **Docker-ready by design:** every setting is an environment variable (`*_FILE` variants for secrets),
  migrations are portable SQL, storage paths are configurable (`TC_WEB_DIR`, `TC_DATA_DIR`) and
  development/production settings are separated (`TC_ENV`; production refuses insecure cookies).
- **MVP hardening (subject to approval):** multi-stage Dockerfile (web assets → release binary → small
  non-root runtime image, read-only root filesystem, `/data` volume) and `compose.yaml` with `app` +
  `postgres` (+ optional `caddy` profile for automatic HTTPS).
- Health checks: `/healthz` (liveness) and `/readyz` (database reachable, migrations applied).
- Migrations run on start (as `tc_owner`) or explicitly with `kanban-craft migrate`.
- Backup: `scripts/backup.sh` (pg_dump + attachment volume archive) and documented restore + verification.
- No telemetry. Logs are structured JSON to stdout, without secrets or message bodies.

## 2.13 Repository structure (the `app/` folder is the repository root)

```
kanban-craft/
├─ Cargo.toml                 Rust workspace
├─ crates/ tc-core · tc-store · tc-http · tc-app
├─ migrations/                SQLx migrations (forward-only, reviewed)
├─ web/                       React + TS + Vite SPA
│  ├─ src/{app,features,components/ui,lib,locales}   (Vitest tests next to the code)
│  └─ e2e/                    Playwright tests (desktop, phone, quality projects)
├─ bench/results/             measured baselines (JSON)
├─ deploy/                    Dockerfile, compose.yaml (added at MVP hardening)
├─ scripts/                   Windows setup, start, smoke, CI, database helpers
├─ docs/                      phase-0/, adr/, guides/ (self-hosting, contributing)
├─ .github/workflows/         CI (activated only when repository hosting is authorised)
├─ LICENSE                    MIT
└─ package.json               root scripts (build orchestrates web build)
```

## 2.14 Technology comparison (decision basis)

| Criterion | Rust + Axum | Go | Node (Fastify) | Leptos full-stack |
|---|---|---|---|---|
| CPU / memory per connection | Excellent | Very good | Fair | Excellent (server) |
| Memory safety / correctness | Excellent (compiler-enforced) | Good | Fair | Excellent |
| Development velocity | Moderate (compile times) | High | High | Moderate–low |
| Ecosystem for this product | Good (Axum, SQLx, tokio mature) | Good | Excellent | Frontend ecosystem immature (DnD, a11y components) |
| AI-assisted engineering | Good | Very good | Excellent | Limited |
| Fit with approved goals | **Chosen** (approved) | Fallback only with PO approval | Not chosen: resource use | Not chosen for UI (see ADR-0004) |

## 2.15 ADR index

| ADR | Title | Status |
|---|---|---|
| [0001](../adr/0001-record-architecture-decisions.md) | Record architecture decisions | Accepted |
| [0002](../adr/0002-modular-monolith.md) | Modular monolith | Accepted |
| [0003](../adr/0003-rust-axum-backend.md) | Rust and Axum backend | Accepted |
| [0004](../adr/0004-react-spa-not-leptos.md) | React + TypeScript SPA instead of Leptos | Accepted |
| [0005](../adr/0005-postgresql-sqlx.md) | PostgreSQL with SQLx and forward-only migrations | Accepted |
| [0006](../adr/0006-workspace-tenancy-rls.md) | Workspace multi-tenancy with RLS + application checks | Accepted |
| [0007](../adr/0007-cookie-sessions-argon2id.md) | Cookie sessions and Argon2id | Accepted |
| [0008](../adr/0008-fractional-position-keys.md) | Fractional position keys | Accepted |
| [0009](../adr/0009-realtime-protocol.md) | Server-authoritative WebSocket sync | Accepted |
| [0010](../adr/0010-attachment-storage.md) | Attachment storage abstraction, local disk first | Accepted |
| [0011](../adr/0011-postgres-search-and-jobs.md) | Search and background jobs inside PostgreSQL | Accepted |
| [0012](../adr/0012-single-image-compose.md) | Native development first; single image + Docker Compose at MVP hardening; no Redis | Accepted (amended) |
| [0013](../adr/0013-i18n-rtl-ready.md) | Internationalisation and RTL-ready frontend | Accepted |
| [0014](../adr/0014-optional-ai-boundary.md) | Optional, opt-in AI integration boundary (deferred) | Accepted |
| [0015](../adr/0015-monorepo-trunk-workflow.md) | Monorepo and lightweight trunk-based workflow | Accepted |
| [0016](../adr/0016-mit-license.md) | MIT licence, no mandatory paid services | Accepted |
| [0017](../adr/0017-project-local-toolchain-and-security-tooling.md) | Project-local Rust toolchain and free local security tooling (Phase 1B) | Accepted |
| [0018](../adr/0018-board-background-presets.md) | Board background presets generated locally (Phase 1B update) | Accepted |
| [0019](../adr/0019-members-invitations-private-boards.md) | Members, invitation links and private boards | Accepted |
| [0020](../adr/0020-alpha-realtime-and-card-essentials.md) | Alpha real-time sync, card essentials storage and rich text | Accepted |
| [0021](../adr/0021-rename-to-kanban-craft.md) | Public name Kanban Craft | Accepted |
| [0022](../adr/0022-productivity-search-views-and-bulk-changes.md) | Productivity and insights: search, views, saved filters and bulk changes (v0.2.0) | Accepted |
| [0023](../adr/0023-custom-fields-templates-and-views.md) | Custom fields, templates and complete board views (v0.3.0) | Accepted, awaiting PO review |
| [0024](../adr/0024-automation-engine-and-job-queue.md) | Automation engine and durable job queue in PostgreSQL (v0.3.0) | Accepted, awaiting PO review |
| [0025](../adr/0025-built-in-extensions.md) | Kanban Craft Extensions: built-in, versioned, no third-party code (v0.3.0) | Accepted, awaiting PO review |
| [0026](../adr/0026-app-themes-and-workspace-branding.md) | App themes and workspace branding tokens (v0.3.0) | Accepted, awaiting PO review |
| [0027](../adr/0027-card-details-v2-and-checklist-item-deadlines.md) | Card Details V2; one person and one deadline per checklist item | Proposed, awaiting PO review |
| 0028 to 0045 | See the [decision records](../adr/) | |
| [0046](../adr/0046-crafty-across-boards-and-workspaces.md) | Crafty across boards and workspaces: scopes, authorization, rules for project health, reading only (v0.7.0) | Accepted for v0.7.0 Alpha |
