---
title: Organization Claude
summary: Let an administrator let Crafty answer with Claude in chosen workspaces, paid through the organization’s Claude API account.
keywords: claude anthropic api key organization workspace budget quota limit spend credits console service account crafty project agent admin billing
---
**Organization Claude** lets an administrator offer [Crafty](help:crafty), the assistant on every board, on Home and on My work, to chosen workspaces without asking every person to connect ChatGPT or bring their own key. It uses the official Claude API directly from the Kanban Craft server and starts **Disabled**.

This is separate from **Claude Desktop**. Connecting **Claude Desktop** uses each person’s own Claude account and an access token over MCP, needs no API key, and never enables **Organization Claude** inside Kanban Craft.

## Before you turn it on

An ordinary Claude login, a Claude Code token, or a browser session cannot be used for **Organization Claude**. You need a Developer API key from the Claude Console.

1. In the Claude Console, open **Workspaces** and create a dedicated workspace for Kanban Craft (for example *Kanban Craft Pilot*), with its own monthly spend limit and rate limits.
2. Open **Billing** in the Console to check whether your organization has included monthly API credits (from a Max, Ultra, or Team plan), purchased credits, or both.
3. Open **API keys** and create a Developer API key scoped to that single workspace — use a service account if your organization allows it. Organization Admin API keys (`sk-ant-admin…`) are refused.

> [!WARNING]
> Available API credits are shared across the Console organization. Anthropic spends included subscriber credits first and then purchased credits. Auto-reload applies to the purchased balance. Kanban Craft cannot restrict calls to included credits only, and a spend limit in the Console is the surest hard cap.

## Set it up in Kanban Craft

Only an administrator of the installation can open **Instance administration** and see **AI providers**. Workspace admins and regular members cannot view or change these settings.

1. Under **Claude API key**, paste your Developer API key and choose **Store key**. Storing it does not contact Anthropic, needs no restart, and clears the field immediately.
2. Choose **Test connection (may cost money)** to send one tiny check request. This is the only setup button that calls Anthropic and may be billed. The result shows whether it worked, which model answered, how long it took and what it cost, or what to do if it didn’t work.
3. Under **Who can use it, and how much**, change **Provider** to **Claude API (organization)**, pick a **Model**, tick the **Workspaces that may use it**, review the **Limits**, and choose **Save**.

When a test worked, it looks like this:

![The result of a test that worked](ai-test.webp)

Optional: tick **Use it as the default in these workspaces** so **Organization Claude** is preselected in Crafty. People with their own ChatGPT plan can still choose **My ChatGPT plan** instead, and neither connection ever steps in for the other.

## Replacing or removing the key

- **Replace key** keeps the current key working until the new key is validated and stored safely.
- **Remove key** stops **Organization Claude** immediately, including any answer that is currently streaming. Disable or revoke the key in the Claude Console as well.
- No key is ever stored in the database, exports, portable backups, logs, or API responses. It is encrypted on the server in `.data\ai\`. Restoring a backup disables **Organization Claude** and clears the stored reference so an administrator must re-enter a key deliberately.

## Privacy and limits

Sharing **Organization Claude** never shares boards, conversations, or individual usage details:

- Every question uses only what the signed-in person can see. On a board, **See exactly what is sent** shows the exact text beforehand.
- A question [across boards](help:crafty#across) reads only workspaces you ticked under **Workspaces that may use it**. Others are left out, even for people who are members there. It counts once against every limit.
- Questions and answers are not saved in usage logs. Administrators see only token counts, question counts, and estimated costs by **Workspace**, **Person**, and **Model** (in UTC).
- Local estimates are based on Anthropic’s published prices from 2026-12-29. Your authoritative bill is on the **Cost** and **Billing** pages in the Claude Console.
- If a call breaks off before Anthropic reports token usage, Kanban Craft keeps the worst-case estimate counted and flags it as unconfirmed.
- When a budget, daily limit, or concurrency limit is reached, calls stop with no automatic retry, top-up, or switching to another provider.

## Use Claude Desktop instead

To work with boards from **Claude Desktop** with your own Claude account and no API key, see [Connect Claude Desktop](help:claude-desktop). On **Instance administration** under **AI providers**, **Use Claude Desktop with Kanban Craft** links straight to **Developer integrations** with a ready example prompt.
