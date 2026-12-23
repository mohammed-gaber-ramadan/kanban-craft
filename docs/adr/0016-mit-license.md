# ADR-0016: MIT licence, no mandatory paid services

- Status: Accepted (approved by Product Owner)
- Date: 2026-12-22

## Decision
Kanban Craft is licensed under MIT. Every runtime and development dependency must be free and open source or
freely usable; no feature may require a paid service. Dependency licences are checked by `cargo deny` and an npm
licence check. Publication of the repository or any release requires Product Owner approval.

## Consequences
- Easy adoption and contribution.
- Copyleft-licensed dependencies are reviewed case by case before inclusion.
- The product name must not use third-party trademarks; the development name was replaced by Kanban Craft
  before the first public release (ADR-0021).
