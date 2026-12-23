# ADR-0021: Public name Kanban Craft

- Status: Accepted (Product Owner request for the public v0.1.0 Alpha)
- Date: 2026-12-23

## Context
The development name contained a third-party trademark (risk R8). Before the first public release the product
is renamed **Kanban Craft**. Existing installations, their data and their running copies must keep working.

## Decision
Renamed everywhere a person sees the name: the web app (title, logo, messages, page titles), the server program
(`kanban-craft.exe`), the launchers (`Start Kanban Craft.bat`, `Stop Kanban Craft.bat`), the quality launchers,
the documents, the licence holder line, the npm package names, and the Windows package
(`KanbanCraft-<version>-windows-x64.zip`).

Kept on purpose, because changing them would risk data or upgrades for no visible gain:

- **Migration files** keep their original header comments. Their contents are checksummed by the migration
  runner; editing a comment would make every existing database refuse to start.
- **Database names come from each installation's `.env`.** New installations get `kanban_craft` (developer
  set-ups also get a separate browser-test database); existing ones keep the database they were created with. The scripts
  (set-up, backup, snapshot, upgrade backup, browser-test reset) read the name from `.env` instead of assuming one.
- **Internal identifiers** stay: the `TC_` settings prefix, the `tc-*` crate names, the `tc_owner`/`tc_app`
  database roles, the `tc_session` cookie and browser storage keys. Renaming them would sign everyone out, lose
  saved theme choices or break existing `.env` files.
- A server still running under the old program name (`trello-craft.exe`) is recognised by Start and Stop, so an
  update never leaves an old copy running.
- Historical documents (the phase reports and the Phase 0 initiation response) are records of their time and keep
  the name they were written with.

## Consequences
- No data migration and no change for people already using the app other than the new launcher names.
- A few internal names (`tc_*`, `TC_*`) no longer match the product name; they are documented here.
