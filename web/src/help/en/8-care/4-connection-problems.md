---
title: Sign-in and connection problems
summary: Forgotten password, ended session, missing board, or an assistant that can’t connect.
keywords: sign in password forgot wrong session ended permission missing board gone authentication 401 403 login failed offline
---
## I can’t sign in

- **Email or password is incorrect.** Check capital letters. If the password is lost, it can’t be reset in this version.
- **Too many attempts. Wait a minute and try again.** Do just that.
- **Registration on this installation is by invitation only.** Ask an owner or admin of a workspace for an [invitation link](help:members-and-roles#invite-people).

## Your session has ended

You are signed out after 14 days without using Kanban Craft, and after 30 days in any case. Sign in again; the page you wanted opens.

## A board or workspace is gone

- It may be archived: look under **Archived boards** on the workspace page.
- It may be private now, or you may have been removed. Ask the owner of the workspace.
- **This item no longer exists or you don't have access to it.** Kanban Craft doesn’t say which of the two, so that nobody can guess names of private boards.

## I can’t change anything

- You may be a [viewer](help:members-and-roles#the-roles) in the workspace or on the board.
- The board or workspace may be archived, and so read-only.

## Changes of others don’t appear

Boards update by themselves. After a break in the connection they catch up within seconds. If not, reload the page.

## An invitation link doesn’t work

It works once, until its date, and only for the address entered in it, if there was one. Ask for a new one. The link also needs the same address as Kanban Craft: a link with `localhost` works only on the computer Kanban Craft runs on.

## An AI assistant can’t connect

Open **Developer integrations** and choose **Test connection**. If that works, the problem is in the settings of the assistant: see [Claude Desktop](help:claude-desktop#when-something-doesnt-work), [Claude Code](help:claude-code#when-something-doesnt-work), [Codex](help:codex#when-something-doesnt-work) or [ChatGPT](help:chatgpt#when-something-doesnt-work).
