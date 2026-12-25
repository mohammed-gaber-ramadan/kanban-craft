---
title: Start and stop Kanban Craft
summary: Two files to double-click. Your data stays where it is.
keywords: launcher run close shut down restart port address bat running background
---
## Start

Double-click `Start Kanban Craft.bat`. It starts the database and the app in the background and opens your browser. The small window closes by itself, and Kanban Craft keeps running.

If Kanban Craft is already running, the same file just opens it in your browser.

> [!TIP]
> Closed the browser tab? Nothing stops. Open `{{origin}}` again, or make a bookmark of it.

## Stop

Double-click `Stop Kanban Craft.bat`. Close it like this before you copy the folder or install a new version. Restarting Windows also stops it; start it again afterwards.

## What happens while it is stopped

- Nobody can open the boards, and AI assistants can’t reach them.
- Automations don’t run. A scheduled one that was missed runs once after the next start, if it is less than a day late. See [Automation reference](help:automation-reference#when-kanban-craft-was-off).

## After an update

If a bar at the bottom says **Finish updating Kanban Craft**, the page is newer than the program that is still running. Double-click `Stop Kanban Craft.bat`, then `Start Kanban Craft.bat`.
