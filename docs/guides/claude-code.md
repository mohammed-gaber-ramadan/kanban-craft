# Connect Claude Code

Tested on Windows with Claude Code 2.1.346 against a running Kanban Craft server.
The same commands apply on macOS and Linux, where they still need verification.

## 1. Start Kanban Craft

Double-click `Start Kanban Craft.bat`, or in PowerShell from the `app` folder:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start.ps1
```

The connection is part of Kanban Craft, so nothing else has to run. The address is normally
`http://localhost:8787/mcp`.

## 2. Create a token

Account menu → **Developer integrations** → **New token**. For everyday work choose *Change cards* and *Run automation
buttons*. Copy the token.

## 3. Connect

In PowerShell or any terminal, with your token in place of `YOUR_TOKEN`:

```powershell
claude mcp add --transport http --scope user kanban-craft http://localhost:8787/mcp --header "Authorization: Bearer YOUR_TOKEN"
```

`--scope user` keeps it in your own Claude Code settings (`.claude.json` in your user folder), for all your projects and out
of every repository. The token is stored there as plain text, like Claude Code's other settings.

## 4. Check it

```powershell
claude mcp list
```

should say `kanban-craft: http://localhost:8787/mcp (HTTP) - ✔ Connected`. In Claude Code, `/mcp` shows the connection and
its tools. Then try:

> Use Kanban Craft to list my boards and tell me what is overdue.

Claude Code asks before it uses a tool the first time.

## Sharing the set-up with a team

Never put a token in a file you commit. Put only its variable name in the project's `.mcp.json`:

```json
{
  "mcpServers": {
    "kanban-craft": {
      "type": "http",
      "url": "http://localhost:8787/mcp",
      "headers": { "Authorization": "Bearer ${KANBAN_CRAFT_TOKEN}" }
    }
  }
}
```

Each person sets their own token once, then opens a new terminal:

```powershell
[Environment]::SetEnvironmentVariable("KANBAN_CRAFT_TOKEN", "YOUR_TOKEN", "User")
```

## When something is wrong

| You see | Do this |
|---|---|
| `Failed to connect`, connection refused | Is Kanban Craft running? Open its address in a browser. Compare port and address with the Developer integrations page |
| `HTTP 401 … isn't valid: it may be mistyped, revoked or expired` | Create a new token, then `claude mcp remove kanban-craft --scope user` and add it again |
| `HTTP 401 … An access token is needed` | The header is missing. In `.mcp.json`: is `KANBAN_CRAFT_TOKEN` set, and the terminal opened after setting it? |
| `HTTP 404 … switched off on this server` | `TC_MCP=false` in the server's `.env` |
| `HTTP 429` | Too many calls or wrong tokens in a minute. Wait a minute |
| A tool is missing, or `missing_scope` | The token doesn't allow it. Create one with that permission |
| A board can't be found | The token may be limited to other workspaces, or you can't see the board yourself |

**Test a token** on the Developer integrations page checks the server and token without Claude Code.

## Disconnect

Revoke the token on the Developer integrations page; that works at once, everywhere. To remove the entry too:

```powershell
claude mcp remove kanban-craft --scope user
```

## More

[From another computer](mcp-integration.md#from-another-computer) · [what to ask](mcp-integration.md#what-you-can-ask) ·
[all tools](mcp-tools.md)
