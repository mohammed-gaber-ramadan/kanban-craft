# ADR-0002: Modular monolith

- Status: Accepted (approved by Product Owner)
- Date: 2026-12-22

## Context and problem
Small teams self-host Kanban Craft on modest hardware. We need low operational cost and fast iteration, while
keeping the option to scale.

## Options
1. Modular monolith (one deployable, internal module boundaries)
2. Microservices
3. Serverless functions

## Decision
Option 1. One Rust binary with modules (`identity`, `workspaces`, `boards`, `cards`, `collaboration`,
`attachments`, `notifications`, `search`, `admin`). Modules interact only through service functions and never
read each other's tables directly.

## Consequences
- One process and one database to operate, back up and upgrade.
- Boundaries allow extracting a module later if a measured need appears.
- Requires review discipline to prevent cross-module coupling.
