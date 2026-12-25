# Connect OpenAI Codex

Tested on Windows with Codex CLI 0.172.0 against a running Kanban Craft server.
macOS and Linux still need verification.

Start Kanban Craft and create a token as described for [Claude Code](claude-code.md#1-start-kanban-craft).

## Connect

Codex reads the token from an environment variable, so it never ends up in a settings file. In PowerShell:

```powershell
[Environment]::SetEnvironmentVariable("KANBAN_CRAFT_TOKEN", "YOUR_TOKEN", "User")
```

Open a **new** terminal, then:

```powershell
codex mcp add kanban-craft --url http://localhost:8787/mcp --bearer-token-env-var KANBAN_CRAFT_TOKEN
codex mcp list
```

The list should show `kanban-craft` as `enabled`, with `Bearer token` under Auth. It doesn't contact the server; asking
Codex something does:

> Use Kanban Craft to list my boards.

The command writes this to `.codex\config.toml` in your user folder; you can also add it by hand:

```toml
[mcp_servers.kanban-craft]
url = "http://localhost:8787/mcp"
bearer_token_env_var = "KANBAN_CRAFT_TOKEN"
```

## In scripts

`codex exec` works without a person watching, and **makes changes without asking**: in our test it moved a card straight
away, even with `--sandbox read-only`, which only covers files on your computer. So let the token set the limits:

- a token without permissions can only read;
- limit the token to the one workspace the script is for;
- leave out *Delete*, unless the script needs it.

## When something is wrong

| You see | Do this |
|---|---|
| Codex says it has no such tools, or the server failed to start | Is Kanban Craft running at that address? Is `KANBAN_CRAFT_TOKEN` set in *this* terminal (`$env:KANBAN_CRAFT_TOKEN`)? |
| 401, `isn't valid` | The token is mistyped, revoked or expired. Create a new one and set the variable again |
| `missing_scope` | The token doesn't allow this. Create one with that permission |

## Disconnect

Revoke the token on the Developer integrations page, then:

```powershell
codex mcp remove kanban-craft
[Environment]::SetEnvironmentVariable("KANBAN_CRAFT_TOKEN", $null, "User")
```
