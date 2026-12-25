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

Other programs that speak MCP over *Streamable HTTP* and can send an access token may work too. They haven’t been tried.

## What it may do

An assistant acts as you. It sees only what you see and can never do more than you can. You decide how much less, with [permissions](help:access-tokens#permissions).

It has 51 tools for workspaces, boards, lists, cards, checklists, comments, attachments and automation buttons. It can’t manage members, change your account, or remove cards, lists and boards for good.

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
