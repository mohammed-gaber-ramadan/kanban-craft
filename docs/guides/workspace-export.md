# Workspace export: how it works, and the format (version 1)

A copy of one workspace, for safekeeping, for another program, or to [import](workspace-import.md) it as a new workspace. It is **not** a
backup of the installation: accounts, passwords and other workspaces are not in it. For backups, see the
[administrator guide](administrator.md#backups).

## Making one

Workspace **Settings → Export workspace**, for owners and admins. Choose **Everything (ZIP)** or **Data only (JSON)**, then
**Export**. It goes on when you close the window. When it is ready, **Download** it.

- Nothing in the workspace changes. The export shows the workspace as it was at one moment, even if others work meanwhile.
- The file waits on the server's computer for one hour, only for the person who made it, and is then removed. **Remove the
  file now** does it sooner. A restart of Kanban Craft removes it too.
- **Earlier exports** lists who exported what and when, also after the file is gone.
- Two exports can run at the same time, one per workspace.
- It needs free disk space of about the size of the uploads, twice the size of the data.
- An archived workspace can be exported too.

**Keep the file private.** It holds everything in the workspace, private boards included.

Names are `kanban-craft-<workspace>-<YYYYMMDD>-<HHMMSS>Z.zip` or `.json`, with the time in UTC.

## What is in it, and what is not

| In it | Not in it |
|---|---|
| Workspace, theme, logo, members with roles, allowed extensions | Passwords, sessions, access tokens, connected AI clients |
| Boards (private and archived ones too), their members, extensions and settings, lists, labels, custom fields | Open invitations: their links are secrets |
| Cards, archived ones too: descriptions, dates, reminders, priorities, assignees, labels, field values, dependencies, related and duplicate cards, votes, watchers, logged time | Notifications, favourites, recently opened boards, saved filters: they belong to a person |
| Checklists and items with assignees, deadlines, reminders and the cards they became, comments with replies, mentions and edits | The log of automation runs |
| History of cards and boards | Personal templates of **other** people |
| Templates of the workspace, your own personal ones, automation rules and buttons | Anything of another workspace |
| Attachments: links, and details of uploads. The files themselves only in the ZIP | |

People are listed with their name; members of the workspace also with their email address. People who have left have their
name only.

## The ZIP

```
README.txt
workspace.json                       the document below
attachments/<attachment id>/<name>   every uploaded file
manifest.json
```

File names are made safe for every system: characters such as `:` become `_`. The original name is in `workspace.json`.
The folder is the attachment's `id`, so a file is always found by it.

`manifest.json` has the same first fields as the document, and:

| Field | Meaning |
|---|---|
| `counts` | Rows per table, as in the document |
| `files` | `path`, `bytes` and `sha256` of every other file in the ZIP |
| `problems` | Uploads that could not be copied as they were uploaded: `attachment_id`, `name`, and `problem`: `missing` (no file on the server's computer) or `changed` (copied, but its checksum is not that of the upload) |

The SHA-256 of the whole ZIP or JSON file is shown after the export.

## The document

UTF-8 JSON, one row per line, so it can also be read line by line.

```json
{
  "format": "kanban-craft-workspace",
  "format_version": 1,
  "exported_at": "2026-12-25T08:00:00Z",
  "exported_by": { "id": "…", "name": "Avery" },
  "app": { "name": "Kanban Craft", "version": "0.5.0" },
  "workspace": { "id": "…", "name": "Atelier Nord" },
  "files_included": true,
  "logo": { "content_type": "image/png", "sha256": "…", "base64": "…" },
  "data": {
    "people": [ { "id": "…", "name": "Avery", "member": true, "email": "…" } ],
    "workspaces": [ … ],
    "boards": [ … ],
    "cards": [ … ]
  },
  "counts": { "people": 1, "workspaces": 1, "boards": 1, "cards": 1 }
}
```

- `logo` is `null` when there is none.
- The tables in `data`, in this order: `people`, `workspaces` (one row), `workspace_members`, `workspace_extensions`,
  `templates`, `boards`, `board_members`, `board_extensions`, `lists`, `labels`, `custom_fields`, `automations`, `cards`,
  `card_assignees`, `card_labels`, `card_field_values`, `card_dependencies`, `card_links` (from 0.5.0),
  `card_votes`, `card_watchers`, `list_watchers`, `time_entries`, `checklists`, `checklist_items`, `attachments`, `comments`, `activities`. A row refers
  only to tables before its own (or to its own), so they can be read in from top to bottom.
- Tables and columns have the names of the database (see `migrations/`). `workspace_id` is left out, as it is the same on
  every row.
- **Ids** are UUIDs and are kept. A column such as `card_id` or `created_by` holds the id of a row in another table; people
  are in `people`.
- **Times** are ISO 8601 in UTC (`2026-12-25T08:00:00+00:00`). Dates without a time are `YYYY-MM-DD`.
- **Order**: `position` is text. Sorted as plain bytes (not by a language's rules), it gives the order on screen.
- **Descriptions and comments** are Markdown. A mention is stored as `@[Name](user:<id>)`.

### Changes to the format

`format_version` goes up when something is removed or gets another meaning. A new table or column doesn't raise it, so
programs should ignore what they don't know.

## For developers

`crates/tc-store/src/export.rs` names every table and column that is exported and, with a reason, every one that is not. The
test `nothing_in_the_database_is_undecided` compares that with the real database, so a new migration can't be forgotten.
`a_workspace_can_be_put_together_again_from_its_export` reads an export into another empty database and compares both.

| Call (owner or admin) | Does |
|---|---|
| `GET /api/workspaces/{ws}/exports` | `{ exports, keep_minutes }`, newest first, with `status` (`running`, `done`, `failed`, `cancelled`) and `progress` |
| `POST /api/workspaces/{ws}/exports` | `{ "format": "zip" \| "json" }`; answers 202 with the `id`. 409 `export_running` or `export_busy` |
| `GET /api/workspaces/{ws}/exports/{id}/file` | The file, for the person who made it. Continues broken downloads (`Range`) |
| `DELETE /api/workspaces/{ws}/exports/{id}` | Stops it, or removes its file |

Access tokens and AI clients can't export: there is no MCP tool for it, on purpose. See
[ADR-0032](../adr/0032-workspace-export.md).
