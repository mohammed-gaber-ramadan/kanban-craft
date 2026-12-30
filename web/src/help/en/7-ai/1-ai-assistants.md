---
title: AI assistants and Kanban Craft
summary: What an assistant can do with your boards, which ones are supported, and how they connect.
keywords: ai mcp assistant claude codex chatgpt connect local hosted model context protocol integration tunnel overview
---
You can let an AI assistant read and update your boards in an ordinary conversation: *What is overdue?*, *Turn these notes into cards*, *Assign it to Priya, due Friday*. It uses the open standard MCP. You don’t need an assistant to use Kanban Craft.

## Which one

| Assistant | Connects with | State |
|---|---|---|
| [Claude Desktop](help:claude-desktop) | A small extension you download here | Works; tried in the real app |
| [Claude Code](help:claude-code) | One command and an access token | Works; tried with the real program |
| [Codex CLI](help:codex) | One command and an access token | Works; tried with the real program |
| [ChatGPT](help:chatgpt) | A tunnel program from OpenAI, and signing in | **Preview**: not yet tried with a real ChatGPT account |

[Crafty](help:crafty) is something else: it is the assistant inside Kanban Craft, on every board. It answers questions, prepares changes for you to confirm, and uses either [Organization Claude](help:organization-claude) (if your administrator enabled it) or your own ChatGPT plan. Connecting one of the assistants above doesn’t connect it, and the other way round.

Other programs that speak MCP over *Streamable HTTP* and can send an access token may work too. They haven’t been tried.

## What it may do

An assistant acts as you. It sees only what you see and can never do more than you can. You decide how much less, with [permissions](help:access-tokens#permissions).

It has 86 tools for workspaces, boards, lists, cards, links between cards, checklists, comments, attachments, custom fields, filters, templates, copies, imports and automations. It can’t manage members, change your account, or remove cards, lists and boards for good.

## What it asks you first

Some things need your own yes: removing something for good, turning an automation on or off, and changing one that is on. The assistant gives you a link. The page behind it says in plain words what would happen, and nothing happens before you choose **Approve**. An approval counts once, for exactly that change, for 15 minutes. If the thing has changed in the meantime, the assistant has to ask again. What is waiting for you is also listed in **Developer integrations**.

An import works the same way: the assistant prepares it, and you choose or look at the file, check the preview and start it yourself.

What an assistant does for you is recorded as yours, with the name of the token or app, such as “via Claude”. People on the board can read that name, so don’t put anything private in it.

> [!WARNING]
> What an assistant reads from your boards is sent to its maker, such as Anthropic or OpenAI, as part of your conversation. Limit the access to the workspaces it really needs.

## On this computer or on a server

Kanban Craft normally runs on your own computer, at an address only this computer can reach. That decides who can connect:

| | On your computer (normal) | On a server with a public https address |
|---|---|---|
| Claude Code, Codex | Directly, on the same computer | With the https address |
| Claude Desktop | With the extension | With the extension and the https address |
| ChatGPT | It runs at OpenAI and can’t reach your computer, so it needs OpenAI’s tunnel | Directly, without a tunnel |
| Sessions that run in the cloud | Can’t connect | Could connect |
| State | This is what has been tested | Prepared, but never tried on a public server |

Kanban Craft never opens your computer to the internet by itself.

## Good first questions

These only read, so nothing can go wrong:

```prompt
Show my Kanban Craft boards, and for each one what is overdue.
```

```prompt
Summarise the board “Website” for my manager: what is finished, what is open, and the deadlines of the next two weeks.
```
