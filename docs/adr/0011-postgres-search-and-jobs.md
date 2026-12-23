# ADR-0011: Search and background jobs inside PostgreSQL

- Status: Accepted (approved by Product Owner, 2026-12-22)
- Date: 2026-12-22

## Decision
- Search: generated `tsvector` with the language-neutral `simple` configuration plus `pg_trgm` for fuzzy
  titles; always under RLS.
- Jobs: a `jobs` table processed by in-process workers using `FOR UPDATE SKIP LOCKED` (emails, due-soon
  notifications, retention, orphan cleanup).

## Consequences
- No extra infrastructure; adequate for small-team data sizes.
- Advanced relevance or language stemming (including Arabic) may later need per-locale configurations or an
  external engine, only if measured needs justify it.
