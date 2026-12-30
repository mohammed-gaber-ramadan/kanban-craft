# The Help Center's articles

What people read under **Help Center** in Kanban Craft. The articles are plain Markdown files that become part of the web app, so they work without internet and always belong to the version that is running.

## Change an article

1. Look at the screen you describe. Write what is there, not what is planned.
2. Edit its file in `en/<category>/`.
3. Run `npm test -w web -- src/features/help`. It checks the links, the pictures, and that every `**name on the screen**` is really a text of the app. When a button is renamed, this test names the articles to change.
4. If the screen looks different now, [make the pictures again](#pictures).

When you change a feature, change its article in the same commit.

## Add an article

Make `en/<n-category>/<n-name>.md`. The numbers only set the order; the name is the address (`#/help/<name>`) and shouldn't change later, because people keep links. Categories are in `en/categories.json`.

```markdown
---
title: Labels
summary: One sentence that says what the reader can do afterwards.
keywords: words people may search for that aren't in the text
---
The first paragraph.

## A heading
```

## What can be used

| Write | For |
|---|---|
| `**Archived items**` | A name exactly as it is on Kanban Craft's screen (tested) |
| `*Install*` | A name in another program, or an example |
| `` `kanban-craft.mcpb` `` | Files, addresses, values |
| `<kbd>Ctrl+K</kbd>` | Keys |
| `[text](help:dates)`, `[text](help:dates#time-zones)` | Another article, and a heading in it |
| `[text](app:/my-work)` | A page of the app |
| `[text](https://…)` | A website; opens in a new tab |
| `> [!TIP]`, `> [!NOTE]`, `> [!WARNING]` | A box; the text follows on the next `>` lines |
| Lists, numbered lists, tables, `##` and `###` | As usual |
| Code blocks marked `powershell`, `json`, `toml` or `text` | Commands and settings, with a **Copy** button |
| Code blocks marked `prompt` | Something to say to an assistant, with a **Copy** button |
| `![What it shows](board.webp)` | A picture from `web/public/help/` |

In code blocks, `{{origin}}` becomes the address Kanban Craft is open at. HTML isn't supported. The reader is `web/src/features/help/parse.ts`.

## Pictures

They are taken by a program from made-up sample data (Northwind Studio, in `web/e2e/sample.ts`) on a test database, never from real boards. With the server built (`cargo build --release -p tc-app`) and the web app built (`npm run build`), in PowerShell:

```powershell
$env:TC_HELP_SHOTS = "1"
npx -w web playwright test --project=help-pictures
```

To make only some of them, name them: `$env:TC_HELP_ONLY = "profile,sessions"`.

The pictures of Crafty and of the Backups page need made-up services, so they have a program of their own: `$env:TC_CRAFTY_SHOTS = "1"` and `--project=crafty-pictures`.

This writes `web/public/help/*.webp` and their sizes in `en/pictures.json`. Which parts get a number is in `web/e2e/help-pictures.spec.ts`; the numbered list under a picture has to match. Look at the pictures before you commit them.

## Contextual help

`<HelpLink to="automation?at=limits" about="…" />` puts **Help** beside something that needs explaining. The test checks that the article and the heading exist.
