# ADR-0025: Kanban Craft Extensions — built-in, versioned, no third-party code

- Status: Accepted for the expanded v0.3.0 Alpha — awaiting PO review
- Date: 2026-12-24

## Context
The PO asked for an extension system with a catalogue, per-board switches, settings, workspace management, secure
permissions, versioned manifests and documented interfaces — but **no unrestricted third-party executable code,
no public marketplace**, and no core feature hidden behind an extension switch.

## Decision
- Extensions are **part of the program**. Each has a manifest compiled into the server (id, semantic version,
  interface version, name, description, category, declared permissions, surfaces and typed settings). Nothing is
  downloaded or executed from outside.
- Board admins turn an extension on or off per board and change its settings (validated against the manifest);
  workspace owners and admins can block an extension for the whole workspace, which hides it on every board
  without deleting its data.
- Data used by extensions lives in ordinary tables with FORCE RLS (votes, time entries, dependencies) or card and
  list columns (estimates, recurrence, WIP limits) and is changed through normal, permission-checked endpoints.
- Eight built-ins: enhanced calendar, time tracking and estimates, dependencies and blockers, repeating tasks,
  voting, WIP limits, dashboard widgets, calendar export (.ics, only for people who can open the board).
- The manifest format and surfaces are documented in `docs/guides/extensions.md` as interface version 1.

## Consequences
- Adding an extension is a code change reviewed like any other; a sandboxed third-party model would need a new ADR.
- Turning an extension off never removes core features or data.
