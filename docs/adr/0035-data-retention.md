# ADR-0035: Retention is a rule of each workspace, runs in small pieces, and is off by default

- Status: Implemented in v0.5.0 Alpha.
- Date: 2026-12-27

## Context
FR-PRV-03 asks for deleting archived items and activity older than N days, off by default. Deleting is final, may concern
thousands of cards with files, and must not slow down people who are working.

## Decision
- **Each workspace decides for itself.** Its owner and admins set the days: 7 to 3650 for archived items, 30 to 3650 for activity.
  Nobody else, an administrator of the installation included, can turn it on for them.
- **Seen before it is agreed to.** The page counts what would be deleted now, and needs a tick that belongs to exactly these numbers.
  Changing a number takes the tick away.
- **The first run is at least 24 hours after a change** that deletes more, so there is time to change one's mind. Then about once a
  day.
- **What counts as archived:** a card, list or board that was archived itself at least that long ago, and everything inside it. The
  preview says how many cards go that were never archived themselves.
- **In small pieces.** The job queue of the automations (ADR-0024) runs it: 200 cards at a time, 20 seconds at most, then it lets
  others go first. A stopped server goes on where it was. Rows are locked and checked again just before they are deleted, so
  something restored in the meantime stays.
- **Files after rows.** The database notes the files of deleted rows; the server removes them from the disk afterwards and tries
  again if that fails. A file can be left over for a while, but no card ever points to a missing one.
- An archived workspace pauses its rules.
- Who changed the rules is on the page and in the security log. Results are kept as numbers, never with titles.

## Not chosen
- One rule for the whole installation: a team could lose what another needs to keep.
- A trash folder after the archive: the archive is that already.
- A scheduler of its own: the job queue has locking, retries and one worker per job.

## Consequences
- With `TC_AUTOMATION_WORKER=false` retention doesn't run either.
- Dashboards that look back beyond the kept activity show less.
- Deleted items exist in older backups until those are deleted.
