---
title: Connect Codex CLI
summary: Keep the token in a variable, add the server with one command, and ask Codex about your boards.
keywords: codex openai cli terminal command config.toml environment variable bearer exec developer
---
## What you need

- [Codex CLI](https://github.com/openai/codex) installed. Tried on Windows with version 0.172.0, not on macOS or Linux.
- Kanban Craft running on the same computer.

## Connect

1. [Create an access token](help:access-tokens#create-one). For everyday work choose **Change cards** and **Run and prepare automations**.
2. Keep it in a variable of your Windows account, with your token in place of `YOUR_TOKEN`:

   ```powershell
   [Environment]::SetEnvironmentVariable("KANBAN_CRAFT_TOKEN", "YOUR_TOKEN", "User")
   ```

3. Open a new terminal, so that it knows the variable, and add the server:

   ```powershell
   codex mcp add kanban-craft --url {{origin}}/mcp --bearer-token-env-var KANBAN_CRAFT_TOKEN
   ```

The command writes this to `.codex\config.toml` in your user folder. You can also add it yourself:

```toml
[mcp_servers.kanban-craft]
url = "{{origin}}/mcp"
bearer_token_env_var = "KANBAN_CRAFT_TOKEN"
```

## Test it

```powershell
codex mcp list
```

It should show `kanban-craft` as *enabled*. This doesn’t contact the server yet; asking something does:

```prompt
Use Kanban Craft to list my boards.
```

## Examples

```prompt
Use Kanban Craft: add a card “Update the changelog” to the Backlog of my board “Website”, with high priority.
```

```prompt
Use Kanban Craft: move the card “Contact form” to Review and comment what changed in the last commit.
```

> [!WARNING]
> `codex exec` runs without asking and changes cards straight away, even with `--sandbox read-only`, which protects only files. For scripts, use a token without permissions, or one that is limited to a single workspace.

## When something doesn’t work

| What you see | What to do |
|---|---|
| Codex has no such tools, or the server failed to start | Is Kanban Craft running at this address? Does `$env:KANBAN_CRAFT_TOKEN` show the token in *this* terminal? If not, open a new one |
| *401*, the token isn’t valid | It is mistyped, revoked or expired. Create a new one and set the variable again |
| *missing_scope* | The token doesn’t allow this. [Create one](help:access-tokens#permissions) that does |

## When the token expires

Create a new one, set the variable again as in step 2, and open a new terminal. The rest stays.

## Disconnect

[Revoke the token](help:access-tokens#when-it-expires-or-you-no-longer-need-it), then remove the entry and the variable:

```powershell
codex mcp remove kanban-craft
[Environment]::SetEnvironmentVariable("KANBAN_CRAFT_TOKEN", $null, "User")
```
