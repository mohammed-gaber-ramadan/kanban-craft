---
title: Export a workspace
summary: Download everything in a workspace as one file, with or without the uploaded files.
keywords: export download backup json zip data portability copy save checksum gdpr archive
---
Owners and admins can download a copy of a workspace. Nothing in the workspace changes.

![The export in the workspace settings](export.webp)

## Make an export

1. Open **Workspace settings** and find **Export workspace**.
2. Choose what you want:
   - **Everything (ZIP)**: all data and the uploaded files.
   - **Data only (JSON)**: one file. Uploads are listed, but not included. To [load a workspace again](help:import-workspace#zip-or-json) with its files, choose the ZIP.
3. Choose **Export**. You can close the window; it goes on.
4. When it says that your export is ready, choose the download button.

The file waits for one hour, only for you, and is then removed from the computer Kanban Craft runs on. **Remove the file now** does that at once. **Earlier exports** shows who exported what, and when.

> [!WARNING]
> Keep the file private. It holds everything in the workspace, private boards too.

## What is in it

- Workspace, members and roles, branding, and allowed extensions.
- All boards, archived ones too, with lists, labels, custom fields and settings.
- All cards, archived ones too, with descriptions, dates, people, checklists, comments and history.
- Templates and automations. Of personal templates, only your own.
- In the ZIP: every uploaded file, and `manifest.json` with a checksum for each.

Never in it: passwords, access tokens, invitation links, and anything of other workspaces.

## Export or backup?

| | Export | [Backup](help:backups) |
|---|---|---|
| Covers | One workspace | Everything in this Kanban Craft, accounts too |
| For | Moving or copying a workspace, keeping the data | Getting Kanban Craft back after a problem |
| Can be loaded again | Yes, as a [new workspace](help:import-workspace) | Yes, as a whole |

## If it doesn’t work

- **Two other exports are running. Try again in a moment.** Wait until one is finished.
- **The disk is full. Make room, then try again.** An export needs about as much free space as your uploads.
- **This workspace is being exported already.** Someone else has just started one.
