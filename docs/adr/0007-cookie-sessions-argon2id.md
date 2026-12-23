# ADR-0007: Cookie sessions and Argon2id

- Status: Accepted (approved by Product Owner)
- Date: 2026-12-22

## Decision
- Passwords: Argon2id (PHC string), parameters tuned to about 50–100 ms on reference hardware.
- Sessions: 256-bit random token in `__Host-tc_session` (HttpOnly, Secure in production, SameSite=Lax);
  only its SHA-256 is stored. Idle 14 days, absolute 30 days; rotation on sign-in and password change;
  revoke-all supported.
- CSRF: SameSite=Lax + Origin check + required custom header on state-changing requests; Origin check on
  WebSocket upgrade.
- Rate limiting in-process (governor), keyed by IP and account.

## Why not JWT
Server-side revocation, smaller attack surface and simpler handling for a first-party SPA.

## Consequences
- One database lookup per request (cached briefly in memory only if measurements justify it).
- In-process rate limits are per instance; acceptable for the single-instance MVP.
