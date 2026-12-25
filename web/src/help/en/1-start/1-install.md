---
title: Install Kanban Craft
summary: Download, extract, double-click. The first start takes a few minutes, later ones a few seconds.
keywords: setup installation download zip windows requirements smartscreen protected first start
---
## What you need

- Windows 10 or 11, 64-bit.
- About 1 GB of free space.
- An internet connection for the first start only. After that, Kanban Craft works without internet.

You need no administrator rights, no online account and no other program.

## Install

1. Download the file whose name starts with `KanbanCraft` and ends with `windows-x64.zip` from the project's release page.
2. Right-click it, choose *Extract All…*, and pick a folder of your own, such as `C:\KanbanCraft` or your Documents. Don’t use *Program Files*: Kanban Craft keeps its data beside the program, and Windows doesn’t allow that there.
3. Open the folder and double-click `Start Kanban Craft.bat`.
4. Wait. The first start downloads the free PostgreSQL database (about 300 MB) and sets up a private database on your computer. A window shows what it is doing.
5. Your browser opens at `{{origin}}`. [Create the first account](help:first-account).

> [!NOTE]
> *Windows protected your PC* may appear, because this Alpha isn’t digitally signed yet. Choose *More info*, then *Run anyway*. You can avoid it: before extracting, right-click the ZIP, choose *Properties*, and tick *Unblock*.

## Where everything is

| In the folder | What it is |
|---|---|
| `Start Kanban Craft.bat` | Starts Kanban Craft and opens your browser |
| `Stop Kanban Craft.bat` | Stops it. Everything you saved is kept |
| `.data` | Your database, uploaded files and backups |
| `.env` | Settings, with the private database passwords made on the first start |

> [!WARNING]
> Keep `.data` and `.env` private, and never remove them unless you want to lose your boards. See [Backups and upgrades](help:backups).

## If the first start fails

The window says why. The most common reasons are no internet connection and too little free space. Put that right and double-click `Start Kanban Craft.bat` again; it goes on where it stopped. More in [Problems when starting](help:starting-problems).
