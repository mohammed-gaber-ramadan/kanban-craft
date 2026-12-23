# ADR-0012: Native development first; single image + Docker Compose at MVP hardening; no Redis

- Status: Accepted (amended 2026-12-22 by Product Owner decision "Postpone Docker")
- Date: 2026-12-22

## Context and problem
Self-hosting with one container plus PostgreSQL remains the long-term goal. For Phase 1A and the MVP
iterations the Product Owner prioritised development simplicity and speed on Windows: no Docker during
development.

## Decision
1. **Now (Phase 1A → I9):** run Rust/Axum, the React build and PostgreSQL 16+ natively. Development uses a
   private PostgreSQL cluster created by `scripts/setup-db.ps1` (portable binaries in `.tools/`, data in
   `.data/`, port 54329 on 127.0.0.1) with a dedicated database and restricted application role. Docker and
   Docker Compose are not installed, configured or required.
2. **Docker-ready by construction:** all configuration through environment variables (secrets also via
   `<NAME>_FILE`), portable SQL migrations run by `kanban-craft migrate` or on start, configurable paths
   (`TC_WEB_DIR`, `TC_DATA_DIR`), development vs production settings separated by `TC_ENV` (production
   refuses insecure cookies), health (`/healthz`) and readiness (`/readyz`) endpoints, logs to stdout.
3. **MVP hardening (I10), subject to Product Owner approval:** one multi-stage image (web assets + release
   binary, non-root, read-only root filesystem, `/data` volume) and a `compose.yaml` with `app` and
   `postgres`, plus an optional Caddy profile for automatic HTTPS.
4. Redis, message brokers, Kubernetes and microservices stay excluded unless a measured requirement appears.

## Consequences
- Contributors on Windows need only Rust, Node.js and PostgreSQL (setup scripts provided).
- The container work is deferred, not dropped; the risk that native assumptions leak into the code is
  mitigated by the env-only configuration rule and by running the GitHub Actions workflow on Linux.
