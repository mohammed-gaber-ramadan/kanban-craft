---
title: Import cards from a spreadsheet (CSV)
summary: Turn the rows of a spreadsheet into cards, after choosing what each column is.
keywords: import csv excel spreadsheet google sheets table rows columns mapping tasks bulk add many cards dates semicolon utf-8 duplicate
---
Each row of a CSV file becomes a card on the board. Cards that are there already never change.

![Choosing what each column is](import-csv.webp)

## Import a file

1. In your spreadsheet program, save the table as *CSV UTF-8*. In Excel that is under *Save as*; Google Sheets has *Download*, *Comma-separated values*.
2. Open the board, then **Board menu** (…) and **Import CSV…**.
3. Choose the file, or drop it on the window.
4. Say what is in each column. Usual names are recognized. Choose **Don't import** for what you don't need.
5. Choose **Preview cards** and look at the first cards.
6. Choose the import button.

The file stays as it is; it is read in your browser and isn't kept. One file can have up to 5,000 rows.

## What the file looks like

The first row names the columns. Only a card title is needed:

```text
Title,Description,List,Priority,Due Date
Prepare proposal,Review customer requirements,To Do,High,2027-01-15
Review design,Approve latest screens,In Progress,Medium,2027-01-20
```

**Download this example** saves it as a file to start from. Commas and semicolons both work as separators.

| Column | What to write |
|---|---|
| **Card title** | Any text, up to 512 characters |
| **Description** | Text, also with several lines |
| **List** | The name of a list on the board |
| **Labels** | One or more names, separated by commas |
| **Priority** | low, medium, high or urgent |
| **Assignees** | Full names or email addresses of people on the board |
| **Start date**, **Due date** | Best as `2027-01-15`, or `2027-01-15 14:30` |
| **Completed (yes or no)** | yes or no |
| A custom field | A value that fits it; for a dropdown, one of its choices |

## Lists and labels that aren't on the board

A row without a list goes to the list you choose. If the file names lists or labels that the board doesn't have, you can tick a box to add them. Otherwise those cards go to the chosen list, and unknown labels are left out.

## Dates

A date like `03/04/2027` can mean April or March. If the file doesn't make clear which one, you are asked; nothing is guessed. A due date without a time is due at 5 PM, in your [time zone](help:dates#time-zones).

## People

A card is only assigned when a name or email address fits exactly one person on the board. Everyone else is left out and listed, so that you can assign the card yourself. Nobody is invited, and assigned people get no notifications for imported cards. Board automations don't run either.

## Rows with a problem

The preview names each row and what is wrong with it, by its number in the spreadsheet. Either correct the file and choose it again, or tick the box to leave them out and import the rest. Rows that look like duplicates are pointed out too; you decide whether to leave them out.

At the end you see how many cards were created, what was skipped, and what needs a look. **Download the list** saves that as a CSV file.

> [!WARNING]
> Importing the same file again adds its cards a second time. To add skipped rows later, make a file with only those rows.

## If it doesn’t work

- “This is a spreadsheet, not a CSV file.” An `.xlsx` file can't be read. Save it as CSV UTF-8.
- “The letters in this file can't be read for sure.” It was saved in an older format. Choose *CSV UTF-8* when you save it.
- “More values than columns.” A text with a comma needs quotation marks: `"Paris, Berlin"`. Spreadsheet programs add them by themselves.
- **Import CSV…** isn't in the menu: you can look at this board, but not change it.
- To move a whole workspace, use [Import a workspace](help:import-workspace) instead.
