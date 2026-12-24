# ADR-0023: Custom fields, templates and complete board views

- Status: Accepted for the expanded v0.3.0 Alpha — awaiting PO review
- Date: 2026-12-24

## Context
v0.3.0 adds custom fields, card and board templates, and Timeline, Dashboard and Map views next to Board, Table
and Calendar. Constraints: keep the stack, FORCE RLS on every tenant table, preserve existing card data, no paid
services, no private card data sent to outside services, and the 170 KB gzip initial board JavaScript budget.

## Decision

### Custom fields
- `custom_fields` (per board: name, type, options, default, position, *show on card front*) and
  `card_field_values` (one JSONB value per card and field). Types: text, long text, number, date, checkbox,
  dropdown (options with ids and accessible colours) and link (http/https only). Values are validated by type in
  the store.
- Defaults are applied to new cards by a trigger; a card moved to another board drops values of fields that do not
  belong to the destination board (trigger), so values never point across boards.
- Removing a field or a dropdown option is a confirmed action; the person is told how many cards hold a value
  first. Changes are recorded in card history (`field_changed`).
- Search includes field text through `tc_card_field_text(card)`; filters (`cf=` in the URL) and sorting
  (`sort=field:<id>`) run in the browser like the v0.2.0 filters.

### Templates
- One `templates` table (kind `card` or `board`, category, shared flag, JSONB payload). Private templates are
  visible only to their author (RLS policy and store checks); shared templates are visible to workspace members,
  and only their author or a workspace admin may edit or delete them.
- Payloads are self-contained (titles, description, labels by name and colour, priority, custom fields by name,
  checklists). Assignments, dates and attachments are copied only when the person asks **and** has the rights:
  assignees must be able to open the board, attachments are copied file by file within the storage quota.
- Ten original starter templates ship in the program (not in the database), so they never need migrating.

### Views
- Timeline, Dashboard and Map read the same loaded board and filters as Board, Table and Calendar; edits go
  through the existing card endpoints, so permissions and real-time events are unchanged.
- The map projects coordinates with Web Mercator on a neutral background drawn locally. A tile server is optional
  (`TC_MAP_TILES`, set by the administrator); its origin is the only one added to the CSP, and only tile
  coordinates are requested. Place names are stored as typed; nothing is geocoded by an outside service.
- The three new views form one lazy chunk; the field, template, automation, extension and theme editors another.

## Consequences
- One additive migration (`20261225000008_custom_fields_templates_automation.sql`); existing rows are unchanged.
- API version 6; stale tabs are asked to reload.
- Without a tile server the map is a neutral grid with pins — functional and private by default.
