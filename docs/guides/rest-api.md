# REST API: what Phase 1G added

The web app's own API. It is signed in with the browser session, not with an access token; programs and AI clients use
the [MCP endpoint](mcp-integration.md) instead. Changes need the header `X-TC-Request: 1`. Errors look like
`{"error": {"code": "…", "field": "…", "detail": "…"}}`. `GET /api/instance` reports `api_version` **13** in v0.6.0 Alpha (combined).

Nothing was removed or renamed. New answers only have more fields.

## Organization Claude provider (API v13)

Instance administrators only (browser session + CSRF; workspace admins, regular members, and MCP tokens are rejected):

| Call | Does |
|---|---|
| `GET /api/admin/ai-providers` | Safe status, model list/prices, allowed workspaces, limits, monthly/daily usage summary, and last redacted problem |
| `PUT /api/admin/ai-providers` | Save `provider` (`disabled` \| `claude_api`), `default`, `model`, `workspaces`, `limits`, and `revision` |
| `PUT /api/admin/ai-providers/claude/key` | Write-only Developer API key submission (`{ key }`). Rejects Admin API keys and login/session prefixes. Never contacts Anthropic |
| `DELETE /api/admin/ai-providers/claude/key` | Removes the sealed key and immediately disables Organization Claude |
| `POST /api/admin/ai-providers/claude/test` | Sends one tiny probe request to Anthropic (`{ billable_ok: true }`). Explicitly labeled as potentially billable |

`GET /api/workspaces/{ws}/boards/{board}/agent` and `POST /api/workspaces/{ws}/boards/{board}/agent/ask` now support `provider`: `claude_api` or `chatgpt_plan`. Neither silently substitutes for the other.

Across boards (v0.7.0): `POST /api/me/overview` counts the work in a scope, without AI. `POST /api/me/agent/look` says what a question would send, and `POST /api/me/agent/ask` asks it. The scope is `{"workspaces":[],"boards":[],"mine":false,"due":null,"priority":null,"blocked":false}`; empty lists mean everything the person can open. They need a signed-in browser session, not an access token, and change nothing.

## Dates of a card

`PUT /api/workspaces/{ws}/boards/{board}/cards/{card}/dates`

| Field | Meaning |
|---|---|
| `start_at`, `due_at` | RFC 3339 moment with an offset, or `null` |
| `start_has_time` | `true`: the start is exact. `false`: it stands for a day. Left out: as it was on this card; a new start is exact |
| `due_complete`, `reminder_minutes` | As before |

422 `start_after_due` when the start is later than the end. Cards everywhere now also carry `start_has_time`.

## Access tokens

| Call | Does |
|---|---|
| `GET /api/me/tokens` | Your tokens, the possible permissions, the limit, and the state of the MCP endpoint |
| `POST /api/me/tokens` | Creates one. Body: `name`, `scopes`, `workspace_ids` (`null` = all), `expires_in_days` (1, 7, 30, 90, 180, 365 or `null`). Answers `{ token, secret }`; the secret is in no other answer |
| `POST /api/me/tokens/{id}/revoke` | Switches it off for good |

Scopes: `write`, `boards`, `automation`, `delete`. Errors: `invalid_scope`, `invalid_workspaces`, `invalid_lifetime`, 429
`rate_limited`. A token can't call these itself.

## Exporting a workspace

See [Workspace export](workspace-export.md#for-developers).

## Finding cards and deadlines

| Call | Answers |
|---|---|
| `GET /api/workspaces/{ws}/cards` | `{ cards, total }`. Filters: `q`, `board_id`, `list_id`, `label`, `assignee_id`, `unassigned`, `priority`, `completed`, `due_before`, `due_after`, `archived`; `limit` (up to 200), `offset` |
| `GET /api/workspaces/{ws}/checklist-items?due_before=…` | `{ items }`: open items with a deadline before that moment, on cards that aren't archived. Filters: `board_id`, `assignee_id`, `limit` (up to 500) |
| `GET /api/workspaces/{ws}/cards/{card}/locate` | Which board a card is on now, for links to cards that moved |
| `GET /api/my-work`, `GET /api/dashboard` | As before, plus `items`: open checklist items assigned to you |

## Moving a card to another board

`POST /api/workspaces/{ws}/boards/{board}/cards/{card}/transfer` with `{ to_board_id, to_list_id }`, within the workspace, and
only with edit rights on both boards. The card goes to the end of the list. Labels go along by name; people who can't see
the new board are unassigned from the card and its items; checklists, comments, attachments and history stay. Custom fields
belong to a board, so their values are removed for good.
