# ADR-0015: Monorepo and lightweight trunk-based workflow

- Status: Accepted (approved by Product Owner, 2026-12-22)
- Date: 2026-12-22

## Decision
One local Git repository in `app/` (Rust workspace, `web/` with its `e2e/` tests, `bench/`, `scripts/`, `docs/`), no remote until authorised (decision D5). Trunk-based development on
`main` with short-lived branches, conventional commits, squash merges, a PR template with acceptance-criteria
evidence, semantic version tags and a changelog. GitHub Actions workflows are written but only activated when
repository hosting is authorised; until then the same checks run through `scripts\ci.ps1` on Windows.
No CDADF or formal multi-agent framework.

## Consequences
- Atomic changes across backend, frontend and tests.
- Minimal process overhead suited to a single implementation agent and one Product Owner.
