# ADR-0018: Board background presets generated locally

- Status: Accepted (Phase 1B update, requested by the Product Owner)
- Date: 2026-12-22

## Context and problem
Phase 1B offered eight basic colours, shown on the board only as a faint tint. The Product Owner asked for
at least 24 original, professional presets in three categories (solid colours, modern gradients and
minimal abstract designs). They must have thumbnails, a live preview, Save, Cancel and Reset to default.
The presets must stay readable in light and dark themes, keep scrolling and drag-and-drop smooth, use no
external image services or third-party artwork, and remain compatible with values already saved.

## Decision
- **Catalogue.** 32 presets live in `web/src/lib/backgrounds.ts`: 8 solids, 8 gradients, 8 abstract designs,
  plus the 8 Phase 1B colours kept as a "Classic" group so saved boards look the same. Every preset is a CSS
  `background` value: a colour, CSS gradients, or a small inline SVG pattern (data URI). There are no image
  files and nothing is downloaded. The catalogue adds about 2.2 KB gzip to the initial board.
- **Stored value.** A board stores only the preset identifier (text). Three places hold the same list of
  identifiers, and tests compare all three: the server (`tc-core` `BOARD_BACKGROUNDS`, validated on every
  write), the database (check constraint, migration 0003) and the web catalogue (Rust and Vitest tests). The
  server never accepts CSS, so a background cannot be used to inject styles.
- **Migration 0003 (forward-only).** It replaces the check constraint with a superset (the Phase 1B values
  stay valid) and makes `nordic-blue` the default for new boards. No row is rewritten.
- **Rendering.** The preset is painted on a non-scrolling layer behind the lists (`.board-surface`). It is
  never painted on the scrolling container, so scrolling and dragging do not repaint it. Lists and the
  "Add list" column use opaque surfaces with a hairline ring, and the board header has its own solid
  surface, so text contrast comes from the theme colours, never from the background.
- **Dark theme.** In the dark theme a shade dims the background: 40% for dark presets and 64% for light
  ones. Each preset declares its tone, and a test checks it against the preset's luminance.
- **Picker.** Board settings is now a side panel with a clear backdrop, so the board behind shows the
  chosen background live. A miniature board inside the panel previews it too (useful on phones, where the
  panel covers the board). Categories are tabs. Each category is a radio group: arrow keys move through it
  and select (mirrored for right-to-left layouts). Cancel, Escape and clicking outside all put the saved
  background back; nothing is saved until Save.

## Consequences
- 32 presets of visibly different styles, all original and local, with no new dependency.
- Adding a preset needs four coordinated edits: the catalogue, the `tc-core` list, a new forward-only
  migration and the locale names. The consistency tests fail if one is missed.
- Unknown values (for example from a future version) render as the default and are rejected on write.
