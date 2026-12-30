---
title: Data retention
summary: Have old archived items and old activity deleted automatically.
keywords: retention delete automatically purge clean up archive archived old activity history days gdpr policy permanent deletion
---
Kanban Craft keeps everything until somebody deletes it. If your organisation must not keep things longer than needed, owners and admins can have old ones deleted automatically. This is off until you turn it on.

> [!WARNING]
> What is deleted this way is gone for good. It isn’t in the archive any more, and only [a backup](help:restore-backup) could bring it back.

![Data retention in the workspace settings, numbered](data-retention.webp)

## Turn it on

1. Open **Workspace settings** and find **Data retention**. Tick **Delete archived items** and enter a number of days, from 7 to 3650.
2. Tick **Delete old activity** if you want that, too, with 30 to 3650 days.
3. Read what would be deleted if it ran now. The numbers follow what you type.
4. Tick that you understand, and choose **Turn on these rules**.

The first deletion comes after 24 hours at the earliest, so you can still change your mind. After that it runs about once a day while Kanban Craft is running.

## What is deleted

- Archived items: boards, lists and cards that were archived that long ago, with their comments, checklists and files. Cards in an archived list or board go with it, also those that were never archived themselves.
- Old activity: entries of the history. Cards and comments stay. The dashboard then can’t look back further than that.

Cards that aren’t archived, in lists and on boards that aren’t either, stay. Something you [restore](help:restore) in time stays as well; its days start again if you archive it later.

## Turn it off

Remove both ticks and choose **Turn off automatic deletion**. While the workspace itself is archived, its rules pause.

The page shows who changed the rules last, when they ran, and how much was deleted.

## For the whole installation

Administrators of the installation see the rules of every workspace in one place, with what would be deleted now, under **Instance administration** and **Backups and retention**. Only owners and admins of a workspace can change them.
