# ADR-0026: App themes and workspace branding tokens

- Status: Accepted for the expanded v0.3.0 Alpha — refines the design system (04); awaiting PO review
- Date: 2026-12-24

## Context
v0.3.0 adds five app themes (Kanban Classic, Ocean, Forest, Slate, Aurora) with Light, Dark and System, and
workspace branding (logo or icon, brand and accent colours, navigation, header and sidebar styling, default board
background). Branding must not break personal themes, the light/dark choice, accessibility preferences or contrast.

## Decision
- One central set of CSS colour tokens; each theme is a `[data-theme]` block for light and dark, applied before
  the first paint from the stored preference (no flash). The choice is personal and applies immediately.
- Workspace branding writes only designated `--ws-*` accent variables plus `data-ws-nav` / `data-ws-header`
  styles on the workspace shell. Text on branded surfaces is black or white, whichever contrasts more with the
  brand colour (computed by the server as `brand_on` / `accent_on`), so contrast does not depend on the person
  choosing well.
- Logos are stored in `workspace_logos` (PNG, JPEG, WebP or GIF, up to 256 KB) with FORCE RLS and served with a
  version for caching; a short emoji or initials icon is the fallback.
- Board backgrounds and personal accessibility preferences are untouched.
- Every theme in light and dark, and a branded workspace, are checked with axe in the end-to-end tests.

## Consequences
- New themes are a token block, not component changes.
- Branding cannot change the personal theme, light/dark appearance or the readability of text.
