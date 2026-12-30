# Connect Claude Desktop

Work with your boards in ordinary conversations. You install a small extension once; there are no commands and no
settings files. Not in a release yet. Decision record: [ADR-0030](../adr/0030-claude-desktop-extension.md).

> **Note:** Connecting Claude Desktop over MCP uses your own Claude account and an access token. It is separate from **Organization Claude** (which Crafty, the assistant inside Kanban Craft, can use through a Claude Console Developer API key configured in **Instance administration → AI providers**).

| | |
|---|---|
| Needs | Windows 10 or 11 (64-bit), Claude Desktop, and Kanban Craft running |
| Installs | One program of about 1 MB, kept and removed by Claude Desktop. No Node.js, no Python |
| Offers | The same 86 tools as every other client ([list](mcp-tools.md)), as far as your token allows |
| Tested with | Claude Desktop, by the Product Owner; the extension's program also with the real Claude Code and Codex |

## Install

Everything below is also on the page itself: account menu → **Developer integrations** → **Claude Desktop**.

1. **Create a token.** Select **Create a token**. *Change cards* is enough for cards, assignments and checklists. Add
   *Manage workspaces and boards* if Claude should create boards. Copy the token; it is shown only once.
2. **Download the extension** with **Download Claude Desktop Extension**. You get `kanban-craft.mcpb`.
3. **Open the file.** Claude Desktop shows what the extension does; choose **Install**. If another program opens, drag the
   file into Claude Desktop under **Settings → Plugins** (*Extensions* in older versions). Claude Desktop may warn that the extension isn't from its own
   directory. That is right: it comes from your Kanban Craft.
4. **Paste the token** and save. The server address is already filled in. Change it only if the page shows another one.
5. **Switch the extension on**, start a new chat, and ask something. Claude may ask before it uses a tool; you choose when
   under **Tool permissions** on the extension's page in Claude Desktop.

## What you can ask

- “Show my Kanban Craft boards, and for each one what is overdue.”
- “Create three cards in the Backlog of my board *Website* for a new contact page: design, text and form.”
- “Who can be assigned on the board *Website*? Assign the card *Contact form* to me, due Friday at 5 pm.”
- “Add a checklist *Before launch* with five sensible items to the card *Contact form*, and tick off the first one.”

More ideas: [what you can ask](mcp-integration.md#what-you-can-ask).

## Cowork

A session that runs on your own computer can use the extension: the first real use, on 2026-12-25, came from one
(Claude Desktop named it `local-agent-mode`). One that runs in the cloud can't reach a Kanban Craft on your computer.

## When something doesn't work

| You see | Do this |
|---|---|
| Opening the file does nothing | Update Claude Desktop, then drag the file into **Settings → Plugins**. In an organisation, extensions may have to be allowed first |
| “Kanban Craft isn't answering” | Start Kanban Craft. The tools come back by themselves within about ten seconds |
| “This access token isn't valid” | It was revoked, has expired, or wasn't copied completely. Create a new one and paste it into the extension's settings |
| Only one tool, *Check the connection to Kanban Craft* | The server or the token can't be used. The tool says which, and what to do |
| Claude says it isn't allowed | The token lacks that permission or workspace, or you do. Create a token with what you need |
| Claude doesn't use Kanban Craft | Start a new chat, check that the extension is switched on, and name Kanban Craft in your question |
| The page has no download button | This server has no copy of the extension. **Start Kanban Craft** makes it |

The extension writes what went wrong, never your token, to Claude Desktop's log for it.

## Safety

- Claude acts as you, within the token's permissions and workspaces. The server checks every call.
- Claude Desktop keeps the token in Windows' protected storage. The extension only receives it when it starts, sends it to
  the address you entered and nowhere else, and doesn't follow redirects.
- What Claude reads from your boards goes to Anthropic with your conversation, as in every chat.
- To an address on another computer that starts with `http://`, the token travels unencrypted. See
  [another computer](mcp-integration.md#from-another-computer).
- The file isn't digitally signed. Download it from your own Kanban Craft or its release page; the release page has its
  checksum.

## Update or remove

- **Update:** download the new file and open it. The settings stay.
- **Remove:** Claude Desktop → **Settings → Plugins → Kanban Craft → Uninstall**, then revoke the token.

## For developers

| Part | Where |
|---|---|
| The program | `crates/tc-bridge` (`kanban-craft-mcp.exe`): reads MCP messages from Claude Desktop, posts them to `/mcp`, passes the answers back |
| Extension file | `packaging/claude-desktop/manifest.json` and `icon.png` |
| Build | `scripts/build-extension.ps1` → `target\extension\kanban-craft.mcpb`, copied to `dist\downloads` |
| Release | `scripts/package-release.ps1` puts it in the ZIP and beside it with a checksum |
| Tests | `crates/tc-bridge/tests/stdio.rs`, `web/e2e/claude-desktop.spec.ts`; `catalog.rs` checks that the manifest lists every tool |

After adding a tool, run the tests once with `TC_UPDATE_DOCS=1`: it updates the tool list here and in the manifest.
