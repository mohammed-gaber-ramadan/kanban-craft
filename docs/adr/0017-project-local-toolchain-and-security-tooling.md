# ADR-0017: Project-local Rust toolchain and free local security tooling

- Status: Accepted (Phase 1B remediation, within the Product Owner's environment instructions)
- Date: 2026-12-22

## Context and problem
Phase 1A reused a Rust toolchain located in another project's folder (through the user-level
`RUSTUP_HOME`), creating a cross-project dependency. Security scans (`cargo audit`, `cargo deny`, Gitleaks)
had not been run locally.

## Decision
- `scripts\install-rust.ps1` installs the version pinned in `rust-toolchain.toml` (1.98.1, with rustfmt
  and clippy) into `.tools\rustup` and `.tools\cargo-home` using the official `rustup-init.exe`, whose
  SHA-256 is checked against the published value. It does not modify PATH, the registry or any global
  setting. `scripts\common.ps1` points `RUSTUP_HOME`, `CARGO_HOME` and PATH at it for its own process.
- `cargo-audit` 0.23 and `cargo-deny` 0.22 are installed into `.tools\cargo-home\bin`; Gitleaks 8.30.1 is
  downloaded to `.tools\gitleaks` (release checksum verified). All are free and run locally;
  `scripts\ci.ps1` runs them.
- `deny.toml` allows only the permissive licences in use and denies unknown registries/git sources and
  wildcard versions. `.cargo/audit.toml` lists the two documented exceptions (crates in `Cargo.lock` that
  are not compiled, see the Phase 1B report).

## Consequences
- Kanban Craft no longer depends on another project's files. The user-level `RUSTUP_HOME` pointing at the
  other project was left untouched (not ours to change); the scripts override it per process.
- About 1 GB of tools lives in `.tools\` (git-ignored).
