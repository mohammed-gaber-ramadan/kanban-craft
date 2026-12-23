# ADR-0005: PostgreSQL with SQLx and forward-only migrations

- Status: Accepted (approved by Product Owner)
- Date: 2026-12-22

## Decision
PostgreSQL 16+ is the only supported database. Access via SQLx with compile-time checked queries
(offline metadata committed). Schema changes are SQLx migrations: forward-only, reviewed, tested on a fresh
database and as an upgrade from the previous release. Migrations run as the owner role; the application runs as a
restricted role.

## Consequences
- No ORM abstraction; SQL is explicit and reviewable.
- SQLite is intentionally unsupported to keep one test matrix.
- Destructive changes use expand/contract across releases.

## Amendment (Phase 1A, 2026-12-22)
Phase 1A uses SQLx's runtime-checked, fully parameterised query API (`sqlx::query`, `query_as`) instead of
the compile-time `query!` macros: the macros need either a live database at build time or `sqlx-cli` to
maintain offline metadata, which was not worth the setup cost for the first slice. Every query still binds
parameters (no string-built SQL with user input), and the PostgreSQL integration tests exercise each query.
Adopting the macros with committed offline metadata is recorded as technical debt for a later iteration.

## Assessment (Phase 1B, 2026-12-22)
Incremental adoption of `query!`/`query_as!` was assessed and **deferred**. It needs `sqlx-cli` (a further
compiled tool) and a committed `.sqlx/` offline cache regenerated against a live database whenever a query
changes, plus `SQLX_OFFLINE=true` in CI; several repository queries are also built with `format!` from
constant column lists, which the macros cannot accept as-is. The value (compile-time type checking) is
real but the current safety net is strong: all SQL uses bound parameters (user input is never concatenated;
`ILIKE` search patterns are escaped), and every query is executed by the PostgreSQL integration tests
(20 store integration tests and 19 API integration tests in Phase 1B) through the restricted role. Remaining limitation (technical
debt): a column/type mismatch is caught by tests at run time, not by the compiler. Proposed for a later
hardening iteration, starting with the identity module.
