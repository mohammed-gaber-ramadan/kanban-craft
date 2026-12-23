<div align="center">

<img src="web/public/favicon.svg" alt="" width="72" height="72">

# Kanban Craft

**A fast, free and private Kanban board for small teams — runs on your own computer.**

Boards, lists and cards with smooth drag and drop, live updates for everyone on the board,
assignments, labels, dates, checklists, attachments, comments and notifications.

<a href="https://github.com/mohammed-gaber-ramadan/kanban-craft/releases/latest"><img src="docs/images/download-windows.svg" alt="Download Kanban Craft for Windows" width="300" height="56"></a>

v0.1.0 Alpha · Windows 10/11 (64-bit) · MIT licence · No account, subscription or telemetry

</div>

![A Kanban Craft board with lists, labels, due dates, checklists and assignees](docs/images/board.png)

> **Alpha release.** Everything listed below works and is covered by automated tests, but expect changes and
> keep backups (Kanban Craft makes one by itself before every upgrade).

## Features

- **Boards, lists and cards** — drag cards and lists with the mouse, by touch (long-press) or with the keyboard.
  Pin, sort and copy lists, move them to other boards, and move or archive all their cards at once.
- **Live collaboration** — everyone on a board sees changes as they happen, across people and browser tabs.
  After a lost connection the board catches up by itself.
- **Card details** — one *Add to card* menu for members, labels, dates, checklists and attachments:
  - **Members:** assign several people; only people who can open the board are offered.
  - **Labels:** reusable per board, searchable, 20 accessible colours plus an optional colour-blind pattern mode.
  - **Dates:** start and due date, a "done" tick and in-app reminders.
  - **Checklists:** several per card, with progress on the card tile.
  - **Attachments:** files up to 25 MB with image previews, and web links.
- **Rich text** — headings, bold, italic, underline, lists, links, code and images in descriptions and comments,
  with undo and redo. Nothing unsafe is ever run.
- **Comments, history and notifications** — @mentions and replies, a per-card history of who did what and when,
  and a notification bell for assignments, mentions, replies, watched cards and lists, and due dates.
- **Teams and privacy** — workspaces with owner, admin, member and viewer roles, invitation links (no email
  server needed), and private boards with their own members. Workspaces are strictly separated in the database.
- **Comfortable everywhere** — desktop, tablet and phone layouts, light and dark themes, full keyboard use and
  screen-reader labels (WCAG 2.2 AA is the target and is checked automatically).
- **Yours** — your data stays on your computer in its own private database. Nothing is sent anywhere.

## Screenshots

| Card details | Dark theme |
|---|---|
| ![Card details with members, labels, due date, a rich-text description, a checklist and comments](docs/images/card-details.png) | ![The same board in the dark theme](docs/images/board-dark.png) |

| Workspace overview | On a phone |
|---|---|
| ![A workspace with starred and recent boards](docs/images/workspace.png) | <img src="docs/images/phone-board.png" alt="The board on a phone" width="195"> <img src="docs/images/phone-card.png" alt="Card details on a phone" width="195"> |

<sub>All screenshots show fictional sample data.</sub>

## Install on Windows

1. **Download** `KanbanCraft-0.1.0-alpha-windows-x64.zip` from the
   [latest release](https://github.com/mohammed-gaber-ramadan/kanban-craft/releases/latest). (Optional: compare its SHA-256 with the `.sha256` file next to it,
   for example with `Get-FileHash KanbanCraft-0.1.0-alpha-windows-x64.zip` in PowerShell.)
2. **Extract** the whole ZIP to a folder of your choice, for example `C:\KanbanCraft` or your Documents folder
   (not inside *Program Files*).
3. **Double-click `Start Kanban Craft.bat`.** The first start downloads the free PostgreSQL 16 database programs
   (about 300 MB), sets up a private database and opens **http://localhost:8787** in your browser. Later starts
   take a few seconds.
4. **Create the first account** — it becomes the administrator. Create a workspace and invite your team with a
   link.

To stop Kanban Craft, double-click **`Stop Kanban Craft.bat`**; everything you saved is kept.

**What you need:** Windows 10 or 11 (64-bit), about 1 GB of free space, and an internet connection for the
first start only. No administrator rights, no Docker, nothing else to install.

> **"Windows protected your PC"?** The Alpha isn't code-signed yet. Choose *More info* → *Run anyway*, or
> before extracting right-click the ZIP → *Properties* → tick *Unblock*.

### Backups and upgrades

- Back up at any time (database and attachments, verified):
  `powershell -ExecutionPolicy Bypass -File scripts\backup-db.ps1` — files go to `.data\backups\`.
- To upgrade, stop Kanban Craft, extract the new version into a new folder, and move the `.data` folder and the
  `.env` file across. The new version backs up your data before it upgrades it.

Your data lives in the `.data` folder; `.env` holds the private database passwords created on first start —
keep both private.

### Good to know

- Kanban Craft serves **this computer only** (`localhost`). Sharing it across a network needs HTTPS and is not
  part of the Alpha.
- Not in this version: search and filters across cards, email notifications, automation.

## For developers

Kanban Craft is a Rust + React app with a PostgreSQL database, built and tested natively on Windows.

| Part | Technology |
|---|---|
| Server | Rust, Axum (modular monolith: `tc-core`, `tc-store`, `tc-http`, `tc-app`), WebSockets |
| Database | PostgreSQL 16 via SQLx, row-level security for workspace isolation |
| Web app | React, TypeScript (strict), Vite, Tailwind CSS v4, shadcn/ui, dnd-kit, TanStack Query, i18next (RTL-ready) |
| Tests | Cargo test, Vitest, Playwright with axe accessibility checks |

Requirements: Git, Node.js LTS and the Visual Studio C++ Build Tools (all free). Rust and PostgreSQL are installed
inside the project folder by its scripts; no Docker.

```powershell
git clone https://github.com/mohammed-gaber-ramadan/kanban-craft.git
cd kanban-craft
powershell -ExecutionPolicy Bypass -File scripts\install-rust.ps1   # project-local Rust toolchain
npm ci
& ".\Start Kanban Craft.bat"                                      # sets up PostgreSQL, builds, starts
```

- **`Quick Check.bat`** — formatting, lint and unit tests (about 30 seconds).
- **`Full Quality Check.bat`** — all 15 quality gates: Rust and web lint and tests, database and API tests,
  production builds, the 170 KB initial JavaScript budget, migrations, start-up smoke test, browser and
  accessibility tests, dependency audits, licence checks and a secret scan. It uses throwaway databases only.
- **`View Test Results.bat`** — the quality dashboard with the latest results.
- `scripts\dev.ps1` runs with hot reload; `scripts\package-release.ps1` builds the Windows ZIP (and checks that
  it contains no settings, data, test databases or reports).

More: [local development guide](docs/guides/local-development.md) ·
[product requirements](docs/phase-0/01-prd-and-mvp-scope.md) ·
[architecture](docs/phase-0/02-architecture-and-technology.md) ·
[roadmap](docs/phase-0/06-implementation-roadmap.md) · [decision records](docs/adr/).

## Licence

[MIT](LICENSE). Kanban Craft is an independent open-source project; its interface, branding and artwork are
original. Other product names belong to their owners.
