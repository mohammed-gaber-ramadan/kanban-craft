# ADR-0036: A restore is prepared beside the data, then swapped in, and rehearsed in CI

- Status: Implemented in v0.5.0 Alpha.
- Date: 2026-12-27

## Context
Backups existed since v0.1.0 and were checked by loading them into a temporary database. Going back to one was a list of commands
to type. FR-PRV-05 and AC9.3 ask for a documented restore that CI carries out.

## Decision
- **`scripts\restore-db.ps1` without an option only rehearses:** it loads the backup into a new database and folder, checks them, and
  removes them. Trying it is harmless, so people can do it regularly.
- **`-InPlace` prepares everything first.** The backup is loaded, brought up to date and checked beside the running installation. Only
  then the app stops, the present data is backed up, and names are swapped: folders first, both databases in one transaction. A
  journal file lets the next start finish or undo a swap that was interrupted.
- **The person types the name of the database,** or a script passes it. The data from before stays until `-RemoveOld`.
- **Backups describe themselves:** a JSON file beside the dump holds version, counts and SHA-256 checksums. A damaged, incomplete or
  newer backup is refused before anything is touched.
- **Afterwards nobody is signed in,** open recovery links are cancelled, and accounts deleted since the backup are deleted again, as
  far as the database from before still knows them. Access tokens keep working unless `-EndIntegrations` is given, because after an
  ordinary restore people expect their assistants to work. The script says so.
- **Two rehearsals in the quality check** build throwaway installations with their own database servers, fill them through the public
  API, back up, lose and restore, and compare every row and file: one for restoring, one for the upgrade from the published version.

## Not chosen
- `pg_restore --clean` into the live database: a failure in the middle leaves neither the old nor the new state.
- Restoring from the browser: it would need the rights to replace the database inside the web server.
- Encrypted backups: useful, but a lost key means a lost backup. Left to the disk or the backup program for now.

## Consequences
- An in-place restore needs free space for a second copy of the database and the files.
- On another computer the list of deletions since the backup is not known. The administrator guide says what to do.
- `.env`, including mail settings, and the ChatGPT connection of a computer are not in a backup.
