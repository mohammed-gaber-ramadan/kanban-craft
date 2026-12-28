# Local development on Windows (native, no Docker)

Everything runs as normal Windows processes: a private PostgreSQL 16 cluster inside the project, the Rust
server and the built web app. Nothing is installed system-wide and no Windows service is created.

## 1. Prerequisites (free)

| Tool | Version used in Phase 1A | Notes |
|---|---|---|
| Rust (rustup, MSVC toolchain) | 1.98.1 (pinned in `rust-toolchain.toml`) | Installed inside the project by `scripts\install-rust.ps1` (`.tools\rustup`, `.tools\cargo-home`); needs the Visual Studio C++ Build Tools (MSVC linker) |
| Node.js / npm | 24.20.0 / 11.19.0 | |
| PostgreSQL | 16.16 | Downloaded by `scripts\install-postgres.ps1`, or set `TC_PG_BIN` to an existing PostgreSQL 16+ `bin` folder |
| Git | 2.53 | |

The scripts use the project-local toolchain (they set `RUSTUP_HOME`, `CARGO_HOME` and PATH for their own
process only), so no other project's tool folders are used or written to. Set `TC_KEEP_CARGO_HOME=1` to use
your normal Rust installation instead. To run cargo by hand in PowerShell, first dot-source the helpers:
`. .\scripts\common.ps1`.

Security tools (free, local): `cargo install --locked cargo-audit cargo-deny` (into `.tools\cargo-home\bin`)
and Gitleaks in `.tools\gitleaks\`. `scripts\ci.ps1` runs `cargo audit`, `cargo deny check advisories
licenses bans sources` and `gitleaks git` when they are present.

## Backups and upgrades

- `scripts\backup-db.ps1 [-Label name]` writes `.data\backups\<db>-<time>.dump`, the uploaded files and a `.json` with checksums, and verifies it by restoring
  into a temporary database and comparing row counts table by table.
- The double-click launcher takes such a backup automatically before the server applies pending migrations.
- `scripts\snapshot-db.ps1 -Out <file>` writes a read-only text snapshot (ids, names, ordering) for
  before/after comparisons. It may contain personal data; keep it under `.data\`.
- `scripts\restore-db.ps1 -Backup <file>` loads a backup beside the data and checks it; with `-InPlace` it replaces the data. See the
  [administrator guide](administrator.md#restore).
- `node scripts/rehearse-restore.mjs` and `node scripts/rehearse-release-upgrade.mjs <folder of a published package>` do all of it with
  throwaway installations that have their own database servers. The first is a gate of `scripts\ci.ps1`.

## 2. One-time setup

From the `app` folder, in PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-postgres.ps1   # skip if you set TC_PG_BIN
powershell -ExecutionPolicy Bypass -File scripts\setup-db.ps1
npm ci
npx playwright install chromium                                       # only for end-to-end tests
```

`setup-db.ps1` creates `.env` with random passwords, initialises a cluster in `.data\postgres` listening on
**127.0.0.1:54329** (never the default 5432, so other PostgreSQL servers are untouched), and creates:

| Object | Purpose |
|---|---|
| role `tc_owner` | Owns the schema and runs migrations; `CREATEDB` so tests can make throwaway databases |
| role `tc_app` | The application's restricted role: `NOSUPERUSER`, `NOBYPASSRLS`, owns nothing, no `DELETE` on tenant tables |
| database `kanban_craft` | Development data |
| database `kanban_craft_e2e` | Reset before every Playwright run |

## 3. Run the app

**Simplest:** double-click `Start Kanban Craft.bat` (and `Stop Kanban Craft.bat` to stop). The start launcher
(`scripts\launch.ps1`) runs first-time setup if needed, starts this project's PostgreSQL, refuses to start a
second copy, builds only what changed, starts the server in the background (log: `.data\app.log`), waits for
`/readyz` and opens the browser. The stop launcher (`scripts\shutdown.ps1`) sends the server a Ctrl+C for a
graceful shutdown (forced only after 15 s) and stops only this project's PostgreSQL cluster with a clean
`pg_ctl stop -m fast`.

In a terminal instead:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start.ps1          # builds if needed, migrates and serves
```

Open **http://localhost:8787**. The first account you create becomes the administrator; registration is
then invite-only unless the administrator opens it from the account menu. Planning documents are served at
http://localhost:8787/docs/. Stop the server with Ctrl+C and the database with `scripts\db-stop.ps1`.

For hot-reload development: `scripts\dev.ps1` (Rust server in a second window, Vite on
http://localhost:5173 proxying `/api`).

## 4. Tests and quality gates

| Command | What it runs |
|---|---|
| `scripts\ci.ps1` | Every gate below, with a PASS / FAIL / NOT TESTED table (`test-results\ci-summary.json`) |
| `cargo test --workspace` | Rust unit tests, PostgreSQL integration tests (RLS through the real `tc_app` role, connection reuse, constraints, concurrency) and API tests |
| `npm run test -w web` | Vitest unit and component tests |
| `npm run lint -w web` | ESLint and the logical-CSS (RTL) check |
| `npm run e2e` | Playwright: desktop journey, phone (touch), accessibility/themes/pseudo-RTL/tablet. Set `TC_E2E_EXE` to a specific server build (for example `target\debug\kanban-craft.exe`) when the release program is in use by a running instance, and `TC_E2E_LOCALE` (for example `en_US.UTF-8`) to test on a database with another collation |
| `$env:TC_BROWSER = "firefox"; npm run e2e` | The same browser tests in Firefox, or in Safari's engine with `webkit`. First run `npx playwright install firefox webkit` in `web`. This tests the engines, not real Safari or real phones |
| `npx playwright test --project=phase-1g --no-deps` (in `web`) | One group on its own |
| `node scripts/measure-mcp.mjs [program]` | Answer times of the MCP endpoint, on the browser tests' database |
| `scripts\rehearse-upgrade.ps1 [-CopyOf <database>]` | Upgrade from the published v0.3.0 and the way back, on throwaway databases ([guide](database-upgrades.md)) |
| `npm run bundle:check` | Fails when the initial board JavaScript exceeds the approved 170 KB gzip budget (after `npm run build`); also a gate in `scripts\ci.ps1` |
| `scripts\smoke.ps1` | Native startup smoke test with idle memory |
| `cargo test --release -p tc-http --test perf_baseline -- --ignored --nocapture` | API latency baseline (500-card board) |

Run cargo commands through the scripts or set `$env:CARGO_HOME = "$PWD\.tools\cargo-home"` first.

## 5. Configuration

All settings are environment variables (see `.env.example`); each secret also accepts `<NAME>_FILE`.
`TC_ENV=production` requires `TC_COOKIE_SECURE=true` (HTTPS, `__Host-` cookie) unless
`TC_ALLOW_INSECURE_COOKIES=true` is set explicitly for a trusted network.

## 6. What stays out of version control

`.env`, `.tools\` (PostgreSQL binaries, Cargo cache), `.data\` (database cluster, logs, app data),
`target\`, `dist\`, `node_modules\`, test output. Lockfiles (`Cargo.lock`, `package-lock.json`) are committed.
