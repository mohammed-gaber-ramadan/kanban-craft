# ADR-0045: The Timeline asks before other cards move, and repeats follow a rule

Status: accepted for v0.6.0 Alpha (combined). Changes parts of [ADR-0037](0037-checklist-follow-up-and-card-relations.md) and [ADR-0025](0025-built-in-extensions.md).

## Context

The product owner found the Timeline hard to use: bars jumped while they were pulled, cards with one date couldn't be planned, and a link between
two cards wasn't there because it was "related", not "blocked by". **Show dependencies** then said that no cards were linked. They also asked that
linked cards mind each other's dates, that the Table shows links, that repeating works as in a calendar program, and that time starts with an
estimate.

## Decision

**A bar shows whole days, and exactly those are saved.** Dates stay on the screen from the moment a bar is let go until the server has them, and
changes are saved one after another. The start stops at the end and the end at the start. A card with one date gets both when its bar is moved or
pulled: the start is the whole day, the due time 17:00. Times that were set stay.

**Every link has a line, by default.** Lines need no extension; the switch is remembered per device. Only "is blocked by" affects dates. The
others are drawn without an arrow.

**Full screen covers the page and keeps the rest of the app.** The browser's full screen is asked for the whole page, not for the Timeline
alone, because cards, menus and messages would be hidden otherwise. Where a browser doesn't allow it, the Timeline fills the window. Escape first
belongs to what is open or dragged, then it leaves. What is covered can't be reached with the keyboard. It isn't remembered or part of the address.

**The Timeline asks.** ADR-0037 left out moving dates when a blocker slips. That still never happens by itself. When a person drags a card and
waiting cards no longer fit, they see the new dates of each and choose: move them too, only this card, or cancel. Cards on other boards aren't
moved, completed ones neither. One Undo takes everything back.

**Repeats are one rule in the JSON that was there**, with new optional parts: weekdays, day of the month, or a weekday's place in it, a last day,
and a count that goes down with each card. No migration; rules without them mean what they did. The server and the page count the days with the
same shared cases (`web/src/lib/repeat-cases.json`), so the preview is what happens. A new card is still made when the last one is completed.

**An estimate comes first**, and can be skipped. Logged time has a day, today unless changed.

## Left out

- Critical path, lead and lag times, and automatic planning.
- Repeating without completing: that is what scheduled automations do.
- A running stopwatch.
