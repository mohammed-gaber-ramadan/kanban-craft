# Connect ChatGPT

Work with your boards in ChatGPT conversations on the web. Not in a release yet. Decision record:
[ADR-0031](../adr/0031-chatgpt-oauth-and-secure-tunnel.md).

> **Preview.** Checked with OpenAI's own tunnel program against a stand-in for its service, not yet with a real ChatGPT
> account.

| | |
|---|---|
| Needs | Windows 10 or 11 (64-bit), Kanban Craft running, and being its administrator (the first account) |
| At ChatGPT | An account whose plan and workspace may add custom MCP servers. OpenAI decides that and changes it at times |
| At OpenAI's platform | An organisation where you may create a tunnel and an API key |
| Offers | The same 86 tools as every other client ([list](mcp-tools.md)), as far as you allow |
| Sign-in | OAuth 2.1 on Kanban Craft's own page. ChatGPT doesn't accept a pasted access token |

ChatGPT runs at OpenAI, so it can't reach `localhost`. OpenAI's **Secure MCP Tunnel** solves that: a small program on your
computer connects *out* to OpenAI and picks up ChatGPT's requests. No port is opened and nothing becomes public.

This is ChatGPT working with your boards from **its** app. To ask questions about a board inside Kanban Craft with your ChatGPT plan, see the
[Crafty](administrator.md#crafty-and-personal-chatgpt-plans). They are two separate connections.

## Set up

Everything is on one page: account menu → **Developer integrations** → **ChatGPT**.

1. **Download the tunnel program** (28 MB) with the button. Kanban Craft fetches OpenAI's version 0.0.23 from OpenAI's
   GitHub page and checks its fingerprint before using it.
2. **At OpenAI**, make two things and enter both on the page:
   - a [tunnel](https://platform.openai.com/settings/organization/tunnels), created for the ChatGPT workspace you use. Its
     ID starts with `tunnel_`. If you don't see the page, an owner of the organisation has to give you access;
   - an [API key](https://platform.openai.com/settings/organization/api-keys) of the kind *Restricted*, with *Read* and
     *Use* under *Tunnels* and nothing else.
3. **Start** the tunnel. After a few seconds the page says **Connected to OpenAI**. It starts again together with Kanban
   Craft until you stop it.
4. **In ChatGPT**, open [Plugins](https://chatgpt.com/plugins), choose the plus sign and *Add custom MCP server*. Name:
   `Kanban Craft`. Connection: *Tunnel*, with your tunnel ID. Authentication: *OAuth*. Confirm, choose *Create as a plugin*,
   and install it.
5. **Allow it.** Your browser opens Kanban Craft. Do this on the computer Kanban Craft runs on. Choose what ChatGPT may do,
   in which workspaces and for how long, then **Allow**.
6. **Start a new conversation**, type `@`, choose Kanban Craft and ask.

## First test

Start with a question that changes nothing: “@Kanban Craft Show my boards, and for each one what is overdue.” Then:

- “@Kanban Craft Add a card *Contact form* to the Backlog of my board *Website*, with a short description, then move *Logo*
  to Done.”
- “@Kanban Craft Who can be assigned on *Website*? Assign *Contact form* to me, due Friday at 5 pm.”
- “@Kanban Craft Add a checklist *Before launch* with five sensible items to *Contact form*, and tick off the first one.”
- “@Kanban Craft Which card buttons does the board *Website* have? Press *Ready for review* on *Contact form*.”

**Connected to OpenAI** only says that the tunnel works. Under **Access tokens**, *Last used* on the ChatGPT line shows a
real call.

## What it may do

You choose on the approval page. *Change cards* and *Run automation buttons* are ticked; *Manage workspaces and boards* and
*Delete for good* aren't unless you tick them. Reading is always included. ChatGPT is told for every tool whether it only
reads, changes, or deletes, and which permission it needs. If it lacks one, it can ask you to approve again.

The approval appears under **Access tokens** as *Signed in from ChatGPT*, with the same expiry, workspaces and **Revoke** as
every token. Behind it, ChatGPT gets a secret that works for one hour and is renewed by itself until the approval ends.

## When something doesn't work

| You see | Do this |
|---|---|
| “OpenAI refused the API key” | The key is wrong, no longer exists, or lacks *Tunnels: Read and Use*. Enter a new one; the tunnel uses it at once |
| “OpenAI doesn't know this tunnel” | Check the ID, and that key and tunnel belong to the same organisation |
| “No connection to OpenAI” | Check the internet connection, or a firewall or proxy. It keeps trying |
| No *Add custom MCP server* in ChatGPT | Your plan doesn't offer it, or the administrator of your ChatGPT workspace hasn't allowed it |
| ChatGPT doesn't offer the tunnel | It belongs to another ChatGPT workspace, or is less than a minute old |
| The page to allow access doesn't open | Use a browser on the computer Kanban Craft runs on; the page isn't reachable from elsewhere |
| ChatGPT asks to connect again | The approval was revoked or has expired. Connect again |
| ChatGPT says it isn't allowed | The approval lacks that permission or workspace, or you do. Revoke it, connect again and choose more |

## Stop, disconnect, remove

- **Stop** ends the tunnel until you start it. The approval stays.
- **Revoke** under *Access tokens* ends ChatGPT's access from its next request.
- **Remove** takes the tunnel ID and key off this computer. Also remove the plugin in ChatGPT, and the key and tunnel at
  OpenAI.

## A Kanban Craft with a public https address

No tunnel is needed. The page then shows the address to enter as *Server URL*, and the rest is the same. This is prepared
and covered by automated tests, but no public server has been tried. The address is the first `https://` one in
`TC_ALLOWED_ORIGINS`.

## Safety

- Nothing gets in without the approval: the tunnel only carries requests, and Kanban Craft checks each one.
- The API key is encrypted with Windows' data protection for your Windows account, never shown again, and given to the
  tunnel program only.
- Only the administrator, on the computer itself, can set up, start or stop the tunnel. Approving is up to each person.
- Kanban Craft sends the answer to a sign-in only to `chatgpt.com` or to a program on your own computer.
- What ChatGPT reads from your boards is processed by OpenAI under the terms of your account.
- Text on cards may come from other people. Leave ChatGPT's questions before changes switched on.

## For whoever runs the server

| Setting in `.env` | Meaning |
|---|---|
| `TC_OAUTH_HOSTS` | Sites that may receive a sign-in, besides programs on the same computer. Normally `chatgpt.com` |
| `TC_TUNNEL_PROGRAM` | Another copy of the tunnel program, instead of the downloaded one |
| `TC_MCP=false` | Switches off everything for AI clients, including the tunnel |

`node scripts/verify-chatgpt-tunnel.mjs` runs OpenAI's program against a stand-in for its service, with a database of its
own, from a wrong key to revoking. It contacts OpenAI for nothing but the download.
