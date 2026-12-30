# ADR-0037: Checklist items are followed up, and cards know what they have to do with each other

- Status: Implemented in v0.5.0 Alpha.
- Date: 2026-12-28

## Context
A checklist item could have a person and a deadline, but nobody was told. Cards could block each other (Dependencies extension), but
nothing said "related" or "duplicate", and nobody heard when a blocker was done. The approved scope asks for all of this without new
pages, roles or mandatory steps.

## Decision
**Notices about checklist items**
- One database function, called by the scheduler that already runs every few seconds, finds reminders and deadlines that have come.
  A unique index allows each notice once per person, item and deadline, so restarts and retries can't repeat one.
- **Who:** an assignment tells the new person (never oneself). A reminder goes to the item's person; without one, to the card's
  members; without those, to nobody. "Overdue" goes to the item's person only.
- **No storms:** only the last day counts. Deadlines from before this version, or before an import, stay quiet.
- One switch, at the bottom of the notification list, turns all of them off. No settings page.

**An item can become a card**
- The item stays as a reference. Person, deadline and reminder move to the card, so there is one active copy. A trigger ticks the item
  when the card is complete; it can't be ticked by hand. Deleting the card for good makes it an ordinary item again.
- Asking twice returns the same card.

**Links between cards**
- `card_links` holds "related" (no direction) and "duplicate" (points at one original). What blocks what stays in
  `card_dependencies` and in the extension.
- Two cards have at most one such link. Circles of duplicates or blockers are refused by functions that look at the whole workspace, and
  answer only yes or no.
- A link is visible only to people who can see both cards (row-level security). History never names a card of another board.
- Linking never completes, archives, merges or moves anything.

**"You can continue"**
- Completing a blocker tells the members of the waiting card. One unread notice per waiting card always says how things stand now, so
  finishing five blockers doesn't make five notices. Reopening the blocker takes it back.
- Someone who can't see the blocking card isn't told its name.

## Not chosen
- A notice for every member of a board, or e-mail: too noisy, and mail is not set up everywhere.
- Moving dates automatically when a blocker slips. The Timeline shows the conflict; people decide. (Since [ADR-0045](0045-timeline-asks-and-repeat-rules.md) it also offers to move them.)
- One general "relations" table including blockers: it would have moved existing data for no gain to anybody.

## Consequences
- Exports have one more table and two more columns; the format stays version 1 and older files still fit.
- The scheduler does one more query each round. It uses an index on open deadlines.
