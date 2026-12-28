---
title: Automation reference
summary: Every trigger, condition and action, the limits, and what to check when an automation doesn’t run.
keywords: trigger condition action limit troubleshooting failed not running missed schedule placeholder variable reports time zone loop
---
## Triggers of rules

- A card is added, or moved to another list, or into a certain list.
- Someone is assigned to a card or removed from it.
- A label is added or removed.
- The priority or a custom field changes.
- A due date is set.
- A card is marked complete or incomplete.
- A checklist item is assigned, is ticked, or becomes overdue. Or every checklist item on a card is done.
- A comment is added, or one containing certain words.
- A list is added.

## Schedules

**Every day**, **Every weekday**, **On chosen days of the week** or **Once a month**, at a time in the time zone you choose.

**Due date** automations run a number of days or hours before or after a card is due, or at the due time.

## Conditions

A card can be checked for its list, label, person, priority, completion, due date (overdue, today, within a week, set or not set), words in the title or description, and custom fields. Choose whether **all of these** or **any of these** must be true. **Add an either/or group** combines both.

Without a condition, a schedule or board button works on every open card.

## Actions

| About | Actions |
|---|---|
| The card | Move, copy, rename, archive, mark complete or incomplete, add text to the description, set the priority |
| People | Assign, remove, notify |
| Labels and fields | Add or remove a label, remove every label, set a custom field |
| Dates | Set, move or clear the start or due date |
| Checklists | Add a checklist with items, tick or untick every item |
| New work | Create a card, also from a template |
| Board | Sort a list, comment, send a board summary |

Texts can use `{card.title}`, `{card.list}`, `{board.name}`, `{date}`, `{member.name}` and `{trigger.member}`. With a trigger about a checklist item, also `{item.title}`, `{item.member}`, `{item.due}` and `{checklist.name}`. They are filled in when it runs. Notifications and summaries appear in Kanban Craft; no email is sent.

## Whose permissions

An automation runs as the person who created it, with what that person may do now. If they lose access to the board, it turns itself off. The list shows as whom each one runs. The history of a card names the automation too.

## When Kanban Craft was off

Automations run only while Kanban Craft is running. A schedule that was missed runs once after the next start, if it is less than a day late. Older ones are listed as **Missed** in **Reports**.

## Limits

| | |
|---|---|
| Automations on a board | 100 |
| Conditions and actions in one | 20 each |
| Cards changed in one run | 200 |
| Runs of one automation | 500 an hour |
| Automations that set each other off | 5 in a row, then it stops |

## When something doesn’t work

| What you see | What to check |
|---|---|
| Nothing happens | Is it **On**? Is the trigger exactly what happened? Moving a card *within* a list isn’t moving it to another list |
| It runs, but not for this card | Choose **Test** with this card. It says whether the conditions fit |
| **Last run failed** | Open **Activity** in the automation window for the reason. Often a list, label or person no longer exists |
| It turned itself off | Its author may no longer edit the board. Someone who may has to create it again |
| A schedule came at another hour | Check the time zone in the automation |
| Only some cards changed | One run changes at most 200 cards. Run it again, or add a condition |
