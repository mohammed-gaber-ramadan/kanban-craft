# ADR-0003: Rust and Axum backend

- Status: Accepted (approved by Product Owner)
- Date: 2026-12-22

## Context and problem
Low CPU/memory use and high correctness are product differentiators; the backend handles many long-lived
WebSocket connections.

## Options
Rust + Axum · Go · Node.js (Fastify/NestJS) · Elixir/Phoenix

## Decision
Rust with Axum on tokio, using tower middleware. Go remains a documented fallback that may only be adopted with
Product Owner approval.

## Consequences
- Excellent resource efficiency and memory safety; strong typing end-to-end with SQLx.
- Slower compiles and a steeper learning curve, mitigated by the crate split (`tc-core`, `tc-store`, `tc-http`,
  `tc-app`), SQLx offline mode and a fast linker (risk R1).
