# Card details

What the card panel does and how it behaves on different screens. Card Details V2 and Phase 1G; not in a release yet.

## Layout

| Width | Layout |
|---|---|
| 1024 px and more | Panel up to 1216 px wide. Properties in one row, content on the left, comments and activity on the right |
| 640–1023 px | Same header; two tabs, **Details** and **Activity** |
| Below 640 px | Full screen. Back button, tabs, properties under each other; Watch moves into the actions menu (⋯) |

The header stays in view. Each tab remembers where you were, and an unsent comment is kept when you change tabs. On
touch screens the controls are at least 44 px high where the layout allows it.

## Properties

List, priority, members, start, end and labels are changed where they are shown. When there are more labels or
members than fit, **+N more** opens the rest in place and **Show less** folds it again.

**Start and end** each have a day and a time. The picker suggests 09:00 for a start and 17:00 for an end, and names your
time zone. Colleagues elsewhere see the same moment in theirs. A start chosen before times existed shows as a day until
someone picks a time. The same calendar is used for checklist items, the table, bulk changes, custom date fields and
automation.

## Checklists

A card can have several checklists. Each item can have:

- **one person**, chosen from the people who can open the board;
- **one due date and time**, in your own time zone (the picker says which). Everyone sees the same moment in theirs;
- **a reminder** before that, chosen with the date.

The deadline shows as planned, soon, overdue or complete, in words and with an icon. Select the person or the date to
change it; **Clear due date** and **Remove** take it off. The ⋯ menu edits or deletes the item. Someone who loses
access to the board is taken off their items; the items stay.

Items given to you appear in **My work** and on the home page, and items with a deadline in the board's calendar. You are told
when someone gives you an item, at its reminder, and once when it is overdue. A switch at the end of the notification list turns
that off. Automation rules can start from items too.

**Convert to card** in the ⋯ menu makes a card of an item, on any list you can edit. The item stays as a link to it and is ticked
when the card is done.

## Card buttons

A row shows the button's name, what its rule does in words, and **Run**. While it runs, Run can't be pressed again. The
row then says what happened: done, skipped (with the reason) or failed. **Manage automation** opens the automation panel.

## Attachments and location

Attachments are compact rows with name, who added it and when, and size; ⋯ opens, downloads or removes. Location shows
the place and its coordinates. **Open map** opens the board's own Map view, so nothing is sent to another company.

## Adding content

**Add** is at the top of the card, before Watch, Actions and Close, on every screen size. It adds a checklist, an
attachment, a card button, a location, or a section of the board's extensions. On a phone the choices come up from the
bottom. A section that a card can have only once, and already has, is left out. Sections can be folded; the choice is
remembered on this device.

## Relationships

**Add → Link card** says that the card is related to another one, is its duplicate, or has a duplicate; with the extension
*Dependencies and blockers* also that it blocks another or is blocked by it. The section appears only when there is a link. Choosing a
linked card shows a small preview; **Open card** goes there. Cards you can't see are counted, never named.

## Links and other boards

The actions menu copies a link to the card, which works for everyone who can see the board. It also moves the card to
another board of the workspace. Labels are matched by name, people who can't see that board are unassigned, and the values
of the old board's custom fields are removed.

## Who can do what

People with edit rights see every control. Viewers, and everyone on an archived card or board, see the same content
without editing controls. The server checks each change again.

## For developers

`PATCH /api/workspaces/{ws}/boards/{board}/cards/{card}/checklist-items/{item}` accepts, besides `text` and `done`:

| Field | Missing | `null` | Value |
|---|---|---|---|
| `assignee_id` | unchanged | removes the person | id of a person who can see the board, else 422 `not_eligible` |
| `due_at` | unchanged | clears the deadline | RFC 3339 moment with an offset, else 422 `invalid_date` |

The card's `…/dates` takes `start_has_time` besides `start_at` and `due_at`; more in the [REST guide](rest-api.md) and
ADR-0028.

Card data returns `assignee_id`, `assignee_name` and `due_at` for each item. The card's history gains
`checklist_item_assigned`, `checklist_item_unassigned`, `checklist_item_due_set` and `checklist_item_due_cleared`.
`api_version` is 8 or higher.

| File (`web/src`) | What it holds |
|---|---|
| `features/card/CardDetailsPanel.tsx` | Panel, header, tabs, columns |
| `features/card/CardProperties.tsx`, `OverflowList.tsx` | Property row, “+N more” |
| `features/card/Checklists.tsx` | Checklists |
| `components/{DateTimePicker,DateField,TimeField}.tsx` | Date and time picker, plain day and plain time fields |
| `features/card/AddContent.tsx`, `CardActions.tsx` | Add menu, actions menu and dialogs |
| `features/v3/CardButtons.tsx` | Card buttons |
| `lib/calendar.ts`, `lib/overflow.ts`, `lib/media.ts` | Month grid and dates, what fits in a row, screen width |

Tests: `web/e2e/{card-details,phase-1g}.spec.ts`, `web/src/lib/{calendar,overflow}.test.ts`,
`crates/tc-http/tests/checklist_items_api.rs`, `crates/tc-store/tests/checklist_items_upgrade.rs`. Card opening time:
`TC_CARD_SPEED=1 npx playwright test --project=card-speed`, from `web`.
