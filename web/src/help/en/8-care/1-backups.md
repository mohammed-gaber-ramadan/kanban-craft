---
title: Backups and upgrades
summary: Where your data is, how to back it up, and how to move to a new version.
keywords: backup restore upgrade update version data folder preserve move computer postgres dump safe
---
## Where your data is

Everything is in the `.data` folder beside the program: the database, uploaded files and backups. The private passwords of the database are in `.env`. Kanban Craft sends none of it anywhere.

## Make a backup

1. Open the folder of Kanban Craft in the Explorer, type `powershell` in its address bar, and press <kbd>Enter</kbd>.
2. Run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\backup-db.ps1
   ```

The backup covers the database and the uploaded files, and is checked by loading it into a temporary database. You find it in `.data\backups`. Your boards are only read.

> [!TIP]
> Copy the folder `.data\backups` to another disk from time to time. A backup on the same disk doesn’t help if the disk breaks.

To keep a copy of just one workspace, use an [export](help:export).

## Move to a new version

1. Double-click `Stop Kanban Craft.bat`.
2. Extract the new version into a new folder.
3. Move the `.data` folder and the `.env` file from the old folder into the new one.
4. Double-click `Start Kanban Craft.bat` in the new folder.

Before it changes your data, the new version makes a backup and checks it. If that fails, it stops, and your data stays as it was.

> [!WARNING]
> Move `.data` and `.env` together. A database without its `.env` can’t be opened, because its passwords are in there.

## Move to another computer

Stop Kanban Craft, copy the whole folder with `.data` and `.env` to the other computer, and start it there.

## Load a backup

This replaces everything with the state of the backup, so it isn’t a button. It takes a command of the database, which is in the first lines of `scripts\backup-db.ps1`. Make a new backup first, and ask someone with experience if you are unsure.
