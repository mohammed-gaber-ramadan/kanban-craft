<div align="center">

<img src="web/public/favicon.svg" alt="" width="72" height="72">

# Kanban Craft

**A simple, fast and private Kanban board for small teams — runs on your own computer.**

Boards, lists and cards you can use in a minute. Everything else is there when you need it, and out of
the way when you don't. Your data stays with you, and you can take it out and bring it back.

<p>
  <a href="https://github.com/mohammed-gaber-ramadan/kanban-craft/actions/workflows/ci.yml"><img src="https://github.com/mohammed-gaber-ramadan/kanban-craft/actions/workflows/ci.yml/badge.svg?branch=main&amp;event=push" alt="CI status on main"></a>
  <a href="Cargo.toml"><img src="https://img.shields.io/badge/Rust-Axum-9a3412?logo=rust&amp;logoColor=white" alt="Rust and Axum"></a>
  <a href="web/package.json"><img src="https://img.shields.io/badge/React-19-087ea4?logo=react&amp;logoColor=white" alt="React 19"></a>
  <a href="web/tsconfig.app.json"><img src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&amp;logoColor=white" alt="TypeScript in strict mode"></a>
  <a href="docs/guides/local-development.md"><img src="https://img.shields.io/badge/PostgreSQL-16-336791?logo=postgresql&amp;logoColor=white" alt="PostgreSQL 16"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-2e7d32" alt="MIT license"></a>
</p>

<p>
  <a href="https://github.com/mohammed-gaber-ramadan/kanban-craft/releases/latest"><img src="https://img.shields.io/github/v/release/mohammed-gaber-ramadan/kanban-craft?sort=date&amp;display_name=tag&amp;style=for-the-badge&amp;label=Download%20for%20Windows%20x64&amp;labelColor=343B6B&amp;color=4F56D3" alt="Download the latest Kanban Craft release for Windows x64" height="40"></a>
</p>

Windows 10/11 (64-bit) · Local accounts · No subscription or telemetry

</div>

![A Kanban Craft board with lists, labels, due dates, checklists and assignees](docs/images/board.png)

> **Alpha release.** Keep backups before upgrading. Kanban Craft also creates a verified backup before applying database migrations.

## From v0.5.0 Alpha — Smarter Kanban

- **Checklists that are followed up** — people hear when an item is theirs, before it is due and when it is late. An
  item that has grown becomes a card.
- **Linked cards** — related, duplicate and blocking cards, with a quick preview, lines on the Timeline and a mark in the Table.
- **Search inside cards** — comments, names of attached files and checklist items. Filters can be shared with the board.
- **Reusable boards** — save a board as a template, choose what goes in, and look at it before you use it.
- **Import** — an exported workspace becomes a workspace again, and a spreadsheet (CSV) becomes cards. You see a preview first.

**Account security and privacy.** Manage your profile, change or recover your password, revoke sessions, review security activity, and manage account deletion and workspace retention. The administrator guide covers backup and restore.

## New in v0.7.0 Alpha — Crafty across boards

- **Ask about all your projects at once** — on Home and My work: *Which projects need management attention, and why? What is blocking my work?*
  Crafty looks across the boards you can open, or those you choose, and only reads there. What it names is a link to the card, board or workspace.
- **How projects are doing** — Home shows which boards need attention and the reasons, counted by fixed rules, without AI.
- **Reports to copy** — daily briefing, stand-up, weekly status, management summary, risks, workload and more, also without AI.

Answers across boards have been tested with made-up services only, not yet with a real AI account. [Release notes](docs/releases/v0.7.0-alpha.md)

| Crafty answers on Home | A report without AI, ready to copy |
|---|---|
| ![An answer about several projects beside the home page, with its sources](web/public/help/crafty-across.webp) | ![A management summary with the projects that need attention and the reasons](web/public/help/reports.webp) |

| Choose what Crafty looks at | My work |
|---|---|
| ![Choosing workspaces and boards for a question, or only one’s own work](web/public/help/crafty-scope.webp) | ![My work with Crafty, suggested questions, filters and the cards assigned to one person](docs/images/my-work.png) |

## New in v0.6.0 Alpha

- **AI assistants can do nearly everything you can** — 86 tools instead of 51: linked cards, every filter, checklists with people and
  dates, copies, templates, custom fields, automations and imports. Removing something for good, or switching an automation on, waits for
  **your** approval on a page of your own Kanban Craft.
- **Crafty, the Smart Assistant** — on every board. Ask it to find, analyse, compare, recommend or write something, or tell it what to change:
  *Add a card for the printer, high priority, due Friday, with a checklist.* It prepares the change with all its details, and nothing happens until you
  confirm. It answers with **Organization Claude** (set up by an administrator, off by default, with budgets and limits) or with **your own ChatGPT Plus or
  Pro plan** on the computer Kanban Craft runs on. You see exactly what is sent.
- **Backups without commands** — administrators back up, schedule, check, download and restore on the screen, and see every workspace's data
  retention in one place.
- **Planning improvements** — open Timeline in full screen, move and resize cards, and see related, duplicate and blocking links on the Timeline and in the Table. Set custom repeats and log time against an estimate.

## Features

- **Boards, lists and cards** — drag cards and lists with the mouse, by touch (long-press) or with the keyboard.
  Pin, sort and copy lists, move them to other boards, and move or archive all their cards at once.
- **Live collaboration** — everyone on a board sees changes as they happen, across people and browser tabs.
  After a lost connection the board catches up by itself.
- **Card details** — list, priority, people, dates and labels at the top, content and conversation side by side, and
  two tabs on phones and tablets. *Add* brings in what a card doesn't use yet:
  - **Members:** assign several people; only people who can open the board are offered.
  - **Labels:** reusable per board, searchable, 20 accessible colours plus an optional colour-blind pattern mode.
  - **Dates:** start and due date, a "done" tick and in-app reminders.
  - **Checklists:** several per card, with progress on the card tile; each item can have one person, a due date and time
    and a reminder, tells that person about it, and can become a card of its own.
  - **Relationships:** link related and duplicate cards, and look at a linked card without leaving the one you are in.
  - **Attachments:** files up to 25 MB with image previews, and web links.
- **Rich text** — headings, bold, italic, underline, lists, links, code and images in descriptions and comments,
  with undo and redo. Nothing unsafe is ever run.
- **Find anything** — search every board you can open (titles, descriptions, comments, file names and checklist items)
  from the search box or with **Ctrl+K**, which also jumps to boards, opens panels and creates cards. Results never
  include boards you can't open.
- **Filters, sorting and saved views** — filter a board by keyword, members, labels, priority, due date,
  status and relationships; the filter lives in the address so it can be bookmarked. Sort by due date, priority, title or date
  created without changing the board's own order. Save filters for yourself or share them with the board, and pick one to open by default.
- **Table and calendar views** — the same cards as a sortable table with quick edits, or on a month or week
  calendar where you drag cards to reschedule them.
- **Priorities** — Urgent, High, Medium, Low or none, shown on the card and usable in filters and sorting.
- **Your work in one place** — a home page with what's overdue, due soon and recently changed on your cards,
  recent and starred boards, how every project is doing, and **My work**: every card assigned to you across all workspaces.
  Nine reports to copy, from a daily stand-up to a management summary.
- **Board insights and activity** — live counts per list, due date, person, label and priority, and a filterable
  board activity feed (recorded from the moment each change happens; nothing earlier is invented).
- **Bulk changes** — select several cards to move, assign, label, prioritise, date, complete or archive them in one
  step, with Undo. Either every card changes or none does.
- **Custom fields** — text, long text, number, date, checkbox, dropdown with coloured options and links, with
  defaults and an option to show them on the card front. Fields work in the table, filters, sorting, search,
  templates and automation; removing one always asks first.
- **Six views** — Board, Table, Calendar, **Timeline** (days, weeks or months, grouped by list or person; drag a bar
  or either end of it to reschedule, with lines between linked cards and a full screen mode), **Dashboard** (clickable charts for status, priorities, deadlines, workloads, labels, custom fields
  and checklists) and **Map** (cards with a place as pins). Every view updates live.
- **Templates** — start boards and cards from ten original starters (software, Scrum, bug tracking, projects,
  marketing, personal planning), or save your own boards and cards as templates; personal or shared with the workspace,
  in a gallery with previews. You choose whether people, dates and attachments are copied.
- **Automation without code** — rules (*when a card moves to Done, mark it complete*), schedules (*every Friday
  at 16:00, send me a board summary*), due-date reminders, card and board buttons, suggestions, run reports and
  history. Built step by step: trigger → conditions → actions → review. Automations act only with their author's
  current permissions and never run scripts.
- **Extensions** — built-in, switch-on features per board: enhanced calendar, time tracking against an estimate,
  dependencies and blockers, repeating tasks (also by rules such as every second Monday), voting, WIP limits, dashboard widgets and calendar export (.ics).
- **Themes and branding** — five app themes (Kanban Classic, Ocean, Forest, Slate, Aurora), each light, dark or
  following the system; workspaces can add a logo, brand colours and navigation style without breaking anyone's
  theme or readability.
- **Comments, history and notifications** — @mentions and replies, a per-card history of who did what and when,
  and a notification bell for assignments, mentions, replies, watched cards and lists, and due dates.
- **Teams and privacy** — workspaces with owner, admin, member and viewer roles, invitation links (no email
  server needed), and private boards with their own members. Workspaces are strictly separated in the database.
- **Accounts and security** — change or recover a password with or without email, see and end sessions, a security
  activity log for everyone and one for administrators, and account deletion that keeps shared work. Passwords are
  stored with Argon2id; there is no default password and no master key.
- **Data retention** — workspaces can have old archived items and activity deleted automatically, with a preview
  first. Off by default.
- **AI assistants** — let Claude Code, Claude Desktop or Codex read and change your
  boards through the open MCP standard. You decide with an access token what each may do and in which workspaces, and
  can end it at once. ChatGPT is experimental and has been tested with a stand-in.
- **Export and import** — owners and admins can export a workspace as a ZIP with all data and files, or as JSON,
  with checksums. Import it here or on another computer as a new workspace. Rows of a CSV file become cards on a board.
  An export is a copy of one workspace, not a replacement for a backup.
- **Help Center** — a searchable guide inside the app, with numbered pictures, from the first start to
  automation and AI assistants. It works without internet.
- **Comfortable everywhere** — desktop, tablet and phone layouts, light and dark appearance, full keyboard use and
  screen-reader labels (WCAG 2.2 AA is the target and is checked automatically).
- **Yours** — your data stays on your computer in its own private database. Nothing is sent anywhere (the map
  uses no outside service unless an administrator adds one, and even then never sends card details). If you connect
  an AI assistant, what it reads goes to that assistant's provider. Asking Crafty sends cards of the board, or of
  the boards you chose, to the service it is set up with (Anthropic or OpenAI); you see exactly what beforehand.

## Screenshots

| Crafty prepares a card change | Backups and retention |
|---|---|
| ![Crafty shows a proposed card change for review and confirmation](docs/images/crafty-prepares.png) | ![Administrator backup controls and the list of backups](docs/images/backups.png) |

| Timeline view | Board dashboard |
|---|---|
| ![A timeline of cards over weeks, grouped by list, with today marked](docs/images/timeline.png) | ![Interactive charts for lists, completion, deadlines, priorities, workload, labels and custom fields](docs/images/board-dashboard.png) |

| Automation | Templates |
|---|---|
| ![The automation window with a rule that completes cards moved to Done](docs/images/automation.png) | ![The template gallery with original starter board templates](docs/images/templates.png) |

| Map view | Themes |
|---|---|
| ![Cards with places shown as pins on a private grid map](docs/images/map.png) | ![The board in the Aurora theme, dark, with custom fields on the cards](docs/images/theme-aurora-dark.png) |

| Table view | Calendar view |
|---|---|
| ![The board as a table with list, people, labels, priority, dates, checklist progress and status](docs/images/table.png) | ![A month calendar with cards on their due dates and an unscheduled tray](docs/images/calendar.png) |

| Home page | Search and commands (Ctrl+K) |
|---|---|
| ![The home page with cards coming up, recent changes, recent and starred boards](docs/images/dashboard.png) | ![The command palette finding cards by their description](docs/images/command-palette.png) |

| Filters and sorting | Board insights |
|---|---|
| ![A board filtered to urgent and high-priority cards, sorted by due date](docs/images/filtered-board.png) | ![Board insights with counts per list, due date, person and priority](docs/images/insights.png) |

| Card details | Dark theme |
|---|---|
| ![Card details with members, labels, due date, a rich-text description, a checklist and comments](docs/images/card-details.png) | ![The same board in the dark theme](docs/images/board-dark.png) |

| Workspace overview | On a phone |
|---|---|
| ![A workspace with starred and recent boards](docs/images/workspace.png) | <img src="docs/images/phone-board.png" alt="The board on a phone" width="195"> <img src="docs/images/phone-card.png" alt="Card details on a phone" width="195"> |

| Help Center | Workspace export |
|---|---|
| ![The Help Center with its categories and articles](docs/images/help-center.png) | ![Exporting a workspace as a ZIP](web/public/help/export.webp) |

| Linked cards | Links on the Timeline |
|---|---|
| ![The relationships of a card, with related and blocking cards](web/public/help/relationships.webp) | ![Lines between linked cards on the Timeline, and the same in words below](web/public/help/dependencies.webp) |

| Import cards from a spreadsheet | Save a board as a template |
|---|---|
| ![Choosing what each column of a CSV file is](web/public/help/import-csv.webp) | ![Choosing what of a board goes into the template](web/public/help/save-template.webp) |

| Signed-in devices | Profile |
|---|---|
| ![The list of signed-in devices, each with a button to sign it out](web/public/help/sessions.webp) | ![The profile page with name, avatar, regional format and time zone](web/public/help/profile.webp) |

| Crafty, the assistant on your boards | A change it prepared, waiting for your click |
|---|---|
| ![Crafty beside a board, with the board in numbers and the kinds of questions it answers](web/public/help/crafty.webp) | ![A card with all its details that Crafty prepared, with Confirm and Not now](web/public/help/crafty-confirm.webp) |

| Backups with one button, or automatically | Testing an AI connection |
|---|---|
| ![The Backups page with the last backup, the schedule and the list of backups](web/public/help/backups.webp) | ![The result of a test: which model answered, in how long, and for how much](web/public/help/ai-test.webp) |

<sub>All screenshots show fictional sample data.</sub>

## Install on Windows

1. **Download** the Windows x64 ZIP under **Assets** in the [latest release](https://github.com/mohammed-gaber-ramadan/kanban-craft/releases/latest).
   To verify the download, run `Get-FileHash -Algorithm SHA256` on the ZIP in PowerShell and compare it with
   the accompanying `.sha256` file.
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

- Open **Instance administration → Backups and retention** to back up now or automatically (database and files, verified), to download a copy, and to
  go back to a backup. The files are in `.data\backups\`.
- For technicians, `scripts\backup-db.ps1` and `scripts\restore-db.ps1` do the same from PowerShell. See the
  [administrator guide](docs/guides/administrator.md#backups).
- To upgrade, stop Kanban Craft, extract the new version into a new folder, and move the `.data` folder and the
  `.env` file across. The new version backs up your data before it upgrades it.

Your data lives in the `.data` folder; `.env` holds the private database passwords created on first start —
keep both private. Everything for the person who runs an installation is in the
[administrator guide](docs/guides/administrator.md): backups, restoring, reset links, a mail server, and more.

### Good to know

- Kanban Craft serves **this computer only** (`localhost`). Sharing it across a network needs HTTPS and is not
  part of the Alpha.
- Someone forgot their password and there is no mail server? The administrator makes a link on the computer:
  `powershell -ExecutionPolicy Bypass -File scripts\admin.ps1 reset-link --email name@example.com`
- Crafty changes cards only on the board that is open, after your click. Across boards it reads.
- Not in this version: two-factor sign-in, changing an email address, email notifications, offline use, other languages and third-party extensions.
- Automation runs inside Kanban Craft while it is running; scheduled automations that were missed while it was
  stopped run once on the next start (if less than a day late).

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
git clone <this repository> kanban-craft
cd kanban-craft
powershell -ExecutionPolicy Bypass -File scripts\install-rust.ps1   # project-local Rust toolchain
npm ci
& ".\Start Kanban Craft.bat"                                      # sets up PostgreSQL, builds, starts
```

- **`Quick Check.bat`** — formatting, lint and unit tests (about 30 seconds).
- **`Full Quality Check.bat`** — all 17 quality gates: Rust and web lint and tests, database and API tests,
  production builds, the Claude Desktop extension, the 170 KB initial JavaScript budget, migrations, start-up smoke test, a backup and
  restore rehearsal, browser and accessibility tests, dependency audits, licence checks and a secret scan. It uses throwaway databases only.
- **`View Test Results.bat`** — the quality dashboard with the latest results.
- `scripts\dev.ps1` runs with hot reload; `scripts\package-release.ps1` builds the Windows ZIP (and checks that
  it contains no settings, data, test databases or reports).

More: [local development guide](docs/guides/local-development.md) ·
[product requirements](docs/phase-0/01-prd-and-mvp-scope.md) ·
[architecture](docs/phase-0/02-architecture-and-technology.md) ·
[roadmap](docs/phase-0/06-implementation-roadmap.md) · [decision records](docs/adr/) ·
[extensions guide](docs/guides/extensions.md) ·
[how to write Help Center articles](web/src/help/README.md) ·
[MCP and access tokens](docs/guides/mcp-integration.md), [Claude Code](docs/guides/claude-code.md),
[Claude Desktop](docs/guides/claude-desktop.md), [Codex](docs/guides/codex.md), [ChatGPT](docs/guides/chatgpt.md),
[workspace export](docs/guides/workspace-export.md) and [import](docs/guides/workspace-import.md),
[CSV import](docs/guides/csv-import.md) ·
[administrator guide](docs/guides/administrator.md) ·
[v0.7.0 Alpha release notes](docs/releases/v0.7.0-alpha.md), [v0.6.0](docs/releases/v0.6.0-alpha.md).

## Licence

[MIT](LICENSE). Kanban Craft is an independent open-source project; its interface, branding and artwork are
original. Other product names belong to their owners.
