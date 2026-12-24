# ADR-0024: Automation engine and durable job queue in PostgreSQL

- Status: Accepted for the expanded v0.3.0 Alpha — refines ADR-0011; awaiting PO review
- Date: 2026-12-24

## Context
Automation (rules, scheduled, due-date, card and board buttons) must be durable, time-zone aware, safe against
loops and duplicates, and must never widen anyone's access. The install is a single Windows process with
PostgreSQL; no Redis, Docker or paid service. User-provided scripts or shell commands are not allowed.

## Decision
- **Definitions are data, not code.** An automation is a trigger, an AND/OR condition tree and a list of actions,
  all closed sets validated by the store (at most 20 conditions and 20 actions; 100 automations per board).
  Text actions accept only the safe variables `{card.title}`, `{card.list}`, `{board.name}`, `{date}`,
  `{member.name}` and `{trigger.member}`; anything else stays literal. Nothing is evaluated or executed.
- **Durable queue.** `jobs` rows (kind, payload, attempts, run-after time, unique dedupe key). A trigger on
  activity rows enqueues one job per matching rule; the dedupe key prevents duplicate runs. Scheduled and
  due-date automations store `next_run_at`, computed by `tc_next_run` in the automation's time zone.
- **Lightweight scheduler.** One in-process worker polls every few seconds (`TC_AUTOMATION_POLL_SECONDS`), claims
  jobs with `FOR UPDATE SKIP LOCKED` through SECURITY DEFINER functions that expose only scheduling columns, and
  reclaims jobs stuck for more than 10 minutes. Transient failures retry with exponential back-off (3 attempts);
  failures and skips are written to `automation_runs`. Finished jobs are pruned after 7 days.
- **Missed runs.** A slot missed by less than 24 hours runs once; older slots are recorded as *missed* and the
  schedule moves on to the next slot (no burst of catch-up runs).
- **Loops and limits.** Activity written by a run carries the automation id and depth; jobs deeper than 5 stop
  with a recorded loop warning. A run changes at most `TC_AUTOMATION_MAX_CARDS` cards and a board runs at most
  `TC_AUTOMATION_RUNS_PER_HOUR` automations per hour.
- **Permissions at execution.** Each job runs inside `begin_workspace` (RLS) as the author — for buttons, as the
  person who pressed it — and re-checks edit rights on the board. An author who lost them has the automation
  switched off with a recorded reason. Notifications and reports go only to people who can open the board.
- **Visibility.** The board activity feed and card history show the automation's name. *Test* is a dry run that
  lists what would change; *Run now* is a real run.

## Consequences
- Background work exists for the first time; `TC_AUTOMATION_WORKER=false` turns the worker off (buttons still run).
- The queue is ready for later jobs (email, reminders) without new infrastructure.
- Recurring tasks are a scheduled *create card from template* action, or the repeating-tasks extension.
