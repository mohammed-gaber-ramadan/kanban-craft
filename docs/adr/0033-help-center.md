# ADR-0033: The Help Center is part of the web app

Status: accepted, 25 December 2026

## Context

People should be able to install, understand and use Kanban Craft without outside documents or support. The help has to work without internet, look like the rest of the app, be searchable, and stay right while the app changes. The first board page may load at most 170 KB of JavaScript (gzip).

## Decision

- The articles are Markdown files in `web/src/help/en/`, built into the web app and loaded only when the Help Center is opened. They always belong to the running version.
- A small reader of our own (`web/src/features/help/parse.ts`) understands just what the articles use and produces React elements, never HTML from text. No Markdown library was added.
- Search runs in the browser over the title, keywords, headings and text of every section. No index file and no server request.
- Addresses are `#/help/<article>?at=<heading>`. They also work before signing in, because the first account and a lost password are explained there. The articles hold no data of the installation.
- Pictures are taken by a test program from fictional sample data, with the numbers drawn on, so they can be made again after a change of the design. They are WebP files loaded with the article that shows them.
- `help.test.ts` fails when a link, heading or picture is missing, and when an article names a button or label that isn't a text of the app.

## Alternatives

- **A separate documentation site:** needs internet or a second thing to install, and drifts away from the installed version.
- **Articles in the database:** could be edited while running, but would need rights, migrations and a way to update them. Nobody asked for editable help.
- **A Markdown library with HTML output:** larger, and needs cleaning of the HTML for no gain.

## Consequences

- Changing a feature means changing its article in the same commit; the test points to renamed labels, not to changed behaviour, so a person still has to read it.
- The release package carries about 2 MB of pictures (`dist/help`).
- Articles are in English only, like the app. Another language would be a second folder beside `en`.
