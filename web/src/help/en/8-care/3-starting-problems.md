---
title: Problems when starting
summary: What the messages in the start window mean, and what to do.
keywords: error start fail port in use database could not start build failed log launcher slow blank not reachable antivirus
---
The start window says what is wrong. A copy is in `.data\launcher.log`.

| What you see | What to do |
|---|---|
| *Kanban Craft is already being started in another window* | Wait for the other window |
| *Port 8787 is already used by another program* | Close the program it names. Or change the number in the line `TC_BIND` of the file `.env`, for example to `127.0.0.1:8790`, and start again. The address changes with it |
| The database could not start | Restart the computer and try again. Check that the disk isn’t full, and that no security program has moved files out of `.data` |
| The download fails on the first start | Check the internet connection, or a company firewall. Start again; it goes on where it stopped |
| The backup before an upgrade failed | Your data is unchanged. Usually the disk is full. Make room and start again |
| *A newer version is available, but the running copy is older* | Double-click `Stop Kanban Craft.bat`, then `Start Kanban Craft.bat` |
| *Windows protected your PC* | *More info*, then *Run anyway*. See [Install](help:install) |

## The page says the server isn’t reachable

1. Is Kanban Craft running? Double-click `Start Kanban Craft.bat`; it does no harm if it is.
2. Is the address right? It is normally `http://localhost:8787`.
3. Choose **Try again** on the page.

## The server stops by itself

The file `.data\app.log` holds the reason, in its last lines. When you ask for help, send these lines, but never the file `.env`.
