# ADR-0029: An MCP endpoint inside the server, opened with personal access tokens

- Status: Proposed — implemented on `feature/phase-1g-advanced-mcp-productivity`, awaiting PO review
- Date: 2026-12-24

## Context
AI clients such as Claude Code and Codex should be able to run projects in Kanban Craft. The request speaks of extending
an existing MCP server, but there was none: the roadmap listed it as paused and not started, and there were no access
tokens either. Both are new here.

## Decision

**Where it runs**
- `POST /mcp` in the same program, port and process as the web app. Nothing extra to install, start or update.
- Streamable HTTP from the MCP standard, without sessions and with plain JSON answers. Protocol revisions 2025-11-25,
  2025-06-18, 2025-03-26 and 2024-11-05.
- Written by hand on the existing web framework (JSON-RPC, a tool list, argument checks). No new dependency.
- `TC_MCP=false` switches it off.

**One set of rules**
- Every tool calls the same REST handlers as the web app, inside the process, as the token's owner. Validation,
  permissions, row-level security, history, automation and live updates are therefore the same. Clients never reach the
  database.
- Automation buttons run in the existing engine, with its conditions and limits.

**Access tokens**
- Personal, named, made under **Developer integrations**. 256 random bits, shown once; the database keeps a SHA-256 hash
  and the first characters. A fast hash is right for a random secret, unlike for a password.
- A token opens `/mcp` and nothing else. It can't manage tokens, change the account or sign in to the web app.
- Reading is always included. `write`, `boards`, `automation` and `delete` are separate, and a token can be limited to
  chosen workspaces. These only ever take away from what the person may do.
- 1 to 365 days, or no expiry as an explicit choice. Revoking works from the next request.

**Tools made for models**
- Things can be named by id, web address or exact name. Several matches return the candidates, never a guess.
- Errors are sentences that say what to do next, with a stable code.
- Bulk calls check everything first, then save card by card, and answer for each one. At most 50 cards or 100 items.
- Everything that creates takes an `idempotency_key`; the server remembers results for 7 days, item by item.
- Deleting for good needs its own permission and `confirm: true`, one thing at a time. There is no bulk delete, and
  boards, workspaces and cards can't be deleted for good this way at all.

**Not done, and why**
- *OAuth sign-in.* A larger project that belongs with the security milestone. Tokens work in every tested client.
  (Added after all for ChatGPT, on top of these tokens: ADR-0031.)
- *Server-sent streams, resources and prompts.* No tool needs them.
- *A command-line (stdio) server.* It would be a second program to install, for clients that nearly all speak HTTP.
  (Later, for Claude Desktop: a small program that only passes messages on, see ADR-0030.)
- *Creating or changing automations.* An agent could give itself lasting effects; people make buttons, agents press them.

## Consequences
- Someone who has a token acts as its owner within its permissions. The page therefore suggests an expiry and one
  token per client, and shows when and by which program each was last used.
- The card's history names the person, not the client. Marking changes made through an AI client is a possible next step.
- Card text is written by people and read by models. The server tells clients to treat it as information, not
  instructions, but can't enforce that: permissions are the real boundary.
- Over plain HTTP on a network, a token can be read on the way. Use HTTPS outside this computer.
