---
title: Checklists
summary: Split a card into steps, each with a person, a deadline and a reminder, and turn a big step into a card.
keywords: checklist task subtask item progress assign deadline due todo steps tick reminder overdue notification convert card promote automate
---
![A checklist with people and deadlines](checklist.webp)

## Make one

1. Open the card, choose **Add**, then **Checklist**.
2. Give it a title and choose **Add checklist**.
3. Choose **Add an item**, type, and press <kbd>Enter</kbd>. The next item can follow at once.

A card can have several checklists. Their progress shows on the card in the board.

## Work with items

- Tick an item when it is done. **Hide checked items** keeps long lists short.
- **Assign** gives the item to one person. They are told once, and find it in [My work](help:my-work), also if the card itself isn’t theirs.
- **Due date** sets a day and time. The colour and the words show whether it is due soon or overdue.
- The menu of an item has **Edit text**, **Convert to card** and **Delete item**.

## Set a reminder

1. Choose **Due date** on the item and set a day.
2. Under **Reminder**, choose when, from **At the due time** to **1 week before**.
3. Choose **Save**. A small bell marks the item.

![The deadline of an item, with a reminder](item-reminder.webp)

The reminder goes to the person the item is assigned to. If there is none, it goes to the card’s members. When you move the deadline, the reminder moves too. A ticked item doesn’t remind anybody.

If the deadline passes and the item isn’t ticked, its person is told once that it is overdue. If you don’t want any of these messages, untick **Tell me about checklist items: assignments, reminders and overdue ones** at the end of your [notifications](help:activity-and-notifications#notifications).

## Turn an item into a card

When a step grows too big for a checklist:

1. Open the menu of the item and choose **Convert to card**.
2. Check the **Card title** and the **List**. The person and the deadline move to the card, unless you untick them.
3. Choose **Create card**.

![Turning a checklist item into a card](item-to-card.webp)

The item stays in the checklist as a link to its card, and is ticked by itself when the card is complete. So the progress stays right, and nothing has to be done twice. Its menu then has **Remove from checklist**, which leaves the card as it is.

## Let the board do it

An [automation](help:automation) can start when a checklist item is assigned, ticked or overdue, or when every item on a card is done. Two examples:

| To do this | Trigger | Action |
|---|---|---|
| Move finished work on | Every checklist item on a card is done | Move the card to *Review* |
| Raise the alarm | A checklist item becomes overdue | Set the priority to high |

> [!NOTE]
> Deleting a checklist or an item can’t be undone.
