---
title: Known limitations
summary: What this Alpha version can’t do yet.
keywords: limitation alpha missing not supported roadmap known issues two-factor 2fa email mobile offline network import browser
---
This is an Alpha version. It is tested thoroughly, but things may still change. Keep [backups](help:backups).

## Use and access

- It answers only on the computer it runs on. Using it from other computers takes changes to the settings and, for safety, https. That isn’t supported yet.
- It runs on Windows 10 and 11, 64-bit, and isn’t digitally signed.
- It has been tested with browsers based on Chromium, such as Chrome and Edge. Firefox and Safari haven’t been tried.
- There is no app for phones. The pages adapt to small screens.
- It doesn’t work while the server is off.

## Accounts

- There is no second factor for signing in, and no sign-in with other services.
- Your email address can’t be changed.
- An administrator can’t delete or block another person’s account; they can remove the person from workspaces.

## Features

- Emails only for reset links, if a [mail server](help:mail-server) is set up. No messages to your phone or desktop. Notifications appear in the app.
- [Import](help:import-workspace) takes workspaces that Kanban Craft exported, always as a new workspace, and [cards from a CSV file](help:import-csv). Files of other programs, such as Excel, can’t be read directly.
- Imported people are names only. Who does what has to be assigned again.
- Search doesn’t look inside attached files.
- The app is in English only.
- The map doesn’t look up addresses.
- Board templates hold up to 500 cards, and no automations or comments.
- Dates in the calendar can’t be moved with the keyboard.
- No extensions from other makers.

## AI assistants

- [ChatGPT](help:chatgpt) hasn’t been tried with a real account yet, and neither has [Crafty](help:crafty) with a personal ChatGPT plan. With [Organization Claude](help:organization-claude) it has answered real questions; preparing changes was tested with a made-up service.
- Crafty changes one board at a time. From Home and My work it reads several boards and changes nothing. It can’t delete, invite people, or change automations and settings. With your own ChatGPT plan it works only on the computer Kanban Craft runs on.
- Across boards, Crafty was tested with a made-up service, not with a real one yet. It doesn’t see descriptions and comments there, and archived cards aren’t counted. With many thousands of cards, the overview can take a second or two.
- Kanban Craft on a public server hasn’t been tried with any assistant.
