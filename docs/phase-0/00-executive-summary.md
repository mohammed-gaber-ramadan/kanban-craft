# Kanban Craft — Phase 0 Executive Summary

Status: **Approved by the Product Owner** (2026-12-22) · Phase 1A has since been implemented — see the [Phase 1A completion report](phase-1a-completion-report.md).

Phase 0 deliverables (consolidated as requested):
[1 PRD & MVP scope](01-prd-and-mvp-scope.md) ·
[2 Architecture & technology](02-architecture-and-technology.md) ·
[3 Domain & database model](03-domain-and-database-model.md) ·
[4 UX & design system](04-ux-strategy-and-design-system.md) ·
[5 Testing, security & performance](05-testing-security-performance.md) ·
[6 Roadmap & acceptance criteria](06-implementation-roadmap.md) ·
16 ADRs in `docs/adr/`.

## 1. Final architecture recommendation

A **Rust/Axum modular monolith** (four crates: core, store, http, app) serving a **React + TypeScript + Vite**
SPA built with **Tailwind CSS and shadcn/ui**, persisting to **PostgreSQL via SQLx**, synchronising boards over
**WebSockets**, running **natively** with PostgreSQL during MVP development and packaged as **one Docker image** with **Docker Compose** at MVP hardening (subject to approval). Isolation by
**workspace** in two layers: application permission checks and PostgreSQL **row-level security** with
transaction-scoped context. No Redis, queue, search engine, Kubernetes or paid service; search and background
jobs live in PostgreSQL.

## 2. Confirmed MVP scope

Email/password accounts (registration, secure sessions, password change and recovery, rate limiting) ·
multiple workspaces with owner/admin/member/viewer roles and invitations · boards with membership, private
visibility, backgrounds, archive/delete and search · lists with drag reordering · cards with descriptions,
labels, assignees, due dates, checklists, comments, attachments, duplicate, archive and activity ·
real-time updates with optimistic UI and conflict safeguards · in-app notifications (optional email) ·
filters, workspace search, board summaries, "My work" · responsive desktop/tablet/phone with touch and keyboard
drag · workspace export, account deletion, retention, security log, backup/restore.
**Excluded:** organisations, SSO, PWA/offline, native apps, calendar/timeline, automation, custom fields,
templates, import, public API/webhooks, AI, S3 driver, Arabic translation (architecture is ready for it).

## 3. Key technical decisions

| Decision | Choice |
|---|---|
| Tenancy | `workspace_id` on every tenant row; RLS `FORCE`d; app role without `BYPASSRLS`; `set_config(…, true)` per transaction |
| Auth | Argon2id; opaque session token in `__Host-` HttpOnly cookie, hash stored; 14 d idle / 30 d absolute; Origin + header CSRF defence |
| Ordering | Base-62 fractional position keys; server computes keys from client intent; unique index + retry; advisory-locked rebalancing |
| Real-time | Server-authoritative; events after commit with per-board sequence; replay on reconnect or refetch; `version` columns + 409 conflicts |
| Attachments | `BlobStore` trait, local filesystem (configurable path; Docker volume later); streamed limits, sniffed types, authorised downloads |
| Frontend data | TanStack Query cache patched by WebSocket events; OpenAPI-generated TypeScript types |
| i18n / RTL | i18next, `Intl` formatting, logical CSS properties only (linted), pseudo-RTL tests from day one |
| AI | Not built; provider-agnostic, opt-in boundary reserved for later |
| Licence | MIT; nothing paid or external is mandatory |

## 4. Recommended implementation sequence

I0 Foundation → **I1 Vertical slice** (sign in → workspace → board → lists → cards → drag between lists →
refresh keeps data) → I2 Board essentials → I3 Members & isolation hardening → I4 Real-time & concurrency →
I5 Card details → I6 Comments, activity, notifications → I7 Attachments → I8 Search, filters, summaries →
I9 Account security & privacy → I10 Hardening & release candidate. Sizes are relative; estimates are refreshed
after I1 with real velocity.

## 5. Performance targets (proposed, none measured yet)

Board-route JS ≤ 170 KB gzip · LCP ≤ 1.8 s phone / ≤ 1.0 s desktop · 500-card board API p95 ≤ 120 ms ·
drag response within one frame, ≥ 55 fps on mid-range phone · API p95 reads ≤ 80 ms, writes ≤ 150 ms ·
real-time p95 ≤ 250 ms · ≥ 5,000 WebSocket connections per 2 vCPU instance · 3,000-card boards usable ·
backend idle ≤ 60 MB RAM · board load ≤ 5 queries, hot queries ≤ 20 ms. Each becomes "met" only with a stored,
reproducible benchmark result.

## 6. Top risks and mitigations

| Risk | Mitigation |
|---|---|
| Third-party trademark in the development name | Resolved: renamed to **Kanban Craft** before public release (ADR-0021) |
| Scope creep | Frozen MVP list; changes only by PO decision |
| Touch drag quality on phones | Built and tested on real devices in the very first slice |
| Real-time consistency | Server-authoritative design, ordered events, replay/refetch, two-client E2E tests |
| RLS complexity/performance | One context helper, simple policies, isolation matrix, `EXPLAIN` checks |
| Rust iteration speed | Crate split, SQLx offline mode, fast linker; Go switch only with PO approval |

Full register (15 risks): document 6.

## 7. Product Owner decisions (final)

| # | Decision | Outcome |
|---|---|---|
| D1 | Registration policy | First user becomes instance administrator through a concurrency-safe one-time initialisation; afterwards **invite-only by default**; the administrator can enable open registration |
| D2 | Attachment limits | 25 MB per file, 5 GB per workspace, both configurable |
| D3 | Notifications | In-app in the MVP; email optional and off by default |
| D4 | Board deletion | Board admins and workspace owners/admins, only after archiving, with typed confirmation |
| D5 | Git | Local repository inside `app/`; no remote |
| D6 | Dark theme | In the MVP: system preference and manual choice |
| D7 | PostgreSQL | Version 16 minimum |
| — | ADR-0011, ADR-0015 | Approved |
| — | Deployment | Docker postponed: native development on Windows; Docker/Compose at MVP hardening, subject to approval (ADR-0012 amended) |
| — | Process | No CDADF or multi-agent framework; lightweight incremental workflow |

## 8. Phase 1 readiness assessment

Phase 0 was approved and Phase 1A (I0 + I1) has been implemented. Prerequisites are free local tools only:
Rust, Node.js LTS, PostgreSQL 16+ and Git. Before the public v0.1.0 Alpha the product was renamed from its
development name to Kanban Craft (ADR-0021).
