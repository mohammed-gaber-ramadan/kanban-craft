---
title: Access tokens and permissions
summary: Create a token for each assistant, give it only what it needs, and revoke it when you are done.
keywords: token access permission scope expire expiry revoke secret bearer create security test connection api key
---
An access token is a password for one assistant. Claude Desktop, Claude Code and Codex use one; ChatGPT signs in instead.

![Access tokens on the Developer integrations page, numbered](tokens.webp)

1. **New token** creates one.
2. The list shows what each may do, when it expires, and when it was last used.
3. **Revoke** ends one at once.

## Create one

1. Open your account menu and choose **Developer integrations**.
2. Under **Access tokens**, choose **New token**.
3. **Name:** which assistant on which computer, such as *Claude Code, laptop*. Later you will know what to revoke.
4. Choose the [permissions](help:access-tokens#permissions).
5. Choose **All my workspaces, also later ones**, or **Only these**.
6. Choose when it expires. A shorter time is safer.
7. Choose **Create token**, then copy it straight away. It is shown only this once.

> [!WARNING]
> Treat it like a password. Never put it on a card, in a chat, or in a file you share.

## Permissions

Reading is always included. Add only what you need:

| Permission | Allows | Recommended |
|---|---|---|
| **Change cards** | Create, edit, move and archive cards and lists; labels, dates, checklists, comments and attachments | For everyday work |
| **Manage workspaces and boards** | Create, rename, archive and restore them | Only if it should set up boards |
| **Run automation buttons** | Press the buttons a board already has | If you use [buttons](help:automation#buttons) |
| **Delete for good** | Remove checklists, items, comments, attachments and labels | Better not |

To look around safely first, choose none of them. Permissions of an existing token can’t be changed; create a new one.

## Test it without an assistant

Under **Test a token**, paste it, or leave the field empty for the one you just created, and choose **Test connection**. Nothing is changed. You read who the token acts for, where, and what it allows.

## When it expires or you no longer need it

- An expired token stops working. Create a new one and put it into the assistant’s settings.
- **Revoke** cuts an assistant off at once, for good. Do this too if a token was seen by someone else or a computer was lost.
- You can have 25 active tokens.
