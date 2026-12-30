---
title: Connect Claude Code
summary: One command in a terminal. Then ask Claude Code to use your boards while you code.
keywords: claude code cli terminal command powershell mcp add bearer json developer scope user project
---
## What you need

- [Claude Code](https://claude.com/claude-code) installed. Tried on Windows with version 2.1; the commands are the same on macOS and Linux, but weren’t tried there.
- Kanban Craft running on the same computer.

## Connect

1. [Create an access token](help:access-tokens#create-one). For everyday work choose **Change cards** and **Run and prepare automations**.
2. Run this in PowerShell or any terminal, with your token in place of `YOUR_TOKEN`. The **Developer integrations** page has the same command with your new token already in it.

   ```powershell
   claude mcp add --transport http --scope user kanban-craft {{origin}}/mcp --header "Authorization: Bearer YOUR_TOKEN"
   ```

`--scope user` keeps it in your own settings, for all your projects, and out of every repository. Claude Code stores the token there as plain text.

## Test it

```powershell
claude mcp list
```

The line with `kanban-craft` should say *Connected*. In Claude Code, `/mcp` lists the tools. Then ask something that changes nothing:

```prompt
Use Kanban Craft to list my boards and tell me what is overdue.
```

## Examples

```prompt
Turn this specification into cards in the Backlog of my Kanban Craft board “Website”. Give each a description, acceptance criteria as a checklist, and a priority. Skip the ones that already exist.
```

```prompt
Review my changes. For each confirmed problem create a Kanban Craft card with the affected files, how to reproduce it, and what to do.
```

```prompt
On the Kanban Craft card “Sign-in page”, comment what I implemented, tick off the finished checklist items, and move it to Review.
```

Claude Code asks before it uses a tool for the first time.

## Share the setup with a team

Put this in the `.mcp.json` of the project. It holds no token, only the name of a variable:

```json
{
  "mcpServers": {
    "kanban-craft": {
      "type": "http",
      "url": "{{origin}}/mcp",
      "headers": { "Authorization": "Bearer ${KANBAN_CRAFT_TOKEN}" }
    }
  }
}
```

Everyone sets their own token once, and then opens a new terminal:

```powershell
[Environment]::SetEnvironmentVariable("KANBAN_CRAFT_TOKEN", "YOUR_TOKEN", "User")
```

## When something doesn’t work

| What you see | What to do |
|---|---|
| *Failed to connect* | Is Kanban Craft running? Open `{{origin}}` in a browser. Is the port in the command the same? |
| *HTTP 401*, the token isn’t valid | It is mistyped, revoked or expired. Create a new one, disconnect as below, and connect again |
| *HTTP 401*, an access token is needed | The header is missing. With `.mcp.json`: is the variable set, and the terminal opened after that? |
| *HTTP 404*, switched off | Whoever runs the server has set `TC_MCP=false` |
| *HTTP 429* | Too many calls in a minute. Wait a minute |
| A tool is missing, or *missing_scope* | The token doesn’t allow it. [Create one](help:access-tokens#permissions) that does |
| A board can’t be found | The token may be limited to other workspaces, or you can’t open the board yourself |

## Disconnect

[Revoke the token](help:access-tokens#when-it-expires-or-you-no-longer-need-it). That works at once. Then remove the entry:

```powershell
claude mcp remove kanban-craft --scope user
```

After a token has expired, do this too, and connect again with a new one.
