# Database upgrades and going back

The server updates its database by itself when it starts. The files are in `migrations/`, run in order, each once, and
are never edited afterwards. This page covers the changes since v0.3.0 and the way back; daily backups are in the
[administrator guide](administrator.md#backups).

## What Phase 1G changes

| Migration | Change | Existing data |
|---|---|---|
| 11 `card_start_time` | Column `cards.start_has_time`, default `false` | No stored date changes. Existing starts stay days without a time |
| 12 `access_tokens_and_agents` | Tables `access_tokens` and `agent_requests`; an index for checklist deadlines | Nothing changes |

Both only add. They need no waiting time worth noticing: the rehearsal's figures are in the
Phase 1G report.

## v0.5.0 account security and privacy

| Migration | Change | Existing data |
|---|---|---|
| 15 `account_security_and_privacy` | Profile and deletion columns of `users`; tables `password_resets`, `security_events`, `removed_files`, `workspace_retention`, `retention_runs`; functions for deleting an account and for retention | Nothing changes. Profiles start empty, which shows everything as before. Retention is off everywhere. The security log starts empty: nothing earlier is invented |

It only adds, too. A program of v0.4.0 refuses the upgraded database. Rehearsed from the published v0.4.0 package: every value of
every table was the same afterwards.

## v0.5.0 Smarter Kanban

| Migration | Change | Existing data |
|---|---|---|
| 16 `checklist_follow_up_and_card_links` | Reminder and linked card of checklist items; table `card_links`; functions for notices about items and blockers | Nothing changes. Deadlines that passed before the upgrade send no notice |
| 17 `search_inside_cards_and_shared_filters` | A search column for comments, computed from their text; indexes; `saved_filters.shared` | No text changes. Every saved filter stays private |
| 18 `workspace_import` | Columns for the names of people without an account; table `workspace_imports`; functions that write an import | Nothing changes |
| 19 `card_import` | Table `card_imports` | Nothing changes |
| 20 `quicker_search_inside_cards` | A faster form of a function from 17 | Nothing changes |

They only add. PostgreSQL writes the table of comments once more for number 17; the time depends on how many there are. A program of
v0.4.0 or the internal account-security candidate refuses the upgraded database.

## v0.6.0 Alpha Part 1

| Migration | Change | Existing data |
|---|---|---|
| 21 `assistant_approvals` | Table `agent_approvals`; column `activities.via`, the client a change came through | Nothing changes. Earlier history says nothing about clients |
| 22 `personal_ai_connections` | Table `ai_connections`; column `instance_state.personal_ai` | Nothing is connected |

| 23 `organization_claude` | Settings of Organization Claude, allowed workspaces, `ai_usage` | It starts disabled |

They only add. A program of v0.5.0 refuses the upgraded database.

## v0.7.0 Alpha

| Migration | Change | Existing data |
|---|---|---|
| 24 `crafty_across_workspaces` | Column `ai_usage.several_workspaces`; two functions that count questions to Organization Claude take several workspaces | Nothing changes |

It only adds. A program of v0.6.1 refuses the upgraded database.

## Old start dates

Until now a start was a day. The app stored the midnight of that day in the time zone of whoever chose it, and didn't
record the zone. So the exact meaning of an old start can't be computed.

What happens now: **nothing is guessed.** Old starts keep their stored value and show as a day without a time. When someone
picks a time, that start becomes exact. End dates and checklist deadlines always had a time and need no change.

An old start chosen in a distant time zone can show as the day before or after, exactly as before this change.

If the Product Owner prefers to convert all old starts at once, these are the choices. None is implemented, and each
needs approval, because a wrong guess can't be recognised later:

1. **One zone for everything.** Suitable when everyone was in one place: name the zone and the time of day.
2. **The zone of each person.** Read who set each start from the history and ask those people for their zone.
3. **Leave it** (current behaviour). Only cards that matter get a time, by hand.

## Before upgrading

The start launcher makes a backup by itself before new migrations run, and checks it by restoring it. By hand:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup-db.ps1 -Label before-phase-1g
```

## Going back

There are no “down” migrations. An older program refuses a newer database rather than damaging it, so going back means the
old program **and** the backup from before the upgrade. Anything entered since then is lost, so decide soon after
upgrading.

1. Stop Kanban Craft with `Stop Kanban Craft.bat`, then start only the database: `scripts\db-start.ps1`.
2. Make a backup of the present state too, in case you change your mind.
3. Load the backup from before the upgrade. How depends on the version you go back to:

   - **v0.5.0 or later:** `scripts\restore-db.ps1 -Backup <file> -InPlace` with the older program. See the
     [administrator guide](administrator.md#restore).
   - **Older than v0.5.0** has no restore script. In the folder of the older version, with its `.data` and `.env`, and only the
     database running:

     ```powershell
     . .\scripts\common.ps1; Import-TcEnv
     $env:PGPASSWORD = $env:TC_PG_SUPERUSER_PASSWORD
     $db = Get-TcDatabaseName; $pg = Get-TcPgBin; $port = Get-TcPgPort
     & "$pg\psql.exe" -h 127.0.0.1 -p $port -U postgres -d postgres -c "drop database $db with (force)" -c "create database $db owner tc_owner"
     & "$pg\pg_restore.exe" -h 127.0.0.1 -p $port -U postgres -d $db --no-owner --role=tc_owner .data\backups\<file>.dump
     ```

     Easier: keep the old folder with a copy of `.data` and `.env` until you trust the new version, and just start it again.

4. Start the older version.

## Rehearsing

```powershell
powershell -ExecutionPolicy Bypass -File scripts\rehearse-upgrade.ps1 -CopyOf <database>
```

It works only on throwaway databases:

- fills a new one with the published v0.3.0, upgrades it, and compares every earlier value;
- checks that no old start got a time, and that a new start time can be saved;
- checks that the old program refuses the upgraded database, and works again on the restored backup;
- with `-CopyOf`, also upgrades a copy of that database. The original is only read, and the copy is deleted afterwards.

From a published package, with everything as a person would do it (start, use, stop, move the folder, start the new version):

```powershell
node scripts\rehearse-release-upgrade.mjs <folder of the extracted KanbanCraft-0.4.0-alpha-windows-x64 or 0.5.0>
```
