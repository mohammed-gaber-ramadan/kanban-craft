---
title: Quality checks
summary: For those who have the source code: check everything with a double-click and read the results.
keywords: test quality check dashboard gates ci developer launcher results verify
---
These files are in the source code of Kanban Craft, not in the ZIP for users.

| Double-click | What it does |
|---|---|
| `Quick Check.bat` | Formatting, code rules and fast tests. About half a minute |
| `Full Quality Check.bat` | All quality checks: tests of server, database and pages, accessibility, size limits, upgrades, licences and known security problems. This takes a while |
| `View Test Results.bat` | Opens the dashboard with the latest results |

The checks use databases of their own that are thrown away afterwards. Your boards aren’t touched, and Kanban Craft can keep running.

The dashboard shows for each check whether it passed, how long it took, and what to look at if it didn’t.
