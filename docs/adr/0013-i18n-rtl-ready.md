# ADR-0013: Internationalisation and RTL-ready frontend

- Status: Accepted (required by Product Owner)
- Date: 2026-12-22

## Decision
- i18next with lazily loaded JSON namespaces under `web/src/locales/<lang>/`; English only at MVP.
- `Intl` APIs for dates, numbers, plurals and relative times; user locale and time zone stored in the profile.
- `dir` on `<html>`; CSS logical properties only; an ESLint rule bans physical left/right utilities.
- User content rendered with `dir="auto"`; direction-implying icons mirrored in RTL.
- A pseudo-locale (long, accented, RTL) runs in tests from I0.

## Consequences
- Adding Arabic becomes translation and review work, not a refactor.
- Slight discipline cost for contributors (lint enforces it).
