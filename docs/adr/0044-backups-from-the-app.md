# ADR-0044: Backups and restores from the app

Status: accepted for v0.6.0 Alpha (combined). Builds on [ADR-0036](0036-tested-restore.md), whose scripts still do the work.

## Context

**Backups and retention** showed administrators PowerShell commands to copy. The product owner asked for something professional that needs none.
The scripts are tested and careful: they verify every backup by loading it, restore beside the data first, and keep the old state. What was missing
is a page in front of them, and a schedule.

## Decision

**The server starts the scripts that come with it**; it doesn't do their work a second time. It is possible only where that is safe to say:
Windows, the program's own folder with its `.env` naming *exactly* the database this server uses, and the scripts present. Anywhere else (a
container, a development database, a test) the page says that backups are made elsewhere. `TC_BACKUPS=false` switches it off;
`TC_BACKUP_HOME` names the folder if it isn't the current one.

**One job at a time**, for administrators of the installation in a browser session only. Access tokens and assistants can't reach these pages.

| Action | Guard |
|---|---|
| Back up, check, change the schedule | Administrator |
| Download | Password again; the link works for that administrator only, for 30 minutes |
| Delete a backup | Administrator, with a question first |
| Restore | Password again, and a tick that later work is lost |

Each is recorded in the security activity.

**Automatic backups** are off until somebody chooses daily or weekly, a time and how many to keep. A missed one is made when the server runs
again. Only automatic ones are ever cleared away; those made by hand, before an update or before a restore stay.

**A restore outlives the server.** `restore-from-app.ps1` detaches itself, runs `restore-db.ps1 -InPlace`, starts Kanban Craft again, and leaves
its state in `.data\restore-status.json`. The page follows it through the restart. The scripts' own promise holds: until the swap, nothing has
changed, and the present data is backed up first.

**No upload.** Loading a database file means running what is in it, so it has to be put on the computer by somebody with access to it. A
downloaded ZIP is unpacked into the backups folder, and then appears in the list.

**Retention** has an overview for administrators of every workspace's rules and what would be deleted now. Workspaces they aren't in appear without
a name (as in ADR-0034). Changing the rules stays with owners and admins of the workspace (ADR-0035).

## Consequences

- An administrator needs PowerShell only when Kanban Craft doesn't start any more. The scripts stay for that and for technicians.
- A downloaded backup holds everything of everyone. The page and the help say so.
- Installations on other systems still need their own backups.
- Tests of the page use stand-ins for the scripts; `scripts/rehearse-app-backups.mjs` runs the page with the real ones in a disposable installation, and `scripts/rehearse-restore.mjs` the scripts themselves.
