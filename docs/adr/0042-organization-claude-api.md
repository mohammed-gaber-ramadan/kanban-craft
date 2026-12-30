# ADR-0042: Organization-funded Claude for Crafty (first called the Project Agent)

Status: accepted for v0.6.0 Alpha (combined release candidate). Tested against a stand-in (`scripts/claude-standin.mjs`); not yet tried with a live Anthropic API key.

> Since [ADR-0043](0043-crafty-prepares-the-person-confirms.md), the Project Agent is called **Crafty** and also prepares changes that the person confirms.

## Context

[ADR-0041](0041-project-agent-with-a-personal-chatgpt-plan.md) added a read-only Project Agent inside Kanban Craft powered by a person's own ChatGPT plan. That route is limited to a single person's own computer and requires each user to connect their own eligible ChatGPT account.

Many teams want an administrator to offer the built-in Project Agent to permitted workspaces without asking every member to bring an API key or connect ChatGPT. Anthropic's official Claude API supports server-side inference with a Developer API key scoped to a dedicated Console workspace.

Official Anthropic documentation consulted on 2026-12-29:

| Source | Used for |
|---|---|
| [Messages API](https://platform.claude.com/docs/en/api/messages) & [API versions](https://platform.claude.com/docs/en/api/versioning) | `POST /v1/messages` with `anthropic-version: 2026-10-21`, streaming SSE events, token counts, stop reasons, and removed parameters (`temperature`, `top_p`, `top_k`) |
| [Workspaces](https://platform.claude.com/docs/en/manage-claude/workspaces) | Isolating the pilot in a dedicated `"Kanban Craft Pilot"` Console workspace with its own spend and rate limits |
| [Developer API keys](https://platform.claude.com/docs/en/manage-claude/api-keys) & [Admin API keys](https://platform.claude.com/docs/en/manage-claude/admin-api-keys) | Service-account and personal Developer API keys scoped to one workspace; rejecting organization Admin API keys (`sk-ant-admin...`) |
| [API credits for subscribers](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers) | Monthly credits included with Max, Ultra, and Team plans; depletion order (included first, then purchased credits); auto-reload applies to purchased balance |
| [Pricing](https://platform.claude.com/docs/en/about-claude/pricing) | Local cost estimates for `claude-haiku-5-5`, `claude-sonnet-5-6`, and `claude-opus-5-6` as of 2026-12-29 |
| [Errors](https://platform.claude.com/docs/en/api/errors) & [Rate limits](https://platform.claude.com/docs/en/api/rate-limits) | Mapping authentication, billing, credit balance, workspace spend limit, permission, rate limit, overload, and payload errors |

## Decision

**Official API-key route only.** The built-in Organization Claude provider calls Anthropic's Messages API (`https://api.anthropic.com/v1/messages`, `anthropic-version: 2026-10-21`) directly from the server. Kanban Craft never collects `claude.ai` login credentials, never reuses Claude Code tokens or browser sessions, and never invokes Claude Desktop as a hidden inference backend. Claude Desktop over MCP ([ADR-0030](0030-claude-desktop-extension.md)) stays a completely separate integration.

**Starts disabled; instance administrator only.** **Instance administration → AI providers** lets an instance administrator choose between *Disabled* and *Claude API (organization)*. It starts disabled. Every configuration endpoint (`/api/admin/ai-providers`, `/claude/key`, `/claude/test`) requires a browser session belonging to an instance administrator, enforces CSRF (`Origin` + `X-TC-Request: 1`), and rejects workspace admins, regular users, and MCP access tokens.

**Separate encryption and storage for the provider key.**

- The write-only API key form accepts Developer API keys (`sk-ant-...`), rejects Admin API keys (`sk-ant-admin...`) and login/session prefixes (`sk-ant-oat`, `sk-ant-ort`, `sk-ant-sid`), clears the field immediately on submit, and never returns the key. Only safe metadata (`configured`, `readable`, last 4 characters `hint`, timestamps) is returned.
- Adding or replacing a key requires no source edits, environment variable changes, rebuild, or restart. A failed replacement leaves the existing working key intact; removing the key disables Organization Claude immediately and cuts off active streams.
- The key is encrypted with AES-256-GCM using a dedicated subkey derived via HKDF-SHA256 from the installation secret in `.data/ai/key.dat` (DPAPI-protected on Windows), bound to the credential UUID, and written to a `.sealed` file under `.data/ai/`. Neither the plaintext nor the ciphertext is stored in PostgreSQL, exports, portable backups, logs, or API responses.
- Restoring a backup runs `tc_end_ai_connections()`, which disables the system provider, clears `credential`, `key_hint`, `key_set_at`, and `verified_at`, and forces an administrator to explicitly re-enter a key. A restored backup can never silently re-provision Claude access.
- `TC_ORGANIZATION_AI=false` disables the feature at the deployment level. `TC_CLAUDE_SERVICE` accepts only `http://127.0.0.1:<port>` for local test stand-ins.

**No unsolicited outbound calls; explicit billable test.** Storing or saving settings never contacts Anthropic. **Test connection** requires explicit confirmation (`billable_ok: true`) and is labeled as potentially billable.

**Shared provider, isolated data and conversations.** Reusing the Project Agent panel from ADR-0041, every request uses deterministic server-side counts, permission-filtered board context, secret redaction, optional card text checkboxes, and read-only output with verified card links. Conversations live in process memory scoped to `(user, session, workspace, board, provider)`. Sharing Organization Claude never shares boards, conversations, or individual usage details. Access, membership, session, provider state, and workspace allowlist are rechecked before dispatch and every two seconds while streaming.

**No silent fallback or substitution.** When both Organization Claude and a personal ChatGPT plan are available, the user explicitly chooses which connection answers. Neither ever steps in for the other, and provider rate, billing, credit, or quota errors never trigger retries, top-ups, or switching.

**Credits and billing transparency.** Anthropic applies included subscriber credits before purchased credits and does not let apps restrict API calls to promotional credits only. Auto-reload applies to the purchased balance. Both the admin UI and documentation state this plainly and recommend a dedicated Console workspace with its own spend limit.

**Quotas, concurrency, and privacy-preserving metering.** Migration `20270107000023_organization_claude.sql` adds `ai_system_provider`, `ai_system_workspaces`, and `ai_usage` (with RLS and `tc_system` security-definer functions):

- Atomic reservation (`tc_reserve_ai_call`) enforces monthly estimated budget (USD micro-dollars), daily total request limit, daily per-user request limit, and instance-wide concurrency cap without double-counting under concurrent requests.
- Worst-case cost is reserved before calling Anthropic (`bytes + frame` as upper-bound input tokens, `max_output_tokens`, plus the 10% US-only data residency margin). When a stream finishes cleanly, `tc_settle_ai_call` records exact token counts and rounded-up estimated cost; interrupted or unconfirmed calls stay counted at their worst-case bound and are flagged `unconfirmed`.
- Usage logs store only workspace ID, user ID, model ID, outcome code, token counts, cost estimate, and timestamp — never prompt or answer text. Records older than 400 days are pruned automatically.
- Local estimates are explicitly labeled as estimates in UTC, separate from the authoritative Claude Console bill.

**Supported models (2026-12-29 pricing):**

| Model ID | Display name | Input / MTok | Output / MTok | Note |
|---|---|---:|---:|---|
| `claude-haiku-5-5` | Claude Haiku 5.5 | $0.10 (>$100k: $0.50) | $0.50 (>$100k: $2.50) | Default |
| `claude-sonnet-5-6` | Claude Sonnet 5.6 | $2.00 | $10.00 | |
| `claude-opus-5-6` | Claude Opus 5.6 | $4.00 | $20.00 | Anthropic keeps data 30 days |

## Consequences

- Teams can enable a read-only Project Agent for chosen workspaces without requiring individual ChatGPT plans or user API keys.
- ChatGPT remains completely optional and never gates Organization Claude.
- Trust boundary matches ADR-0041: encryption protects copied databases, exports, and backups, not against whoever controls the host machine or the OS account running Kanban Craft.
- Personal API keys, additional providers (OpenAI API, DeepSeek, Qwen), Ollama, and write-capable agent actions remain deferred.
- **B2B follow-up (deferred):** Kanban Craft-owned Console credentials, tenant-level metering and limits, and paid AI plans with included allowances are out of scope for v0.6.0 Alpha; future unit economics must not rely on pilot subscriber credits.
