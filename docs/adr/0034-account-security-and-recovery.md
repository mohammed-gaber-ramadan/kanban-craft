# ADR-0034: Passwords, recovery, sessions, the security log, and deleting an account

- Status: Implemented in v0.5.0 Alpha.
- Date: 2026-12-27

## Context
I9 asks for changing and recovering a password, a profile, a list of sessions, deleting an account and a security log
(FR-AUTH-02, 05 to 07, FR-PRV-02, 04). Kanban Craft has to stay useful without an email server, and most installations have
none. AI assistants with access tokens (ADR-0029, ADR-0031) act for a person too.

## Decision

**Changing a password** needs the current one, ends every other browser session and every open recovery link, and gives this
browser a new session token. Access tokens and connected apps don't use the password: they stay unless the person ticks that
they should go as well.

**Recovery works by a link and never by a new password**
- 256 random bits, stored only as a SHA-256 hash, valid once and for 30 minutes. A new link replaces the one before.
- Asking always gets the same neutral answer, and the work happens after the answer, so neither text nor time tells whether an
  address has an account. Limits: per address of the network (answered with 429) and per account (silent, because saying so would
  tell that the account exists).
- With an SMTP server the link is emailed. Without one the request is noted in the security log, and the administrator makes a
  link with `reset-link` on the server's own computer. No page and no API ever shows a link, not to administrators either:
  whoever could take over an account with it would need access to the computer already.
- Here the tick for assistants and tokens is set, because somebody else may have known the old password.
- No default password, no master key. The first administrator can recover their own account the same way.

**SMTP** uses `lettre` (MIT/Apache-2.0; one part of it is 0BSD, which `deny.toml` now allows) with the encryption of Windows. It refuses to go on without encryption, except to a mail server on the same
computer. Only recovery links are sent.

**Sessions** list what the browser says about itself ("Chrome on Windows"), when it signed in, was last used and ends. Network
addresses are neither stored nor looked up. A session that is ended also loses its live connection at once.

**The profile** keeps the format and the time zone of a person as a choice of showing. Stored moments never change. A start
without a time stays the same day in every zone (ADR-0028).

**Security log**
- Its own append-only table, written by the server only, separate from the history of boards. Row-level security lets people read
  what is about them; administrators of the installation read everything, but names of workspaces they aren't in are left out.
- It holds no password, token, link or network address. It is kept for 180 days, adjustable from 30 to 3650, and pruned hourly.

**Deleting an account**
- The row in `users` stays with its id, without anything personal, and shows as *Former member*. References from cards, comments
  and history stay valid, so shared work doesn't fall apart.
- The database function `tc_delete_account` does everything in one transaction. It refuses when the person is the only owner of a
  workspace with others in it, or the only administrator of the installation. It never picks a successor. Workspaces with nobody
  else in them go too, but only those the person agreed to by name.
- Text people typed is never searched or changed, and the page says so.
- Automations of the person are turned off, because they ran with that person's rights (ADR-0024).

**Administrator commands** are part of the server program and need the computer it runs on. They have fixed exit codes, never log a
link, and `scripts\admin.ps1` runs them with the right settings. There is no remote administration.

## Not chosen
- Signing out assistants with every password change: a routine change would silently break integrations people rely on.
- A button that shows a reset link to administrators in the browser: a stolen administrator session could then take over every
  account.
- Security questions or a temporary password: weaker, and somebody else would know the password.
- Removing rows of a deleted person: comments and history of others would lose their context, or go with them.

## Consequences
- Recovery without email needs somebody with access to the computer.
- An email address can't be changed yet, and an administrator can't delete another person's account.
- After a restore, a deleted account could come back: see ADR-0036.
