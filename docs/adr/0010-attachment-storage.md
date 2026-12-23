# ADR-0010: Attachment storage abstraction, local disk first

- Status: Accepted (approved by Product Owner) · Alpha implementation details in
  [ADR-0020](0020-alpha-realtime-and-card-essentials.md) (native local folder, trait deferred, image types proven by content)
- Date: 2026-12-22

## Decision
A `BlobStore` trait (put / get-stream / delete / exists). MVP driver: local filesystem under `/data/attachments`
on a Docker volume. An S3-compatible driver comes post-MVP behind the same trait.
Uploads are streamed with per-file and per-workspace limits, content type sniffed, stored under random ids,
original names sanitised and kept in the database. Downloads go through authorised endpoints with
attachment disposition and nosniff; only raster images may preview inline.

## Consequences
- No paid storage required; backups include the volume.
- Single-instance assumption for local storage (multi-instance needs the S3 driver or a shared volume).
