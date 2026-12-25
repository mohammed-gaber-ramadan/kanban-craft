# ADR-0027: Card Details V2 and one person, one deadline per checklist item

- Status: Proposed — implemented on `feature/card-details-v2`, awaiting PO review
- Date: 2026-12-24

## Context
The card panel had grown one section at a time: a long column of forms, always open, whether used or not. On a phone
the comments sat below everything else. Checklist items could only be ticked, so teams wrote names and dates into the
item text. The Product Owner approved two pictures (desktop and phone) and asked for a responsive card, checklist items
with a person and an exact deadline, and card buttons that say what they do, without losing any existing capability.

## Decision

**Layout**
- It stays the same lazy-loaded side panel, with the same queries and the same real-time updates; only the arrangement
  changes. A header that stays in view, one row of properties edited where they are shown, content on the left and
  comments and activity on the right. Below 1024 px the two columns become two tabs, Details and Activity, which keep
  their scroll position and any unsent comment.
- Optional sections appear when they hold something, and are added from one **Add content** menu.
- Labels and members are measured, not counted: a row shows what fits and a “+N more” button opens the rest in place.
- The board's own functions win where a picture differs from them (list in the
  plan).

**Checklist items**
- Two optional columns on `checklist_items`: `assignee_id` and `due_at` (`timestamptz`, an instant, like card due
  dates). One person per item, as asked; several people remain a card matter.
- The person must be able to see the board. A database trigger checks this only when the person changes, so ticking an
  item never fails because of an older assignment. Losing access to the board or workspace releases the item and keeps
  the item itself.
- People choose the time in their own time zone; the picker names the zone. Everyone sees the same instant in theirs.
- The states overdue, soon, complete and planned use the rules and words of card due dates, with an icon and text, never
  colour alone.
- No notification, reminder or automation is attached to these deadlines. That is a separate decision.

**Date and time picker**
- A small in-house calendar for checklist items: no new dependency. Card start and end dates keep the browser's own
  fields, because replacing those is a separate proposal that is not approved.

**Copies**

| Action | Person and deadline of the items |
|---|---|
| Duplicate a card | Copies title and description only, as before: no checklists |
| Copy a list | Keeps the deadline, and the person if they can see the board |
| Automation “copy card” | Keeps the deadline, and the person if they can still see the board |
| Repeating card | Moves the deadlines along with the card’s dates; keeps the person if they can still see the board |
| Card and board templates | Item texts only |
| Move, archive, restore | Keeps both |

## Consequences
- Migration 10 only adds; existing items keep text, order and progress and start with neither value. An older program
  refuses to start on an upgraded database, so going back means restoring the backup taken before the upgrade.
- The web app needs API version 7 and says so when the server is older.
- The card panel is a larger download on first opening; the first board page keeps its 170 KB budget. A card with
  hundreds of items takes longer to open again. Figures are in the
  completion report.
- Rows of a checklist share one panel and one menu, so more controls per item do not mean more menus in the page.
