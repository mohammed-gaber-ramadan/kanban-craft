# ADR-0032: Workspace export is a background job that streams rows and files to disk

- Status: Proposed — implemented on `feature/phase-1g-advanced-mcp-productivity`, awaiting PO review
- Date: 2026-12-25

## Context
FR-PRV-01 asks for a workspace as JSON, plus attachments as a ZIP. The PO moved it forward from I9 to v0.4.0 and asked for
progress, checksums, a versioned format for a later import, isolation between workspaces, no secrets, temporary files that
clean themselves up, and large workspaces without much memory.

## Decision

**A list decides what is exported**
- `TABLES` in `tc-store/src/export.rs` names each table and column. What stays out is in `LEFT_OUT_TABLES` and
  `LEFT_OUT_COLUMNS` with a reason. A test compares them with the database's own catalogue, so a new secret column can't
  slip into exports, nor a new feature be missing from them.
- Rows keep the names and ids of the database. Another "nicer" shape would need its own mapping for export and for import.

**Read as the person, in one snapshot**
- The transaction is read-only and repeatable-read, in UTC, under the same row-level security as every request (ADR-0006).
  Owners and admins see private boards there already, so no rule had to be widened.
- The right to export (`Action::ExportWorkspace`: owner, admin) is checked at the start, when data is read, when the file is
  recorded, and at each download.

**To disk, piece by piece**
- Rows come through a cursor, 500 at a time; files are copied 128 KB at a time. The ZIP is written with the `zip` crate
  (MIT), with only its Deflate feature. Files that are compressed already are stored as they are.
- It is a job inside the server, not in the job queue: it belongs to a person waiting for it, and a half-made file is of no
  use after a restart. Limits: two at a time, one per workspace, three finished files per person.

**Short-lived files, lasting record**
- The file is in the data folder under a random id, never in the web folder, and goes after an hour, on request, or when the
  server starts. `workspace_exports` keeps who, when, which kind, size, checksum and result.

## Not chosen
- Streaming straight into the download: no checksum beforehand, no progress, and an error in the middle looks like a
  finished file.
- `pg_dump`: a whole database with all secrets, and tied to PostgreSQL.
- An MCP tool or access-token permission for it: a program could then take everything at once. Not asked for.
- Encrypting the file with a password: the ZIP format's own encryption is weak, and other kinds can't be opened with
  Windows. The page says to keep the file private.

## Consequences
- An import can be built on format version 1; a test already rebuilds a workspace from it in an empty database.
- Exports need free disk space, about the size of the uploads. Measured with 400 MB of uploads: 17 seconds, and the server's
  memory went from 16 to 17 MB.
- A migration that adds a table or column makes a test fail until someone decides whether it is exported.
