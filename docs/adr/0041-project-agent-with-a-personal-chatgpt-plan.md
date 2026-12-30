# ADR-0041: Crafty (first called the Project Agent), with a person's own ChatGPT plan

Status: accepted as a preview (v0.6.0 Alpha Part 1). Not tried with a real OpenAI account.

> Since [ADR-0043](0043-crafty-prepares-the-person-confirms.md), the Project Agent is called **Crafty** and also prepares changes that the person confirms.

## Context

Kanban Craft can already be controlled from outside: Claude, Codex or ChatGPT connect to `/mcp`. Part 1 adds the other
direction, an assistant *inside* Kanban Craft. It should cost nobody a separate key, and one person's allowance must never
be spent by another.

OpenAI documents a way for this: "Sign in with ChatGPT" with plan usage, for **open-source and locally hosted** apps. Read on
2026-12-28:

| Taken from | What |
|---|---|
| [Overview](https://developers.openai.com/siwc) and [plan usage in open-source apps](https://developers.openai.com/siwc/token-sharing-open-source) | Who may use it: ChatGPT Plus and Pro. Paid or remotely hosted apps have to apply to OpenAI first |
| [Registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) | Registration while signing in, PKCE, state, nonce, the callback on `127.0.0.1` |
| [Accounts and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions), [token reference](https://developers.openai.com/siwc/token-sharing-open-source/token-reference) | Rotating refresh tokens, one client for each account, ending a sign-in |
| [Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference), [errors](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery), [limits of the preview](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) | The list of models, `POST /v1/responses` with `store: false`, the error codes |
| [UI guidelines](https://developers.openai.com/siwc/token-sharing-open-source/ui-ux-guidelines) | The words on the button, the first welcome, "Using ChatGPT plan" and "Manage usage" |

## Decision

**Where it exists.** Only when the server listens on its own computer and every allowed origin is that computer, and only for
a browser there: a request passed on by a proxy or tunnel is refused. Otherwise the page says why and points to the external
assistants. There is no fallback: no API key, no other program's sign-in, no other provider.

**A connection belongs to one person.** The server finds it from who is signed in. No request can name an owner, a
connection, a board's owner or an administrator to select one. The database has row-level security on that table, so even a
faulty query finds nothing of others. One ChatGPT account can be connected to one person here; the check uses a keyed hash of
OpenAI's identifier, made separately for each of OpenAI's workspaces.

**Who a question is for.** Every question carries `signed_in_as`, the person the page was made for. It selects nothing. When it
differs from the session, because somebody else signed in from another tab, the question is refused before anything is read.

**Signing in.** Authorization code with PKCE (S256), state and nonce. The start and the return belong to the same person, the same
session and ten minutes; a return counts once. Because the callback has to be on `127.0.0.1`, where the browser may have no
session cookie, it only hands a two-minute ticket to the page, and the page redeems it with the session. ID tokens are checked for
signature (RS256 with OpenAI's published keys), issuer, audience, time and nonce. Being signed in is not enough: the permission
to use the plan has to be among what was granted.

**Keeping tokens.** AES-256-GCM, bound to the row and the person. The key is in `.data\ai\key.dat`, apart from the database, protected
with DPAPI for the Windows account that runs the server. It is in no backup and no export; a restored backup has no usable
connection, and `after-restore` ends them all. Tokens are never in the browser, addresses, logs or answers of the API.

**What that doesn't do.** The server has to use the tokens, so whoever controls the computer, or the Windows account it runs
under, can get at them. Encryption protects a copied database or backup, not against the operator. The page says so before
connecting. A credential store controlled by each person would need a program on each person's own computer; as this exists only on the
computer Kanban Craft runs on, that person and the operator are usually the same.

**What the agent may do.** Read one board and answer. The request to OpenAI has no tools, so nothing written on a card can make it act.
The server counts; the model doesn't. Only what the person can see goes out: titles, lists, dates, priorities, labels, names, open
checklist items and links, up to 250 cards and 80,000 characters. Descriptions and comments only when ticked. Never files, email
addresses or custom fields, and what looks like a password or key is replaced. The page shows the exact text first. An answer is shown as text;
only references to cards the server sent become links.

**While an answer comes in**, the session, the connection, the switch and access to the board are checked every two seconds and before
every question. Any change ends the request to OpenAI. Nothing is ever repeated by itself: the question returns to the box.

**Credits.** OpenAI doesn't say whether a request used credits somebody bought, so included-only use can't be promised.
Until the person accepts that, the agent sends nothing. There is no word of "free".

**Conversations** are in the server's memory, for one person, session, connection and board, for 30 minutes after the last question. They
aren't in the database, history, exports or logs.

**Administrators** have one switch for the whole installation. They can't see who is connected. For the same reason the security activity log
has no entry about connections: administrators read it.

**Owners as types.** `provider.rs` has two kinds of owner, `Personal` and `System`. The provider for personal plans accepts only
`Personal`, which is made only from the signed-in person's own request. `System` can't be constructed yet; Part 3 may add it.

## New dependencies

| Crate | Licence | For |
|---|---|---|
| `ring` 0.17 (with `untrusted`) | Apache-2.0 and ISC; ISC | Encryption, key derivation, checking signatures |
| `hyper`, `hyper-util`, `http-body-util` 1.x (with `want`, `try-lock`) | MIT | HTTP to OpenAI. `hyper` was already there through Axum |
| `native-tls`, `tokio-native-tls` | MIT or Apache-2.0 | TLS from Windows itself |

A full HTTP client library was left out: it follows redirects and repeats requests by itself, which must not happen here.

## Consequences

- It works on a personal computer and is off on a server for a team. A hosted version needs OpenAI's approval first.
- The provider interface is small on purpose. Personal Claude, API keys and Ollama are proposals (Parts 2 to 4).
- `scripts/ai-standin.mjs` stands in for OpenAI in tests. It follows the documentation, and can be wrong where that is.
- OpenAI calls this a preview. When it changes, connecting or asking fails with a message; boards are not affected.
