---
title: Restore your data
summary: Bring everything back from a backup, here or on another computer.
keywords: restore load recover backup disaster lost broken disk new computer go back undo replace database attachments administrator
---
> [!WARNING]
> A restore replaces the boards, files and accounts of everyone with the state of the backup. Whatever was done since then is no longer there.

To get back a single card, list or board, you don’t need this. [Look in the archive](help:restore) first.

## Go back to a backup

1. Tell the others that Kanban Craft will be closed for some minutes.
2. Open your account menu, choose **Instance administration**, then **Backups and retention**.
3. Find the backup and choose **Restore…**.
4. Read what will happen, tick that you understand, and enter your password.
5. Choose **Replace the data and restart**, and keep the page open. It shows each step, and says when Kanban Craft is ready.

The backup is checked and loaded beside your data before anything is replaced. If something is wrong with it, nothing changes, and the page says why. Your present data is backed up first, so you can come back to it in the same way.

## Afterwards

- Everyone has to sign in again, with the password from the time of the backup. Reset links stop working.
- Accounts deleted since the backup are deleted again. That is only possible where the data from before is still there, so not on another computer.
- Access tokens and connected apps from the time of the backup work again, also those revoked since. To end all of them, tick **Also end all access tokens and connected apps from that time** before you restore.
- [Organization Claude](help:organization-claude) is off until an administrator enters a key again. Settings in `.env`, such as a mail server, stay as they are.
- The data from before is kept aside on this computer. When all is well, choose **Free the space** below the list of backups.

## On another computer

1. [Install](help:install) the same or a newer version there, start it once, and create an account. The restore replaces it.
2. On **Backups and retention**, open **Keep a copy somewhere else, or move to another computer**. It names the backups folder.
3. Unpack the downloaded ZIP file, so that its files lie directly in that folder, not in one inside it. The backup appears in the list.
4. Go back to it, as above. The new installation keeps its own database passwords.

People who deleted their account after the backup was made are in it again. Ask them to delete it once more, or make a new backup soon after such a deletion.

## When something doesn’t work

| What you see | What to do |
|---|---|
| **The files of this backup are damaged, so it can’t be used. Choose another one.** | Take another copy of the backup. A damaged one is never loaded |
| **This backup was made by a newer version of Kanban Craft. Update Kanban Craft first.** | Install that version first. A backup from an older one is brought up to date by itself |
| **Uploaded files that belong to this backup are missing.** | Unpack all files of the ZIP into the backups folder, not only one |
| **The disk is full. Make room, then try again.** | A restore needs room for a second copy of your data |
| The page stays at the last step | Double-click `Start Kanban Craft.bat`. Your data is safe: either the old or the restored state |

## If Kanban Craft doesn’t start any more

Without the page, whoever looks after the computer can load a backup in PowerShell, in the folder of Kanban Craft:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\restore-db.ps1 -Backup .data\backups\<name>.dump -InPlace
```

If the present data is so broken that it can’t be backed up first, `-NoSafetyBackup` skips that step.
