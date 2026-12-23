# ADR-0014: Optional, opt-in AI integration boundary (deferred)

- Status: Accepted (not implemented in MVP)
- Date: 2026-12-22

## Decision
No AI in the MVP. Future AI lives in an `integrations` module with a provider-agnostic interface
(OpenAI-compatible APIs, Anthropic, Google, local models such as Ollama), bring-your-own key, disabled by default,
enabled only by an instance administrator, credentials encrypted at rest (AES-256-GCM with `TC_SECRET_KEY`), and
explicit disclosure before any data is sent externally. Domain events are the integration point.

## Consequences
- The core product never depends on AI services.
- Adding AI later needs only the new module, not changes to MVP code.
