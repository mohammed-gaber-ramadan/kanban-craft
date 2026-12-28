---
title: Import a workspace
summary: Load an exported workspace as a new one, after a look at what is in it.
keywords: import load move migrate transfer another computer zip json export file restore copy workspace duplicate members preview warnings validation
---
A file that [Export workspace](help:export) made can become a workspace again, in the same Kanban Craft or in another one. It always becomes a **new** workspace. The ones you have don't change.

![What is in the file, before anything is added](import-workspace.webp)

## Import a file

1. Choose **New workspace** below your workspaces, then **Import workspace…**.
2. Choose the `.zip` or `.json` file, or drop it on the window. Kanban Craft checks it. This adds nothing yet.
3. Look at the numbers, and at **Warnings** when there are any. Change the name if you like.
4. Under **Who are you in this file?** choose yourself, so that your cards stay yours.
5. Choose **Import**. You can close the window; it goes on.
6. Read the result, then open the new workspace.

You can cancel at any moment until it is finished. Then nothing is left behind.

## ZIP or JSON

| | Everything (ZIP) | Data only (JSON) |
|---|---|---|
| Boards, cards, comments, history | Yes | Yes |
| Uploaded files | Yes, each one checked | Only their names |
| Workspace logo | Yes | Yes |

After a JSON import, the uploads are still listed on their cards, with a note that they can't be opened. To bring the files too, export the workspace again as ZIP.

## People and permissions

- You become the owner. Nobody else gets in: no accounts are made and no invitations are sent, even when a name or email address in the file is the same as someone's here. [Invite people](help:members-and-roles) yourself afterwards.
- Private boards stay private. Until you add someone, only you see them.
- Cards and checklist items of other people come in without an assignee. The result lists them, with links, so that you can assign them again.
- Comments and history keep the names they had, marked **imported**. They belong to nobody's account here.

## What doesn't come along

- Passwords, access tokens, AI connections, invitation links and mail settings. An export never holds them.
- Notifications, favorites, saved searches and security activity. They are personal.
- Members and their roles. They are only names in the file.
- [Automatic cleanup](help:data-retention) stays off, whatever it was before.

Automations come in turned off. Look at each one before you turn it on. Nothing runs, and nobody gets a notification, while a workspace is imported.

## Look at the result again

Owners and admins find it in **Workspace settings**, at the end. **Download the list** saves the warnings and open assignments as a CSV file.

## Import, export or backup?

- **Export** makes a file with one workspace.
- **Import** makes a new workspace from such a file.
- A [backup](help:backups) holds everything in this Kanban Craft, accounts and passwords too. It is [restored](help:restore-backup) as a whole and can't be imported here.

## If it doesn’t work

A file that isn't in order is turned down as a whole. Nothing is added, and you can try again as often as you like.

- “This isn't a workspace export.” Choose the file that **Export workspace** made, not a backup and not a CSV file. Cards from a spreadsheet have [their own import](help:import-csv).
- “This export was made by a newer version of Kanban Craft.” Update this one first.
- “The file ends too early” or “The file was changed or damaged after it was exported.” Download or export it again. Don't unpack and pack the ZIP yourself: every file in it has a checksum.
- “You have another import going.” One at a time per person. Open the window again to see how far it is.
- “You imported this file before.” That is only a reminder. If you go on, you get a second workspace; the first one stays as it is.
