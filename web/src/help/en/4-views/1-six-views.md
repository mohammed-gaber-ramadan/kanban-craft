---
title: The six views
summary: The same cards as a board, table, calendar, timeline, dashboard or map.
keywords: dependency lines links drag move extend resize start end view kanban table calendar timeline gantt dashboard map chart switch pins week month schedule fullscreen maximize bigger larger present
---
Choose a view in the toolbar of the board. All views show the same cards, stay up to date by themselves, and follow the current [filter](help:filters). The view is part of the address, so you can bookmark it.

## Board

The Kanban view with lists side by side. Drag cards to move them. Best for the daily work.

## Table

![The Table view](table.webp)

One card per line. Select the head of a column to sort. List, priority, due date, completion and custom fields can be changed right in the table. A card with links has a small button under its title that shows them. Best for checking and tidying up many cards.

## Calendar

![The Calendar view](calendar.webp)

- Switch between **Month** and **Week**.
- Drag a card to another day to change its date. Its time of day stays.
- **Unscheduled** holds the cards without a date. Drag them onto a day.

With the keyboard, change dates in the card, the table or the timeline instead. The [Enhanced calendar](help:planning-extensions#enhanced-calendar) extension adds options.

## Timeline

![The Timeline view](timeline.webp)

Each bar runs from the start date to the due date of a card. Choose **Days**, **Weeks** or **Months**, and **Group by** list or member.

| To | Do this |
|---|---|
| Move a card | Drag its bar. It keeps its length |
| Change the start or the end | Drag the left or the right end of the bar |
| Stop while dragging | Press <kbd>Esc</kbd> |
| Take a change back | Choose **Undo** in the message |
| Open the card | Click the bar or its name |
| See more cards at once | Choose **Full screen** |

On the full screen everything works the same, and cards open above it. <kbd>Esc</kbd> or **Exit full screen** brings the rest of the board back. The filters you had set still count.

Bars go from day to day, and the new dates show while you drag. The days you see are the days that are saved. The start can’t be later than the end.

A card with only a start or only a due date is a small dashed bar. Move it or pull one end, and it gets both dates.

With the keyboard, select a bar: the arrow keys move it by a day, with <kbd>Shift</kbd> they change only the end, with <kbd>Ctrl</kbd> only the start.

Lines connect [linked cards](help:linked-cards#see-links-on-the-boards-views). **Show links** turns them off and on. If a card waits for another one, you are asked before dates that don’t fit are saved.

![Lines between linked cards, and the same in words below](dependencies.webp)

## Dashboard

![The Dashboard view](dashboard.webp)

Charts for lists, completion, deadlines, priorities, workload, labels, custom fields and checklists. Select a part of a chart to filter the board by it. More charts come with the [Dashboard widgets](help:planning-extensions#dashboard-widgets) extension.

## Map

![The Map view](map.webp)

Shows cards with a [place](help:card-details#a-place-on-the-map) as pins. To place another card, choose **Place** beside it and click the map.

Normally the map is a plain grid of latitude and longitude, because no outside map service is used. It doesn’t look up addresses. Whoever runs Kanban Craft can add map pictures; no card information is sent for them.
