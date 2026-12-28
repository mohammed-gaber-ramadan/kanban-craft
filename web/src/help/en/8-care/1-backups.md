---
title: Backups and upgrades
summary: Where your data is, how to back it up, and how to move to a new version.
keywords: backup upgrade update version data folder preserve move computer postgres dump safe verify check export
---
## Where your data is

Everything is in the `.data` folder beside the program: the database, uploaded files and backups. The private passwords of the database are in `.env`. Kanban Craft sends none of it anywhere.

## Make a backup

1. Open the folder of Kanban Craft in the Explorer, type `powershell` in its address bar, and press <kbd>Enter</kbd>.
2. Run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\backup-db.ps1
   ```

Kanban Craft can keep running, and your boards are only read. The backup is checked by loading it into a temporary database. Only when it ends with *Backup verified* is it good.

You find it in `.data\backups`, as three files with the same name:

| File | Holds |
|---|---|
| `….dump` | The database |
| `….attachments.zip` | The uploaded files |
| `….json` | The version, counts and checksums, to check the other two |

> [!TIP]
> Copy all three to another disk from time to time. A backup on the same disk doesn’t help if the disk breaks.

> [!WARNING]
> Keep backups private. They hold every board of everyone, private ones too, email addresses, and scrambled passwords.

## Try it out

A backup is only worth something if it can be loaded. [Restore your data](help:restore-backup) shows how to try that beside your data, without changing anything. Do it once now, and again every few months.

## A backup or an export?

| | Backup | [Export](help:export) |
|---|---|---|
| Holds | The whole installation, with accounts and settings | One workspace |
| Made by | Whoever has access to the computer | Owners and admins of the workspace, on the screen |
| For | Getting everything back after a loss | Keeping a copy, or using the data elsewhere |
| Can be loaded again | Yes, as a whole | Yes, as a [new workspace](help:import-workspace) |

## Move to a new version

1. Double-click `Stop Kanban Craft.bat`.
2. Extract the new version into a new folder.
3. Move the `.data` folder and the `.env` file from the old folder into the new one.
4. Double-click `Start Kanban Craft.bat` in the new folder.

Before it changes your data, the new version makes a backup and checks it. If that fails, it stops, and your data stays as it was.

> [!WARNING]
> Move `.data` and `.env` together. A database without its `.env` can’t be opened, because its passwords are in there.

## Move to another computer

Stop Kanban Craft, copy the whole folder with `.data` and `.env` to the other computer, and start it there. If you only have a backup, [load it there](help:restore-backup#on-another-computer).
