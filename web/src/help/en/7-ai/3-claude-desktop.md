---
title: Connect Claude Desktop
summary: Install a small extension, paste a token, and talk to your boards. No commands.
keywords: claude desktop extension mcpb anthropic connector connectors install token windows chat restart
---
## What you need

- Windows 10 or 11, 64-bit, with [Claude Desktop](https://claude.ai/download) installed and signed in.
- Kanban Craft running on this computer.

![The Claude Desktop section of Developer integrations](claude-desktop.webp)

## Install

1. In Kanban Craft, open your account menu, choose **Developer integrations**, and go to **Claude Desktop**.
2. Choose **Create a token**. **Change cards** is enough for cards, assignments and checklists. Add **Manage workspaces and boards** if Claude should create boards. [Copy the token](help:access-tokens#create-one); it is shown only once.
3. Choose **Download Claude Desktop Extension**. You get the file `kanban-craft.mcpb`.
4. Open the file. Claude Desktop shows what the extension does; choose *Install*. It may warn that the extension isn’t from its own directory. That is right: it comes from your Kanban Craft.
5. Paste the token and save. The server address is already right, unless the page here shows another one.
6. Make sure that the extension is switched on.

## Start using it

These three steps are easy to miss:

1. Restart Claude Desktop: quit it completely, also from the icons beside the clock, and open it again.
2. Start a new conversation. One that was already open doesn’t know the new tools.
3. Switch Kanban Craft on for it: open the menu beside the text field, choose *Connectors*, and switch *Kanban Craft* on.

## Test it

First a question that changes nothing:

```prompt
Show my Kanban Craft boards, and for each one what is overdue.
```

Then something that does. Claude asks before it uses a tool:

```prompt
In Kanban Craft, create three cards in the Backlog of my board “Website” for a new contact page: design, text and form. Give each a short description.
```

```prompt
In Kanban Craft, add a checklist “Before launch” with five sensible items to the card “Contact form”, and tick off the first one.
```

```prompt
Who can be assigned on my Kanban Craft board “Website”? Assign the card “Contact form” to me, due Friday at 5 pm.
```

## When something doesn’t work

| What you see | What to do |
|---|---|
| Opening the file does nothing | Update Claude Desktop. Then drag the file into its window under *Settings → Plugins* (*Extensions* in older versions). In a company, extensions may have to be allowed first |
| Claude doesn’t use Kanban Craft | Do the three steps above again, and name Kanban Craft in your question |
| **“Kanban Craft isn’t answering”** | Start Kanban Craft on this computer. The tools come back within seconds |
| **“This access token isn’t valid”** | It was revoked, has expired, or wasn’t copied completely. Create a new one and paste it into the settings of the extension |
| Only one tool, for checking the connection | The address or the token can’t be used. Ask Claude to use that tool; it says what is wrong |
| Claude says it isn’t allowed | The token lacks that permission or workspace, or you do. [Create one](help:access-tokens#permissions) with what you need |
| The page has no download button | Close Kanban Craft and start it with `Start Kanban Craft.bat`, which makes the file |
| It works on the computer, but not in a cloud session | A session that runs in the cloud can’t reach your computer. Use a conversation in the app |

## When the token expires

Create a new token, open the extension’s settings in Claude Desktop, and paste it there.

## Disconnect

1. In Kanban Craft, [revoke the token](help:access-tokens#when-it-expires-or-you-no-longer-need-it). Claude is cut off at once.
2. In Claude Desktop, remove Kanban Craft under *Settings → Plugins*.

Claude Desktop keeps the token in the protected storage of Windows, not in a readable file.
