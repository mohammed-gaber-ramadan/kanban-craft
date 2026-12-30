# MCP integration

How AI clients work with Kanban Craft: what they can do, how to connect any client, the rules, and what to check when
something fails. Phase 1G; not in a release yet. Decision records: [ADR-0029](../adr/0029-mcp-endpoint-and-access-tokens.md),
for Claude Desktop [ADR-0030](../adr/0030-claude-desktop-extension.md), and for ChatGPT
[ADR-0031](../adr/0031-chatgpt-oauth-and-secure-tunnel.md).

| | |
|---|---|
| Address | `POST /mcp` on your Kanban Craft address, normally `http://localhost:8787/mcp` |
| Transport | Streamable HTTP, plain JSON answers, no sessions. `GET` isn't offered (405), as the standard allows |
| Protocol revisions | 2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05 |
| Sign-in | `Authorization: Bearer <access token>`, made under [Developer integrations](developer-integrations.md), or OAuth 2.1 |
| Offers | 86 tools ([list](mcp-tools.md)). No resources, prompts or streams |
| Switch off | `TC_MCP=false` in `.env` |

Step-by-step: [Claude Desktop](claude-desktop.md) · [Claude Code](claude-code.md) · [Codex](codex.md) ·
[ChatGPT](chatgpt.md) (preview).

## On your computer, or on a public server

| | On your computer (normal) | With a public https address |
|---|---|---|
| Clients on the same computer | `http://localhost:8787/mcp` | the https address |
| Claude Desktop | the extension | the extension, with the https address |
| ChatGPT, which runs at OpenAI | through OpenAI's Secure MCP Tunnel | directly, as *Server URL* |
| Status | tested, ChatGPT only with a stand-in | prepared; no public server has been tried |

## Other clients

Any client that speaks Streamable HTTP and can send a header works. Many read this form; the place of the file and the
word for the transport differ, so check the client's own documentation:

```json
{
  "mcpServers": {
    "kanban-craft": {
      "type": "http",
      "url": "http://localhost:8787/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

Only Claude Code and Codex were tested. Clients that sign in through a web page (OAuth 2.1) can do that when they run on the
same computer, or on a site named in `TC_OAUTH_HOSTS`. A client that can only start a local program (stdio) can use the one inside the [Claude Desktop extension](claude-desktop.md):
unpack `kanban-craft.mcpb` (it is a ZIP file), and start `server\kanban-craft-mcp.exe` with the environment variables
`KANBAN_CRAFT_URL` and `KANBAN_CRAFT_TOKEN`.

To check a server by hand in PowerShell:

```powershell
$body = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_connection_info","arguments":{}}}'
Invoke-RestMethod http://localhost:8787/mcp -Method Post -ContentType 'application/json' -Headers @{ Authorization = "Bearer YOUR_TOKEN" } -Body $body | ConvertTo-Json -Depth 10
```

## From another computer

Kanban Craft normally answers only on its own computer. To reach it from others, set in `.env`, with the computer's own
address, and start it again:

```
TC_BIND=0.0.0.0:8787
TC_ALLOWED_ORIGINS=http://localhost:8787,http://192.168.1.20:8787
```

Allow the port in the Windows firewall for private networks only. Then open Kanban Craft on the other computer at that
address: the Developer integrations page there shows the right command. This was checked with the server's settings and
address rules, not between two physical computers.

A token sent over plain HTTP can be read by others on the network. Outside a home or office network you trust, put
Kanban Craft behind a web server with HTTPS, and set `TC_COOKIE_SECURE=true` and the `https://` address in
`TC_ALLOWED_ORIGINS`.

## What you can ask

Say it in your own words. These use only tools that exist:

- **Start a project.** “Create a board *Phone app* in the workspace *Studio* with the lists Backlog, In progress, Review
  and Done.”
- **Requirements.** “Turn this specification into cards in Backlog. Give each a description, acceptance criteria as a
  checklist, a priority, and the label *Requirement*. Skip the ones that already exist.”
- **Code review.** “Review my changes. For each confirmed problem create a card with severity as priority, the affected
  files, how to reproduce it, and what to do.”
- **Progress.** “On the card *Sign-in page*, comment what I implemented, tick off the finished checklist items, attach
  the pull request, and move it to Review.”
- **Assign work.** “Who can be assigned on this board? Give *Export* to Dana and the checklist item *Test on a phone* to
  me, due Friday 17:00 Cairo time.”
- **Report.** “Summarise the board *Phone app* for my manager: finished, open, overdue, and the deadlines of the next two
  weeks.”
- **Buttons.** “Which automation buttons does this board have? Press *Approve* on *Set up the project* and tell me what
  changed.”

To link code to a card, attach the pull request, commit, branch or issue as a link. Kanban Craft connects to no
Git service.

## Rules every tool follows

**Names.** A workspace, board, list, card, label or person can be given by id, web address or exact name. When a name fits
several things, the answer is `ambiguous` with the candidates; nothing is picked at random.

**Times.** Either exact with an offset (`2027-01-15T17:00:00+02:00`) or local (`2027-01-15T17:00`) with `timezone`
(`Africa/Cairo`). A date without a time, or a local time without a zone, is refused with an explanation. Answers are in
UTC. Details: [ADR-0028](../adr/0028-dates-times-and-time-zones.md).

**Several at once.** `create_cards`, `update_cards`, `move_cards` and `archive_cards` take up to 50 cards; checklist tools
up to 100 items.

- Everything is checked first. If one entry is wrong, nothing changes and every problem is listed by its place.
- Then each card is saved on its own. A card that fails doesn't undo the others.
- The answer has `requested`, `succeeded`, `failed`, and a result for each entry with id, address and state.

**Repeating safely.** Tools that create something take an `idempotency_key`. The same call with the same key, within 7
days, returns the first result with `replayed: true`. After a partial failure it only finishes what is missing. The same
key with other contents is refused (`key_reused`).

**Deleting.** Needs the *Delete for good* permission and `confirm: true`, for one thing at a time. Cards, lists and boards
are archived, which can be undone; they can't be deleted for good through MCP. Moving a card to another board removes the
values of the old board's custom fields, as it does in the app.

**The person's own approval.** Removing something for good, turning an automation on or off, and changing one that is on
also need a yes from the person, on the website. `confirm: true` is only the model saying so and is never enough:

1. The first call changes nothing and answers `approval_needed` with an `approval_id` and the address of a page.
2. The person opens it, signed in, reads what would happen and chooses *Approve* or *Decline*.
3. The same call again, with the `approval_id`, does it. An approval belongs to one person, one client, one exact request
   and the state the thing had. It counts once and ends after 15 minutes; if anything changed, it is refused as stale.

**Imports.** `start_card_import` and `start_workspace_import` never write cards. They prepare a page where the person picks
the file (or sees the one the client sent to a short-lived upload address), checks columns, counts and problems, and starts
the import. `get_import_status` tells the client how it went. A path or web address is never accepted. Details:
[ADR-0040](../adr/0040-assistant-approvals-and-import-pages.md).

**Who did it.** The history of a card and board says who, and through which client: *via Claude*. That is the name of the
token or app, and everyone on the board can read it.

**Files.** `add_file_attachment` takes the content itself, up to 1 MB. The server never reads files on your computer.

**Answers** come as text and as `structuredContent`. Errors have a stable `code` and a sentence that says what to do.

## Limits

| | |
|---|---|
| Calls | 300 a minute for each token (a bulk call counts once) |
| Wrong tokens | 30 a minute for each address |
| Size of a call | 2 MB; up to 20 messages in one batch |
| Tokens | 25 active for each person, 30 new ones an hour |

## Safety

- A token acts as its owner, within its permissions and workspaces. Removing someone from a board, or their role changing,
  affects their tokens at once.
- Tokens open only `/mcp`. They can't sign in to the app, manage tokens or change accounts.
- The server stores a hash of the token. Its log has the tool's name, the token's id and the time taken, never the token
  or what was written.
- Text on cards may come from other people. An assistant that reads it could be talked into something, so give a client
  only the permissions it needs, and keep your client's questions before changes switched on.
- The history shows the change under the person's name, with *via* and the name of the client.

## When something is wrong

Start with **Test a token** on the Developer integrations page. Then:

| Answer | Meaning |
|---|---|
| No connection | Kanban Craft isn't running, or the address or port is different |
| 401 | Token missing, mistyped, revoked or expired; the answer says which kind |
| 403 “this web page” | A web page on another address tried to connect. Clients that run inside a web page aren't supported |
| 404 “switched off” | `TC_MCP=false` |
| 400 “Unsupported protocol version” | The client speaks a newer or older revision than the ones above |
| 429 | Too many calls. Wait a minute |
| `missing_scope`, `forbidden` | The token, or the person, isn't allowed to do this |

## OAuth 2.1, for developers of clients

A request without a valid token is answered with 401 and `WWW-Authenticate` naming
`/.well-known/oauth-protected-resource/mcp`. From there a client finds the metadata, registers itself at
`/oauth/register`, sends the person to `/oauth/authorize` (PKCE with S256 is required) and exchanges the code at
`/oauth/token`. Secrets last an hour; renewing replaces both. `/oauth/revoke` ends the approval. Scopes: `read`, `write`,
`boards`, `automation`, `delete`; the person may allow less than was asked for.

## For developers

`crates/tc-http/src/mcp`: `mod.rs` (protocol, sign-in, limits), `catalog.rs` (tools and their arguments), `schema.rs`
(checking arguments), `../oauth.rs` (sign-in for programs), `../tunnel.rs` (OpenAI's tunnel program), `tools/` (what they do, through the REST handlers). Tests: `crates/tc-http/tests/mcp_access.rs`
(tokens, permissions, isolation, limits) and `mcp_tools.rs` (the seven workflows above, repeats, partial failures).
`scripts/measure-mcp.mjs` measures response times.
