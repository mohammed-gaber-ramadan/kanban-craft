---
title: Backups and upgrades
summary: Back up everything with one button, or automatically, and move to a new version or computer.
keywords: backup backups automatic schedule daily weekly download zip upgrade update version data folder preserve move computer safe verify check delete export administrator
---
A backup is a complete copy of an installation: every workspace, account, comment and uploaded file. Administrators make and manage them on the screen. Open your account menu, choose **Instance administration**, then **Backups and retention**.

![Backups in the instance administration](backups.webp)

## Make a backup

Choose **Back up now**. People can go on working meanwhile. When it is copied, Kanban Craft loads the copy once to be sure it works, and says so.

## Have backups made automatically

1. Under **Automatic backups**, choose **Every day** or **Every week**.
2. Choose the time, and how many automatic backups to keep. The oldest automatic one makes room; backups you make yourself always stay.
3. Choose **Save**.

If the computer is off at that time, the backup is made when Kanban Craft runs again. If one fails, the page says why and what to do.

## Your backups

Each backup shows when and how it was made, what is in it, and whether it can be loaded:

- **Restore…** goes back to it. [Restore your data](help:restore-backup) explains what happens.
- **Download** makes one ZIP file of it, after you enter your password.
- **Check** makes sure that its files are complete and undamaged.
- **Delete** removes it for good. Your present data stays.

Kanban Craft makes some by itself, too: before an update and before a restore.

## Keep a copy somewhere else

A backup on the same disk doesn’t help when that disk breaks. Choose **Download** now and then, and keep the file on an external drive or another safe place.

> [!WARNING]
> Keep backups private. They hold every board of everyone, private ones too, email addresses, and scrambled passwords.

## Where your data is

Everything is in the `.data` folder beside the program: the database, uploaded files and backups. The private passwords of the database are in `.env`. Kanban Craft sends none of it anywhere, except the board you ask [Crafty](help:crafty) or [another assistant](help:ai-assistants) about.

A backup holds no settings from `.env`, no keys for AI services, and no ChatGPT sign-ins.

## A backup or an export?

| | Backup | [Export](help:export) |
|---|---|---|
| Holds | The whole installation, with accounts and settings | One workspace |
| Made by | Administrators of the installation | Owners and admins of the workspace |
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

## If the page says that backups are made elsewhere

The buttons are there when Kanban Craft runs on Windows with its own database, started with `Start Kanban Craft.bat`. On a server that is set up differently, whoever runs it takes care of backups.
