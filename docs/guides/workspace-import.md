# Workspace import

Makes a new workspace from a file that [Export workspace](workspace-export.md) made, in the same installation or in another one. From
v0.5.0. The steps on screen are in the Help Center, under *Import a workspace*. This page has the details.

## What can be read

| File | Result |
|---|---|
| ZIP export, format version 1 (v0.4.0 and later) | Everything, with uploaded files |
| JSON export, format version 1 (v0.4.0 and later) | Everything except the uploaded files. They stay listed on their cards, marked as not available |
| An export with a newer format version | Refused, with the advice to update |
| A backup (`.dump`), a CSV file, other programs' files | Refused. For CSV, see [CSV import](csv-import.md) |

The result is always a **new** workspace with new ids. Nothing that exists is changed or merged.

## What comes along

| | |
|---|---|
| Comes along | Boards (private and archived too), lists, cards, descriptions, labels, dates, priorities, checklists with deadlines and links to cards, comments with replies, history, custom fields, dependencies, related and duplicate cards, templates, extensions, theme, logo, logged time |
| Comes along turned off | Automation rules and buttons |
| Only as a name | People other than the importer. Their comments and history keep the name; votes, watching, memberships and roles are left out |
| Left open and listed | Assignments of cards and checklist items to other people |
| Never | Accounts, passwords, invitations, access tokens, connections, notifications, favourites, saved filters, retention settings |

The importer chooses which person in the file they are, or nobody. Assignments, comments and votes of that person become theirs. A
matching name or address never gives anyone access.

## Checks

Before anything is written, the whole file is read and checked:

- the ZIP: names, sizes, encryption, and the SHA-256 of every file in `manifest.json`;
- the document: format, version, all required tables, counts, types, lengths, and that everything a row refers to is there;
- the space: the uploads must fit the limit of a workspace (`TC_WORKSPACE_STORAGE_MB`), and the file may be at most 512 MB larger.

A file that is damaged is refused as a whole, with the table and row where that is known. Single uploads that were already missing or
changed when the export was made (`problems` in the manifest) don't stop it: they are named in the warnings.

While it runs, it can be cancelled. Then, and also after an error or a restart of the server, nothing of it is left. One person can have one
import at a time.

## Limits

- 1,500,000 rows in one file, all tables together.
- The result lists at most 500 warnings and 500 open assignments by name; the numbers are complete.
- A checked file waits for one hour, then it is removed.
- Importing the same file twice makes two workspaces. The preview reminds you.

## For developers

| Call (signed in, no access tokens) | Does |
|---|---|
| `POST /api/workspace-imports?name=<file name>` | Takes the file as the body. Answers 202 with `id` and `status`: `checking`, then `ready` or `refused` |
| `GET /api/workspace-imports`, `GET …/{id}` | How far it is, the preview, the reason of a refusal, the result |
| `POST …/{id}/start` | `{ "name": "…", "me": "<person id>" \| null }`. Status `importing`, then `done` or `failed` |
| `DELETE …/{id}` | Cancels it, or removes the file |
| `GET /api/workspaces/{ws}/import` | The result, later, for owners and admins |

The rules for each table are in `crates/tc-store/src/import.rs`, the files and steps in `crates/tc-http/src/imports.rs`. Tests:
`crates/tc-http/tests/import_api.rs`, `web/e2e/imports.spec.ts`. Decisions: [ADR-0039](../adr/0039-importing-workspaces-and-cards.md).
