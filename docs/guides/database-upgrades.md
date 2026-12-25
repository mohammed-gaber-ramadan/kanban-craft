# Database upgrades and going back

The server updates its database by itself when it starts. The files are in `migrations/`, run in order, each once, and
are never edited afterwards. This page covers Phase 1G and the way back; daily backups are in
[local development](local-development.md#backups-and-upgrades).

## What Phase 1G changes

| Migration | Change | Existing data |
|---|---|---|
| 11 `card_start_time` | Column `cards.start_has_time`, default `false` | No stored date changes. Existing starts stay days without a time |
| 12 `access_tokens_and_agents` | Tables `access_tokens` and `agent_requests`; an index for checklist deadlines | Nothing changes |

Both only add. They need no waiting time worth noticing: the rehearsal's figures are in the
Phase 1G report.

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
3. Restore the older backup, with the database name from `.env`:

   ```powershell
   . .\scripts\common.ps1; Import-TcEnv
   $env:PGPASSWORD = $env:TC_PG_SUPERUSER_PASSWORD
   $db = Get-TcDatabaseName; $pg = Get-TcPgBin; $port = Get-TcPgPort
   & "$pg\psql.exe" -h 127.0.0.1 -p $port -U postgres -d postgres -c "drop database $db with (force)" -c "create database $db owner tc_owner"
   & "$pg\pg_restore.exe" -h 127.0.0.1 -p $port -U postgres -d $db --no-owner --role=tc_owner .data\backups\<file>.dump
   ```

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
