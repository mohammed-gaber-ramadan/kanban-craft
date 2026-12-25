# ADR-0031: ChatGPT signs in with OAuth 2.1, through OpenAI's Secure MCP Tunnel

- Status: Proposed — implemented on `feature/phase-1g-advanced-mcp-productivity`, awaiting PO review
- Date: 2026-12-25

## Context
ChatGPT connects to an MCP server from OpenAI's computers. A Kanban Craft on someone's own computer can't be reached from
there, and must not be made public. ChatGPT also takes no pasted token: a custom server has OAuth or no sign-in at all, and
no sign-in is out of the question. ADR-0029 had left OAuth for later; this is the reason to do it now.

## Decision

**OAuth 2.1, on top of the access tokens**
- An approval creates an ordinary access token (ADR-0029) marked with the program's name. Permissions, workspaces, expiry,
  the limit of 25, the list and **Revoke** are the same code, so there is no second set of rules.
- The program never sees that token. It gets a secret for one hour and one to renew it. Each renewal replaces both; using
  an old one again ends the approval, as it means someone else has a copy. The database keeps hashes only.
- Authorization code with PKCE (S256 only), bound to program, address, resource and person; valid once, for a short time.
- Programs register themselves (dynamic registration), as ChatGPT expects. Registering gives nothing: a person has to
  approve. Answers go only to `chatgpt.com` (`TC_OAUTH_HOSTS`) or to the same computer.
- The approval page is part of the web app, behind the normal sign-in, and asks what a new access token asks.
  *Delete for good* is never ticked beforehand, whatever the program requests.

**All tools are listed, and marked**
- Clients with a pasted token see only the tools they may use. ChatGPT gets all 51, each with the permission it needs, and
  a missing one is answered so that ChatGPT can ask the person. This is how OpenAI describes it.

**OpenAI's tunnel program, not our own**
- `tunnel-client` 0.0.23 (Apache-2.0), downloaded on request from OpenAI's releases and used only if its SHA-256 is the one
  written in our code. It is not part of our ZIP, which stays small, and nothing is fetched unasked.
- The server starts it, reads its health page, restarts it when it ends, and stops it with itself. It gets a clean
  environment: its own settings and nothing of ours.
- The OpenAI key is encrypted with Windows' data protection. It never leaves the server again, except to that program.
- Only the instance administrator, from the same computer, may control it: it starts a program and holds a key.

**Public servers**
- With an `https://` address in `TC_ALLOWED_ORIGINS`, the same OAuth works without a tunnel, and the page shows the address.

## Alternatives
- *A public address, port forwarding, or another tunnel service.* Makes the app reachable for everyone, or adds a company.
- *An unauthenticated server, or a token in the address.* Anyone who learns the address would have the boards.
- *An outside identity service.* A paid or extra service for something the app's own accounts already do.

## Consequences
- The person needs an OpenAI organisation besides ChatGPT, and may need an administrator there. We can't shorten that.
- The approval page opens in the person's own browser at `localhost`, so approving works only on the computer Kanban Craft
  runs on.
- A new version of OpenAI's program needs a new version number and checksum in `tunnel.rs`, and a run of
  `scripts/verify-chatgpt-tunnel.mjs`.
- Not proven until someone tries it with a real account: that ChatGPT accepts a sign-in page at `http://localhost`. If it
  doesn't, Kanban Craft needs an https address before ChatGPT can be used.
