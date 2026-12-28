# 4. UX Strategy and Original Design System

Status: **Approved (Phase 0)** · the Phase 1A implementation follows it; see the completion report for what was built · Visual mock-ups are produced in Phase 1 as working screens.

## 4.1 UX principles

1. **Direct manipulation first.** Moving work is the core gesture; it must feel physical and never lag.
2. **Calm canvas.** Neutral "paper" background, colour reserved for meaning (labels, due states, focus).
3. **Progressive detail.** Tiles show just enough; details open in a side panel without losing board context.
4. **Keyboard and touch are equals.** Every action works by mouse, touch and keyboard.
5. **Recover, don't block.** Optimistic changes with undo and retry instead of confirmation dialogs
   (confirmation only for destructive, irreversible actions).
6. **Direction-agnostic.** Layout defined in *start/end*, never *left/right*, so Arabic mirrors cleanly.

## 4.2 Original identity: "Craft"

The identity deliberately avoids the look of existing Kanban products: no blue header bar, no photo board
backgrounds, no centred card modal.

| Element | Kanban Craft treatment |
|---|---|
| Canvas | Warm paper neutral with a subtle dot grid on the board surface |
| Lanes (lists) | Soft, borderless columns on a tinted surface with a header showing name + count chip |
| Tiles (cards) | White tiles with a thin left (start-side) accent bar showing the first label colour; quiet shadow on hover |
| Card details | **Side panel** sliding in from the end side on desktop/tablet; **full-screen sheet** on phones |
| Navigation | Slim workspace rail at the start edge (desktop), bottom bar on phones (Boards, My work, Search, Notifications) |
| Board backgrounds | Curated solid tones and generated gradients only (no photos) |
| Logo mark | Abstract stacked-tiles glyph in the primary colour (to be drawn in Phase 1; no third-party marks) |

## 4.3 Design tokens

Defined once as CSS variables, exposed to Tailwind v4 through `@theme`, and mapped onto shadcn/ui variables.

**Colour — light theme**

| Token | Value | Use |
|---|---|---|
| `--background` (paper) | `#F6F5F1` | App canvas |
| `--surface` / `--card` | `#FFFFFF` | Tiles, panels, menus |
| `--lane` | `#ECEAE3` | List columns |
| `--foreground` (ink) | `#1B2130` | Primary text |
| `--muted-foreground` | `#5E6678` | Secondary text |
| `--border` | `#E1DED5` | Dividers, inputs |
| `--primary` (craft indigo) | `#4453C7` | Primary actions, focus, links |
| `--primary-foreground` | `#FFFFFF` | Text on primary |
| `--accent` (moss) | `#2E8B6E` | Success, completion, highlights |
| `--warning` (amber) | `#B7740A` | Due soon |
| `--destructive` (brick) | `#C2413A` | Overdue, destructive actions |
| `--ring` | `#4453C7` | Focus ring (2 px, offset 2 px) |

**Dark theme** (MVP includes it, follows system preference with manual override): paper `#14161C`,
surface `#1C1F27`, lane `#22262F`, ink `#E7E9EE`, muted `#9BA3B4`, border `#2C313C`, primary `#7D8BF2`,
accent `#4CC29C`, warning `#E1A23A`, destructive `#EF6B64`.

**Label palette** — 10 hues (indigo, moss, amber, brick, plum, teal, rose, slate, olive, sky), each with a fill,
a text colour, and a pattern-free name so colour is never the only signal (names and an icon dot are shown
for screen readers and in filters). All pairs meet WCAG AA contrast (to be verified in Phase 1 with tooling).

**Typography** — system font stack for zero font-download cost:
`ui-sans-serif, system-ui, "Segoe UI", Roboto, "Noto Sans", "Noto Sans Arabic", "Helvetica Neue", Arial, sans-serif`.

| Token | Size / line-height | Use |
|---|---|---|
| `text-xs` | 12 / 16 | Meta, badges |
| `text-sm` | 13 / 18 | Tile titles, menus |
| `text-base` | 15 / 22 | Body, inputs |
| `text-lg` | 17 / 24 | Panel titles |
| `text-xl` | 21 / 28 | Board title |
| `text-2xl` | 27 / 34 | Page headings |

**Spacing** 4 px base (4, 8, 12, 16, 20, 24, 32, 40, 48). **Radii**: controls 6 px, tiles 8 px, lanes 12 px,
panels 16 px. **Elevation**: three levels (tile, raised/dragging, overlay). **Motion**: 120–180 ms ease-out;
dragging tile tilts 2° and lifts; all motion reduced under `prefers-reduced-motion`.

**Breakpoints**: `sm 640`, `md 768`, `lg 1024`, `xl 1280`, `2xl 1536`.

## 4.4 Layout by device

| Device | Board layout | Card details | Navigation |
|---|---|---|---|
| Desktop ≥ 1024 | Horizontal lanes (272 px wide), board header with filters and summary | End-side panel (440 px), board stays visible | Workspace rail + top bar |
| Tablet 768–1023 | Horizontal lanes (256 px), touch drag | End-side panel overlaying | Collapsible rail |
| Phone < 768 | One lane per screen, horizontal snap scrolling, lane switcher chips at top | Full-screen sheet | Bottom bar |

Card Details V2 (ADR-0027, awaiting review) widens the desktop panel to at most 1216 px with two columns, and uses
**Details** and **Activity** tabs below 1024 px. See the [card details guide](../guides/card-details.md).

## 4.5 Interaction specifications (MVP)

- **Drag a card** — mouse: drag after 4 px movement; touch: long-press 250 ms, haptic hint where supported;
  keyboard: focus tile → Space to lift → arrows to move between positions/lanes → Space to drop, Esc to cancel.
  Screen-reader announcements ("Card *X* moved to *Doing*, position 3 of 7") come from translation files.
- **Auto-scroll** near edges horizontally (lanes) and vertically (long lanes) on all inputs.
- **Drop placeholder** keeps the gap height of the dragged tile; no layout jump when dropped.
- **Quick add** — "Add card" at lane end; Enter adds and keeps the input open for the next card.
- **Keyboard shortcuts** (desktop): `N` new card in focused lane, `F` filter, `/` search, `E` edit title,
  `Esc` close panel, `?` shortcut help. Shortcuts are listed and can be disabled.
- **Undo** — archive and move show a toast with Undo for 6 s.
- **Conflict prompt** — when a field changed elsewhere: show "Updated by *Name* just now", with *Keep mine* /
  *Use theirs* and a diff for descriptions.
- **Live presence (light)** — avatars of people currently viewing the board in the header (from WebSocket
  connections; no cursors in MVP).

## 4.6 shadcn/ui component map

| Need | Component |
|---|---|
| Buttons, icon buttons | `button` |
| Card side panel / phone sheet | `sheet` |
| Destructive confirmations | `alert-dialog` |
| Menus (lane actions, card actions) | `dropdown-menu`, `context-menu` |
| Label, member, date pickers | `popover`, `command`, `calendar` |
| Forms (auth, settings) | `form`, `input`, `textarea`, `label`, `checkbox`, `select`, `switch` |
| Toasts (undo, errors) | `sonner` |
| Avatars | `avatar` |
| Tabs (card detail: comments/activity) | `tabs` |
| Tooltips | `tooltip` |
| Search / command palette (`Ctrl/⌘ K`) | `command` in `dialog` |
| Skeleton loading | `skeleton` |
| Badges (counts, due states) | `badge` |
| Progress (checklists) | `progress` |
| Scroll areas (lanes) | `scroll-area` (only where native scrolling is insufficient) |

All shadcn components are restyled with our tokens and audited for logical-property (RTL) use.

## 4.7 MVP screens

1. Sign in · Register · Forgot / reset password
2. Workspace home (boards grid, starred, recent; create board)
3. Board view (lanes, filters, summary panel, presence, archived items)
4. Card detail (title, description, labels, assignees, due, checklists, attachments, comments, activity)
5. My work (assigned cards across workspaces)
6. Search results / command palette
7. Notifications panel
8. Workspace settings (general, members & invitations, export, archive, retention)
9. Board settings (name, background, visibility, members, labels, delete)
10. Account settings (profile, security, active sessions, security activity, privacy and data) — built in v0.5.0
11. Instance administration (security activity of the installation, password recovery and email status, backups and
    retention) — built in v0.5.0; the registration switch is in the account menu

## 4.8 Accessibility and localisation checklist

- WCAG 2.2 AA target; focus always visible; no colour-only meaning; target sizes ≥ 44 px on touch.
- Every interactive element reachable and operable by keyboard; logical focus order; focus returns after panels close.
- Live regions for drag-and-drop and real-time changes made by others (throttled).
- All user-facing text in `locales/en/*.json`; no string concatenation for sentences (ICU-style plurals).
- Dates via `Intl.DateTimeFormat` in the user's locale and time zone; relative times via `Intl.RelativeTimeFormat`.
- Mixed-direction text: user content rendered with `dir="auto"`; icons that imply direction are mirrored in RTL.
- A **pseudo-locale** (accented, 30 % longer, RTL) is used in tests to catch hard-coded strings and layout breakage.
