---
title: Restore your data
summary: For the person who runs Kanban Craft. Try a backup out, or bring everything back from it.
keywords: restore load recover backup rehearsal disaster lost broken disk new computer go back undo replace database attachments
---
You need the files of [a backup](help:backups#make-a-backup). Open PowerShell in the folder of Kanban Craft as you do for making one, and put the name of your backup in place of `<name>`.

## Try it out first

```powershell
powershell -ExecutionPolicy Bypass -File scripts\restore-db.ps1 -Backup .data\backups\<name>.dump
```

This loads the backup into a new database beside yours, checks it, and removes it again. Your boards aren’t changed, and everyone can go on working. It tells you how many workspaces, boards, cards, accounts and files are in it.

## Go back to the backup

> [!WARNING]
> This replaces the boards, files and accounts of everyone with the state of the backup. Whatever was done since then is no longer there.

1. Tell the others that Kanban Craft will be closed for some minutes.
2. Run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\restore-db.ps1 -Backup .data\backups\<name>.dump -InPlace
   ```

3. Type the name of the database when it asks. It is in the question.
4. Double-click `Start Kanban Craft.bat`.

The backup is loaded and checked completely before anything is replaced. If something is wrong, it stops, and your data is as it was. It also backs up the present state first.

The data from before is kept aside. When all is well, free the space:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\restore-db.ps1 -RemoveOld
```

## Afterwards

- Everyone has to sign in again, with the password from the time of the backup. Reset links stop working.
- Accounts deleted since the backup are deleted again. That is only possible where the database from before is still there, so not on another computer.
- Access tokens and connected apps from the time of the backup work again, also those revoked since. Revoke them once more, or add `-EndIntegrations` to the command to end all of them.
- **Settings** in `.env`, such as a mail server, and the ChatGPT connection of this computer aren’t part of a backup and stay as they are.

## On another computer

1. [Install](help:install) the same or a newer version there, and start it once.
2. Copy the three files of the backup into its folder `.data\backups`.
3. Go back to the backup, as above. The new installation keeps its own database passwords.

People who deleted their account after the backup was made are in it again. Ask them to delete it once more, or make a new backup soon after such a deletion.

## When something doesn’t work

| What you see | What to do |
|---|---|
| A file is damaged or incomplete | Take another copy of the backup. A damaged one is never loaded |
| The backup is from a newer version | Install that version first. A backup from an older one is brought up to date by itself |
| Uploaded files are missing | Put the `….attachments.zip` beside the `.dump`. To go on without them, add `-AllowMissingFiles` |
| The present data can’t be backed up, because it is broken | Add `-NoSafetyBackup` |
