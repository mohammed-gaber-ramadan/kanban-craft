---
title: Using each extension
summary: Dependencies, repeating tasks, time, limits per list, votes, calendar and charts, step by step.
keywords: dependency blocker blocked recurring repeat custom weekday every weeks months ends estimate time tracking log hours wip limit vote ics outlook google calendar throughput aging widget
---
First [switch the extension on](help:extensions#switch-one-on) for the board. Then:

## Dependencies and blockers

1. Open the card that has to wait. Choose **Add**, then **Link card**.
2. Under **This card**, choose **is blocked by**, and pick the card that has to be done first.

The waiting card shows **Blocked** until all its blockers are complete. Then its members are told that they can go on. If you mark a blocked card complete, you are warned; you can switch that off in the settings. It is a hint, not a lock.

More about links, previews and the Timeline: [Link cards that belong together](help:linked-cards).

## Repeating tasks

![A repeat rule of your own](repeat.webp)

1. Open a card. Choose **Add**, then **Repeat**.
2. Choose how often. The choices come from the date of the card: if it is due on a Thursday, one of them is every week on Thursday.
3. For anything else, choose **Custom…**: every so many days, weeks, months or years, on the weekdays you pick, and when it ends (never, on a day, or after a number of cards). **Save repeat** keeps it.

The next days are shown before anything happens. When you complete the card, a new one is created with its dates moved on. If you complete it late, the days that have passed are skipped.

To stop, choose **Doesn’t repeat**. To create cards on fixed days whether or not the last one is done, use a [scheduled automation](help:automation).

## Time tracking and estimates

![An estimate, and the time logged so far](time.webp)

1. Open a card. Choose **Add**, then **Time**.
2. Enter how long the card should take and choose **Save estimate**. If you don’t want an estimate, choose **Skip, just log time**. **Cancel** takes the section away again.
3. Each time you have worked on it, choose **Log time**. Enter the time, the day and what was done.

The bar shows how much of the estimate is used and how much is left. **Edit estimate** changes it or removes it; the logged time stays. The table has a column for time, and the dashboard can add it up. There is no running stopwatch.

## Work-in-progress limits

1. Open the ⋯ menu of a list and choose **Work-in-progress limit…**.
2. Enter the most cards the list should have. Leave it empty for no limit.

The head of the list shows, for example, 4/3, and stands out when it is over the limit. In the settings you choose whether moving a card into a full list only warns or asks first.

## Voting

Open a card and choose **Vote**. The number shows on the card, and you can sort by **Votes** in the filter panel and the table.

## Enhanced calendar

In its settings, choose whether weeks start on Monday or Sunday, whether weekends and completed cards are shown, and whether entries are coloured by priority or label.

## Dashboard widgets

Adds to the [Dashboard view](help:six-views#dashboard): cards created and finished per week, how long open cards have been waiting, and estimated against spent time.

## Calendar export

In **Extensions**, choose **Download calendar (.ics)**. Open the file with Outlook, Google Calendar or another calendar program. It is a copy of the dated cards at this moment; later changes aren’t sent. Download it again for a new one.
