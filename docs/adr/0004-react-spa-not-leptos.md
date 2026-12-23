# ADR-0004: React + TypeScript SPA instead of Leptos

- Status: Accepted (approved by Product Owner)
- Date: 2026-12-22

## Context and problem
The interface is interaction-heavy (drag and drop, panels, keyboard and touch) and must be accessible,
RTL-ready and small to download.

## Options
React + TS + Vite · Leptos (Rust/WASM) · SvelteKit · SolidJS

## Decision
React + TypeScript built with Vite, served by the backend as static files. Tailwind CSS v4 + shadcn/ui (Radix)
for components, dnd-kit for drag and drop, TanStack Query for server state, React Router with route splitting,
TypeScript API types generated from the backend's OpenAPI document.

## Why not Leptos
Immature drag-and-drop and accessible component libraries, WASM payload and hydration risk to load budgets,
smaller talent pool, weaker AI-assisted tooling. A single language is attractive but does not outweigh these.

## Consequences
- Two languages in the repository; the contract is kept in sync through generated types.
- Bundle size must be guarded by budgets (risk R12).

## Amendment (Phase 1A, 2026-12-22)
React Router was replaced by a ~100-line in-house hash router (`web/src/lib/router.tsx`) after measuring
the bundle: it removed about 30 KB gzip from the board route (229 KB → 199 KB) and covers everything the
app needs (hash URLs that survive refresh on any static host, path parameters, links, redirects). The
approved stack (React, TypeScript, Vite, Tailwind, shadcn/ui, dnd-kit) is unchanged. shadcn/ui's current
"base-nova" style builds on Base UI primitives (not Radix); components were generated with the CLI's RTL
option so they use logical CSS properties.

## Review (Phase 1B, 2026-12-22): router retained
The in-house hash router was reviewed and **kept** (no replacement proposed). Validated by Playwright:
navigation between workspace, board and card routes; browser Back/Forward (Back closes the card panel,
Forward reopens it); refresh on any route including a card link; direct links; signed-out visitors keep the
requested address and land on it after signing in; unknown paths and inaccessible ids redirect safely
(home / workspace); focus moves to the main region on page changes (not when only the card panel toggles)
and `document.title` names the page. It now also stores history state so closing a card returns with Back
instead of stacking entries. Its size (~1 KB) keeps the board route within budget; its limits (no nested
layouts, no data loaders) are not needed by the current scope. Revisit only if those needs appear.

## Code splitting (Phase 1B)
Pages, the card details panel, dialogs, sheets and the Base UI menu are loaded on first use
(`React.lazy`). Measured with `scripts/measure-bundle.mjs`: initial board JavaScript 155.6 KB gzip
(budget 170 KB; Phase 1A 199.4 KB); opening a card adds 25.3 KB; a list or account menu first opened adds
the shared menu chunk (27.1 KB). The shadcn CLI's RTL mode keeps re-adding an unrelated npm package named
`cn`; it is removed after every `shadcn add` and the components import the project's own `cn` helper.
