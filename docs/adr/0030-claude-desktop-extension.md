# ADR-0030: Claude Desktop connects through a small program in an .mcpb file

- Status: Proposed — implemented on `feature/phase-1g-advanced-mcp-productivity`, awaiting PO review
- Date: 2026-12-25

## Context
Claude Desktop installs local extensions (`.mcpb` files, the MCPB format). It starts the program inside and talks to it
through standard input and output. Kanban Craft answers over HTTP at `/mcp`; ADR-0029 decided against a second,
command-line server. Claude Desktop's own remote connectors come from Anthropic's servers, so they would need Kanban
Craft on the public internet.

## Decision

**A bridge, not a second server**
- `kanban-craft-mcp.exe` passes messages on and answers back, unchanged. It knows no tools, boards or permissions: all of
  that stays in the server, once.
- It answers by itself only what is about the connection: `ping`, and what is wrong when the server can't be used.

**Rust, in one file**
- Same language and workspace as the server; C runtime linked in, so nothing has to be installed. About 1 MB.
- One new direct dependency, `ureq` (a small blocking HTTP client) with Windows' own TLS. Messages are JSON lines, so no
  MCP library and no async runtime.

**When Kanban Craft isn't running**
- Signing on still succeeds. The tool list then has one tool that explains the problem and checks again. Without this,
  Claude Desktop shows a broken extension, and starting Kanban Craft later wouldn't help until a restart.
- The server is tried again every ten seconds; when it answers, Claude Desktop is told to fetch the tools.
- A refused token isn't tried again by itself, so it can't use up the limit for wrong tokens.
- A change whose answer was lost is never sent twice. Claude is told that it may have been made, and to look first.

**The token**
- Marked `sensitive` in the manifest, so Claude Desktop keeps it in the system's protected storage and passes it in an
  environment variable. It is never logged. Redirects are refused, so it goes only to the address entered.

**Delivery**
- The app itself offers the file under Developer integrations, so extension and server have the same version.
- Releases hold it in the ZIP and as a separate file with a checksum.

## Not done, and why
- *Signing.* Needs a certificate that costs money. Without it Claude Desktop and Windows may show a warning.
- *macOS and Linux.* Kanban Craft is packaged for Windows only. The program has no Windows-only code.
- *Anthropic's extension directory.* Publishing is the Product Owner's decision.

## Consequences
- New tools reach Claude Desktop without a new extension, because the list comes from the server. The manifest's copy of
  the list, shown before installing, is checked by a test.
- One more program to build. It has its own build folder and is only rebuilt when it changes; if that fails, Kanban Craft
  still starts and the page says that the file is missing.
