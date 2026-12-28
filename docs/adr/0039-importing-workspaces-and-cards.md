# ADR-0039: An import makes a new workspace, and the server checks every row before it writes any

- Status: Implemented in v0.5.0 Alpha.
- Date: 2026-12-28

## Context
Workspaces could be exported since v0.4.0 (ADR-0032) but not read back. The approved scope adds that, with a preview, a check and a
result, and also cards from a CSV file. Both kinds of file come from outside and can't be trusted. Neither may touch what is already there.

## Decision
**A workspace import**
- Reads export format version 1, as ZIP or JSON, from v0.4.0 on. There is no second format.
- Always makes a new workspace, with new ids for everything. Merging into an existing one is not possible.
- The preview and the import are the same code: each row is checked against a list of rules for its table, renumbered and handed on.
  The preview throws the rows away, the import writes them. So the preview can't promise something else than what happens.
- Damage (a missing parent, a repeated id, a wrong type, a wrong checksum) refuses the whole file and names the place. What this
  installation doesn't know, or can't take over, is left out with a warning.
- Everything is written in one transaction, after the files are in place. If it fails, is cancelled, or the server stops, nothing is left.
- `tc_import_rows()` writes only into a workspace that the same person created in the same transaction. The database itself makes sure
  that an import can't add to something that exists.

**People**
- No account is made, nobody is invited, and nobody gets access because a name or address is the same. Only the importer can say which
  person in the file they are.
- Others keep their name on what they wrote (`author_name` and its siblings), without an account behind it. Their assignments are left
  open and listed.

**Quiet**
- Rules are imported turned off, retention stays off, and no notification, reminder or automation starts while rows are written.

**Files**
- ZIP entries are read by name from the manifest, never unpacked by their own path. Encrypted archives, unsafe names, and entries larger
  than they say are refused. Each file must match its size and SHA-256.

**CSV**
- The browser reads the file, guesses the columns and shows a preview. The server gets rows, not the file, and checks each one again by the
  rules a card always has.
- All rows are added, or none. Each import has an id, so sending it twice adds the cards once.
- It only adds cards. One entry in the board's activity says that a file was imported.
- What isn't clear is asked (is 03/04 April or March?), never guessed. People are matched only when exactly one person on the board fits.

## Not chosen
- Matching people by email address: the address in a file proves nothing about who may see the workspace.
- Merging an export into a workspace: every table would need rules for conflicts, and a mistake couldn't be undone.
- Importing what could be read from a damaged file: people would find the gaps much later.
- Reading `.xlsx`, or files of other tools: each needs its own reader. CSV covers the need.
- A CSV library: the reader is about a hundred lines, runs in the browser and is tested with the awkward cases.
- An access-token permission or MCP tool: a program could then fill the server. Not asked for.

## Consequences
- Importing the same export twice makes two workspaces. The preview says so.
- New columns must be added to the rules of the import as well as to the export; a test compares both with the database.
- Export files that people edited by hand are refused when they are ZIPs, because of the checksums. A JSON file has none inside and is
  judged by its content.
- `workspace_imports` and `card_imports` keep who imported what and when, never the file.
