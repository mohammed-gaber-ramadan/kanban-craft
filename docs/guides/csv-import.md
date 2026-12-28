# CSV import

Adds the rows of a table to a board as cards. From v0.5.0. For people who can edit the board: **Board menu → Import CSV…**. The steps on
screen are in the Help Center, under *Import cards from a spreadsheet (CSV)*.

## The file

- UTF-8, with or without a byte order mark. Other encodings are refused, because letters would come out wrong without anyone noticing.
- Separated by commas, semicolons or tabs; found by itself.
- The first row holds the names of the columns. Values with a separator, quotation mark or line break stand in quotation marks.
- At most 20 MB and 5,000 rows.

```text
Title,Description,List,Labels,Priority,Assignees,Start Date,Due Date,Completed
Prepare proposal,Review customer requirements,To Do,"Client, Print",High,Avery Quinn,2027-01-10,2027-01-15 14:30,no
Review design,Approve latest screens,In Progress,,Medium,,,2027-01-20,no
```

With semicolons, as many European spreadsheet programs save it:

```text
Aufgabe;Liste;Fällig
Angebot prüfen;To Do;15.01.2027
```

The names of columns are free. Usual ones are recognized; for the others, choose what they are.

## Columns

| Becomes | Accepts |
|---|---|
| Card title (required) | Text up to 512 characters |
| Description | Text, also with several lines and Markdown |
| List | The name of an open list. Unknown ones can be added when you tick it; otherwise the row goes to the chosen list |
| Labels | Names separated by commas. Unknown ones can be added (gray) when you tick it; otherwise they are left out |
| Priority | low, medium, high, urgent, none, or 0 to 4 |
| Assignees | Full names or email addresses separated by commas. Only someone who can open the board, and only when exactly one person fits |
| Start date, due date | `2027-01-15`, `2027-01-15 14:30`, ISO 8601, or day and month in the usual orders |
| Completed | yes/no, true/false, 1/0, x |
| A custom field | A value that fits its type |

- **Dates.** When the file can't settle whether the day or the month comes first, you choose. A start without a time is a day; a due
  date without a time is 5 PM. Times are in the time zone of your profile.
- **Rows with a problem** are listed with their number. Import is possible after you correct the file or tick to leave them out.
- **Possible duplicates** (same title in the file, or already on the board) are pointed out. You decide.

## What happens

Cards are added at the end of their lists, all of them or none. Existing cards never change. The board's activity gets one entry with the
number of cards. Nobody is notified or invited, and no automation runs. The file isn't kept.

Choosing the same file again adds the cards again. Pressing the button twice doesn't: an import has an id and is carried out once.

## For developers

| Call (people who can edit the board) | Does |
|---|---|
| `POST /api/workspaces/{ws}/boards/{board}/card-imports/check` | Checks the rows, adds nothing. Answers `errors` with row and code |
| `POST /api/workspaces/{ws}/boards/{board}/card-imports` | Adds them. 201 with the numbers; the same `id` again gives the same answer |

At most 5,000 rows, 50 new lists and 50 new labels in one call. The reader is `web/src/lib/csv.ts`, columns and values are in
`web/src/features/import/`, the server's checks in `crates/tc-store/src/card_import.rs`. Decisions:
[ADR-0039](../adr/0039-importing-workspaces-and-cards.md).
