---
title: Automation
summary: Let the board do routine work: rules, schedules, due-date actions and buttons. No code.
keywords: automation rule trigger action condition schedule button butler due date automatic workflow no code
---
Choose **Automation** in the toolbar of a board. Everyone who may edit the board can create automations.

![The automation window, numbered](automation.webp)

1. The kinds of automation, with suggestions, reports and activity below them.
2. The list of what you have, each with a switch, **Test** and **Run now**.
3. **Create** starts a new one.

## The five kinds

| Kind | Runs | Example |
|---|---|---|
| **Rules** | When something happens on the board | A card moves to *Done*: mark it complete |
| **Scheduled** | At set times | Every Friday at 16:00: send me a board summary |
| **Due date** | Before or after a card is due | One day before: notify the card’s members |
| **Card buttons** | When someone presses the button in a card | *Ready for review*: move it and assign the reviewer |
| **Board buttons** | When someone presses the button in the toolbar | *Clean up*: archive all completed cards |

## Make a rule

As an example, a rule that completes cards moved to *Done*:

1. Choose **Rules**, then **Create**.
2. **Choose the trigger:** a card is moved into a list, and the list *Done*. Choose **Next**.
3. **Conditions and actions:** add conditions if it should run only for some cards. Add the action to mark the card complete. Choose **Next**.
4. **Review and save:** read the sentence that describes the rule, give it a name, and choose **Save**. With **Turn it on when saved** it works straight away.

## Try it first

Choose a card under **Card to try it on**, then **Test**. You read what would happen, and nothing changes.

## Buttons

- A card button appears in every card of the board, in its own section. **Add**, then **Card button** in a card takes you there too.
- A board button appears in the toolbar and works on every open card that meets its conditions.

## Examples

| To do this | Choose |
|---|---|
| Give every new card a checklist | **Rules**: a card is added. Action: add a checklist with your items |
| Never forget a deadline | **Due date**: 1 day before. Action: notify the card’s members |
| Clean up each week | **Scheduled**: every Friday. Condition: it is complete. Action: archive the card |
| Send a card on when its steps are done | **Rules**: every checklist item on a card is done. Action: move the card to *Review* |
| Hand work to the tester | **Rules**: a card moves into *Testing*. Action: assign the tester and add a comment |
| Get a weekly report | **Scheduled**: **Weekly board summary**. Action: send me a board summary |

**Suggestions** offers ideas that fit how your board is used. Nothing is created until you save it.

Next: [all triggers, conditions, actions and limits](help:automation-reference).
