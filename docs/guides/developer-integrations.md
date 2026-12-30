# Developer integrations

The page where you let an AI assistant, such as Claude or Codex, work with your boards. Phase 1G; not in a release
yet. Open it from your account menu (top right), or press Ctrl+K and type “Developer integrations”.

This page is for assistants that work with your boards from **their** app over MCP. **Crafty**, the assistant inside Kanban Craft, is separate: it prepares changes for the person to confirm and uses either **Organization Claude** (set up by an administrator under **Instance administration → AI providers**) or your own ChatGPT plan (set up under **My account → AI connections**). None of these connections enables the others.

An assistant acts **as you**. It sees what you see and can never do more than you can. You decide how much less.

## Connection (MCP)

| Line | Meaning |
|---|---|
| Status | Whether this Kanban Craft answers AI clients right now |
| Address | What to give the client. **Copy** copies it |
| Transport, Tools | For programs that ask for it |

The address shows how you opened Kanban Craft. `127.0.0.1` and `localhost` work only on this computer; see
[another computer](mcp-integration.md#from-another-computer).

## Access tokens

A token is a password for one client. Make one for each client and computer, so that you can switch off one alone.

1. Select **New token** and name it after the client and computer, for example “Claude Code, laptop”.
2. Choose what it may do besides reading:

   | Permission | Allows |
   |---|---|
   | Change cards | Edit cards and lists, including Related and Duplicate links, checklist reminders, saved filters, templates and CSV import previews. |
   | Manage workspaces and boards | Manage workspaces and boards, copy boards, configure custom fields and prepare workspace imports. |
   | Run and prepare automations | Run buttons and prepare rules. Turning rules on or off requires approval. |
   | Delete for good | Permanently delete items such as labels, checklists, saved filters, templates and automations. Requires approval. |

3. Choose all your workspaces or only some, and when the token expires.
4. **Copy the token now.** It is shown only this once; Kanban Craft keeps no copy it could show again.

The list shows each token's first characters, permissions, workspaces, expiry, and when and by which program it was last
used. **Revoke** switches a token off at once, for good. You can have 25 active tokens. Revoked and expired ones leave the
list after 90 days.

If a token ends up somewhere it shouldn't, revoke it and make a new one.

## Claude Desktop

A download instead of commands: create a token, download the extension, open it with Claude Desktop, paste the token. The
section also has questions to start with, and what to do when something doesn't work. Windows only. Details:
[Claude Desktop](claude-desktop.md).

## ChatGPT

A guided setup in six steps, with the controls for OpenAI's Secure MCP Tunnel: download, tunnel ID and key, **Start** and
**Stop**, the state of the connection, and what to do when something doesn't work. ChatGPT signs in on a page of Kanban
Craft instead of using a token you paste. Such an approval appears in the list as *Signed in from ChatGPT* and is revoked
there. Only the administrator, on the computer Kanban Craft runs on, sees the tunnel's controls. Not yet tested with a real
ChatGPT account. Details: [ChatGPT](chatgpt.md).

## Claude Code, Codex and other clients

Pick your client and follow the steps; **Copy** fills in your address and, right after creating it, your new token.
Details and solutions: [Claude Code](claude-code.md) · [Codex](codex.md) · [other clients](mcp-integration.md).

## Test a token

**Test connection** takes the same first steps as a client: signs in, lists the tools and uses one that changes nothing.
It says who the token acts for, where, and what it allows, or what is wrong. Leave the field empty to test the token you
just created.

## For whoever runs the server

`TC_MCP=false` in `.env` switches the connection off for everyone; the page then says so. Tokens stay, and work again when
it is switched back on.
