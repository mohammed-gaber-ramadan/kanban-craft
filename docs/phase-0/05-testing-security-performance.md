# 5. Testing, Security and Performance Strategy

Status: **Approved (Phase 0)** · the Phase 1A implementation follows it; see the completion report for what was built · All performance numbers here are **targets**, not results.

## 5.1 Quality approach

A lightweight, professional process: every change is small, tested, reviewed against acceptance criteria and
passes automated gates. No formal multi-agent framework.

**Definition of Ready (story):** clear user value, acceptance criteria written, dependencies known, UX for
new screens sketched or described, data/migration impact noted.

**Definition of Done (story):** acceptance criteria pass · unit + integration tests added · E2E updated for
user-visible journeys · isolation tests extended for new endpoints · no new accessibility violations ·
performance budgets green · docs/ADR updated if a decision changed · strings externalised · migration
reviewed.

## 5.2 Test layers

| Layer | Tool | Scope | Runs |
|---|---|---|---|
| Domain unit | `cargo test` (+ `proptest`) | Permission rules, validation, position keys, event building | Every commit |
| Database integration | `cargo test` against real PostgreSQL (container per run, migrations applied) | Repositories, RLS policies, constraints, `EXPLAIN` index checks | Every commit |
| API integration | `cargo test` with in-process Axum + test DB | Endpoints, auth, CSRF, rate limits, error contracts, WebSocket events | Every commit |
| Cross-workspace isolation | Generated test matrix | Every endpoint called by a user of workspace B with ids from workspace A ⇒ 404, no data | Every commit |
| Frontend unit | Vitest + Testing Library | Components, hooks, optimistic reducers, i18n formatting | Every commit |
| End-to-end | Playwright (Chromium, Firefox, WebKit; desktop + mobile viewports, touch) | MVP journeys incl. drag-and-drop and two-user real-time | Every PR (Chromium). Firefox and WebKit on request with `TC_BROWSER` since Phase 1G, not nightly |
| Accessibility | `@axe-core/playwright` on every E2E page + manual keyboard pass per iteration | WCAG 2.2 AA checks | Every PR |
| Migration validation | Fresh apply + upgrade from previous release snapshot + `sqlx prepare --check` | Schema drift, offline query metadata | Every PR |
| Performance | k6, Lighthouse CI, Playwright traces, criterion | See 5.5 | Nightly + before release |
| Regression | All of the above; every fixed bug gets a test | — | Every PR |

**Key E2E journeys:** vertical slice (sign in → workspace → board → lists → cards → drag → refresh);
invitations and roles; private board access; two browsers editing the same board; offline/reconnect recovery;
attachment upload/download/permission denial; password reset via admin CLI link; mobile touch drag.

## 5.3 Automated quality gates (CI)

Workflows are written in Phase 1 and run locally with the same scripts (`scripts/ci.ps1`) until GitHub hosting is
authorised.

1. Format: `cargo fmt --check`, Prettier check.
2. Lint: `cargo clippy -D warnings`, ESLint (incl. ban on physical left/right utilities), `tsc --noEmit`.
3. Tests: Rust unit/integration/API/isolation, Vitest, Playwright (Chromium) + axe.
4. Migrations: fresh + upgrade + `sqlx prepare --check`.
5. Security: `cargo audit`, `cargo deny` (licences + advisories + bans), `npm audit --omit=dev` / OSV-Scanner,
   Gitleaks secret scan, Trivy scan of the Docker image. All free and open source.
6. Budgets: JS bundle size limits, Lighthouse CI assertions on the built app.
7. Build: release server binary builds and the native smoke test passes `/readyz` (Docker image build + Trivy scan added at MVP hardening).

**Branching and reviews:** trunk-based on `main`; short-lived branches `feat/…`, `fix/…`; conventional commits;
squash merge; every PR states the story, acceptance criteria evidence and screenshots for UI. Releases are
tagged `vMAJOR.MINOR.PATCH` with a changelog; database migrations are forward-only.

## 5.4 Security strategy

**Threat model highlights (STRIDE-lite)**

| Threat | Main controls |
|---|---|
| Cross-tenant data access | App-level workspace context + RLS + isolation test matrix; 404 on foreign ids |
| Account takeover | Argon2id, rate limits, uniform errors, session rotation, revoke-all, security log |
| CSRF / cross-site WebSocket hijacking | SameSite=Lax, Origin check, custom request header, Origin check on WS upgrade |
| XSS via user content | Markdown with HTML disabled + sanitiser, React escaping, strict CSP (no inline scripts), `dir=auto` text |
| Malicious uploads | Size limits, byte sniffing, random storage names, attachment disposition, `nosniff`, no inline SVG/HTML |
| Path traversal | Storage keys generated server-side only; original names never used as paths |
| Privilege escalation | Pure permission functions with exhaustive tests per role; owner invariants |
| Secrets leakage | Env/`*_FILE` secrets, never logged; Gitleaks; no secrets in images |
| Supply chain | Lockfiles committed, cargo-deny/audit, npm audit, pinned base images, Trivy |
| Denial of service (basic) | Request body limits, timeouts, per-IP rate limits, WS message size/rate limits, pagination caps |

**Security headers:** `Content-Security-Policy` (self only; `img-src 'self' data: blob:`; `connect-src 'self'`),
`Strict-Transport-Security` when served over HTTPS, `X-Content-Type-Options`, `Referrer-Policy: same-origin`,
`Permissions-Policy` minimal, `frame-ancestors 'none'`.

**Transport:** production deployments must use HTTPS (Caddy profile gives automatic certificates);
the app refuses `Secure`-less cookies when `TC_ENV=production` unless explicitly overridden for LAN use.

**Privacy (GDPR-aligned engineering, no compliance claims):** data minimisation (no tracking, no telemetry),
workspace export, account deletion with anonymisation, configurable retention, security log access, backup and
restore guide (all built by v0.5.0). Compliance certifications are out of scope until there is a business need.

**Reference standard:** OWASP ASVS Level 1 is used as a checklist for the MVP review; we will not claim
conformance without an independent assessment.

## 5.5 Performance strategy

### Reference environment (proposed)

- **Server:** 2 vCPU, 4 GB RAM, SSD, PostgreSQL on the same host (typical small VPS / home server).
- **Small-host profile:** 1 vCPU, 1 GB RAM (must remain usable for a single small team).
- **Clients:** desktop (recent laptop, Chrome) and mid-range Android phone (emulated with 4× CPU slowdown,
  "Fast 4G" network profile in Lighthouse/Playwright).
- **Datasets** (generated by `bench/seed`): *Small* board (5 lists, 60 cards), *Medium* (10 lists, 500 cards),
  *Large* (60 lists, 3,000 cards), workspace with 200 boards and 50 members.

### Targets (proposed — all "not yet measured")

| Area | Metric | Target | Method | Status |
|---|---|---|---|---|
| Initial load | Board route JS (gzip) | ≤ 170 KB | size-limit in CI | Not measured |
| Initial load | LCP, phone profile / desktop | ≤ 1.8 s / ≤ 1.0 s | Lighthouse CI | Not measured |
| Initial load | Repeat visit to usable board | ≤ 0.8 s | Playwright trace | Not measured |
| Board loading | `GET board` server time, Medium, p95 | ≤ 120 ms | k6 | Not measured |
| Board loading | Render after data, Medium | ≤ 400 ms (phone), ≤ 150 ms (desktop) | Playwright trace | Not measured |
| Drag and drop | Visual response to pointer | within 1 frame (≤ 16 ms) | Performance trace | Not measured |
| Drag and drop | Frame rate during drag, Medium, phone | ≥ 55 fps | Performance trace | Not measured |
| Drag and drop | Optimistic commit visible | ≤ 50 ms | Vitest + trace | Not measured |
| API latency | Reads / writes p95 (server time) | ≤ 80 ms / ≤ 150 ms | k6 | Not measured |
| Real-time | Change visible to another client, p95 | ≤ 250 ms (same region) | k6 WS + Playwright two-client | Not measured |
| Concurrency | WebSocket connections per instance | ≥ 5,000 (reference), ≥ 500 (small host) | k6 | Not measured |
| Concurrency | Sustained writes/s per instance | ≥ 500 (reference) | k6 | Not measured |
| Large boards | Large dataset usable (scroll, drag ≥ 50 fps desktop) | Yes, with virtualisation | Playwright trace | Not measured |
| Resources | Backend RSS idle / at 5k connections | ≤ 60 MB / ≤ 600 MB | k6 + metrics | Not measured |
| Resources | Backend CPU at 100 active users | ≤ 15 % of 2 vCPU | k6 + metrics | Not measured |
| Resources | Browser JS heap, Large board | ≤ 150 MB | Playwright | Not measured |
| Database | Queries per board load | ≤ 5, no N+1 | Query counter in API tests | Not measured |
| Database | Hot queries p95 | ≤ 20 ms, index scans only | `pg_stat_statements`, `EXPLAIN` tests | Not measured |

**Small-team capacity baseline (target):** one small-host instance serves at least 10 workspaces × 15 active users
with all targets except the concurrency rows met.

### Benchmarking rules

- Benchmarks are scripted, versioned in `bench/`, and run on a documented machine; results are stored in
  `bench/results/` with commit hash, hardware, dataset and date.
- A target counts as **met** only with a stored result. Documents and release notes must say "target" until then.
- Regressions > 10 % on any measured metric block a release unless the PO accepts them.

## 5.6 Observability (no external telemetry)

Structured JSON logs; request ids; optional Prometheus-format `/metrics` endpoint disabled by default
(enable per instance); slow-query logging threshold; health and readiness endpoints.
