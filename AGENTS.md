# Kanban Craft release workflow

When you publish a Kanban Craft GitHub release, follow the [release closeout checklist](docs/guides/local-development.md#7-close-out-a-github-release) in the same task. After verifying the published release and downloads, check for active local jobs, clear only the two approved Cargo debug cache folders if safe, and report the measured space recovered or the reason cleanup was deferred. The project owner's standing authorization covers this cleanup at release closeout.

## Local quality checks

Follow the [local test workflow](docs/guides/local-development.md#8-run-local-checks-efficiently). Reuse applicable results and wait for any existing test run. Capture new runs in a local log and review the final summary and relevant failures after exit. Resume interrupted verification with the unfinished checks. Repeat a check only after addressing its failure or changing what it covers.

While working, run only the checks that cover the change; run the complete set once, on the finished candidate. Read summaries and failures instead of complete logs, and the needed part of a file instead of all of it. This saves time and AI tokens without skipping a check.

## Standing rules

- Never edit a migration that is committed. Add a new one.
- Never test against the database in `TC_DATABASE_URL`, and don't stop a Kanban Craft the owner is running. Use the test databases, `target-ci` and disposable installations.
- Publishing, live AI provider calls and anything that costs money need the owner's approval for that occasion.
- A change people can see comes with its help article, its line in the draft release notes and, where a decision was made, an ADR.
- Report results as passed, failed or not tested, with the exact count and the log.
