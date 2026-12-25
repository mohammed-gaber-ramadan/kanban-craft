# ADR-0028: Dates, times and time zones

- Status: Proposed — implemented on `feature/phase-1g-advanced-mcp-productivity`, awaiting PO review
- Date: 2026-12-24

## Context
A card's end date and a checklist item's deadline had a time; a card's start was only a day. Dates were entered with the
browser's own fields, which look different in every browser. The Product Owner asked for start times, one calendar and
time picker everywhere, storage in UTC and display in the browser's time zone, without inventing times for old data.

All moments were already stored as `timestamptz`, which PostgreSQL keeps as UTC. The gap was the start date: the app
stored midnight **of the day in the zone of whoever chose it**, and never recorded which zone that was.

## Decision

**Three kinds of date, kept apart**

| Kind | Examples | Stored as | Shown as |
|---|---|---|---|
| Exact moment | Card end, card start with a time, checklist deadline, reminder, history | `timestamptz` (UTC) | In the viewer's own time zone |
| Day without a time | Starts chosen before this change; date custom fields | Start: the old moment plus `start_has_time = false`. Custom field: plain `YYYY-MM-DD` | As a day. Never converted for custom fields |
| Repeating local time | Repeating cards, scheduled automations | Local time plus an IANA zone name | In that zone; stays 09:00 when the clocks change |

**Start times**
- Migration 11 adds `cards.start_has_time`, `false` for every existing card. No stored date changes.
- An old start keeps showing as a day until someone chooses a time. The person who chooses knows what was meant; the
  database doesn't.
- New starts are exact. The picker suggests 09:00 for a start and 17:00 for an end, and both can be changed.
- A start can't be after the end. A day-only start counts from the midnight it is stored as.
- A request that leaves `start_has_time` out keeps what the card had, so older callers don't change its meaning.

**Input**
- The API takes RFC 3339 moments with an offset, and refuses anything else.
- The MCP tools also take a local time together with an IANA zone, converted by PostgreSQL's zone data. A local time
  without a zone, or a date without a time, is refused with an explanation, never guessed.
- A local time that the clocks skip in spring is refused. One that happens twice in autumn means the later one on the
  server; the browser's picker uses the first. Both are exact once saved.

**One picker**
- An in-house calendar with typed date, segmented time, month and year, 12 or 24 hours as the browser's language has
  it, full keyboard use, and the zone's name. It replaced every native date and time field: card start and
  end, checklist items, table cells, bulk changes, custom date fields and their filters, and automation times and values.
- No new dependency. It loads with the parts that need it, not with the first board page.

## Consequences
- People in different zones see the same moment with different clock times, which is right for meetings and deadlines.
- An old day-only start chosen far away can still show as the day before or after, as it always did. Choosing a time
  fixes it. Guessing the zone for all cards at once would need the Product Owner's approval; the options are in the
  [upgrade guide](../guides/database-upgrades.md#old-start-dates).
- Tests run the browser in Cairo and New York, and the server on both sides of a clock change.
