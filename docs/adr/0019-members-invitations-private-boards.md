# ADR-0019: Members, invitation links and private boards

- Status: Accepted (Phase 1C, increment I3)
- Date: 2026-12-22

## Context and problem
Phase 1C adds team management: workspace members and roles (owner, admin, member, viewer), invitations that
work without an email service, ownership transfer, workspace-visible and private boards, and board
membership. The approved permission matrix (PRD §1.5) must hold in the web app, the server and the database,
with no privilege escalation, no cross-workspace exposure and never a workspace without an owner. Registration
stays invite-only by default (decision D1), so invitations must also be the way in for new people.

## Decision
- **One rule set, three enforcement points.** `tc-core::permissions` holds the pure rules (`can`,
  `can_invite`, `can_change_role`, `can_remove_member`, `can_board`, `board_role_allowed`) with tests per
  matrix row. Every handler checks them. Migration 4 enforces the same rules again with row-level security
  (RLS) policies and two triggers. The web app mirrors the rules (`web/src/lib/roles.ts`) only to hide
  controls.
- **Owner role.** Never granted by a role change or an invitation; only by an owner's *transfer*, which needs
  the workspace name typed exactly. The new owner is promoted before the old owner becomes an admin. A
  database trigger (`TC001`, answered as `409 last_owner`) refuses any change that would leave a workspace
  without an owner.
- **Invitation links.** A random 256-bit token; only its SHA-256 is stored. The token is returned once, at
  creation, and the web app turns it into a `#/invite/<token>` link (the URL fragment never reaches a server
  or its logs; the API receives the token only in request bodies). Links are single-use, expire after 1–30
  days (default 7), can be revoked, and can optionally be bound to one email address. Their role, workspace,
  email and expiry are immutable (trigger `TC002`). An invitee proves possession of the token by putting its
  hash in the transaction context (`app.invite_token_hash`); RLS then reveals that one invitation and the
  workspace name, and lets that user join with exactly the invited role while it is pending.
  Acceptance locks the invitation row, so concurrent uses serialise and only one succeeds.
- **Invite-only registration.** Registration with a valid invitation is accepted even when open registration
  is off; the account is created and the workspace joined in one transaction, so a failed invitation leaves
  no account behind.
- **Private boards.** `boards.visibility` is `workspace` (default) or `private`. Private boards are visible
  only to their board members and to workspace owners/admins (recovery access, shown in the UI). For anyone
  else they answer `404`, exactly like a board that does not exist. Lists and cards inherit their board's
  visibility in RLS.
- **Board membership.** `board_members` (board admin, editor, viewer) references `workspace_members`, so
  leaving or being removed from a workspace removes every board membership in it. The creator of a board
  becomes its board admin. Workspace viewers can only be board viewers. Board writes need `tc_can_edit_board`;
  settings, visibility, membership, archive and deletion need `tc_can_manage_board`.
- **Upgrade.** Forward-only and additive: existing boards stay workspace-visible and their creators (if still
  members) become board admins, which is what "the creator manages the board" meant in Phase 1B. The backfill
  briefly lifts forced RLS for the schema owner inside the migration transaction. `API_VERSION` is now 3.

## Consequences
- The matrix is tested per role and action at three levels: pure rules, HTTP (`members_api.rs`) and direct
  SQL against RLS (no context ⇒ no rows; members can't promote themselves or join private boards; the last
  owner can't be removed).
- Invitation links can be copied only when created. Lost links are revoked and created again.
- Board-level checks add one indexed lookup per board query and per list/card row visibility check. The
  initial board bundle stays within budget (measured in the completion report).
- Email delivery of invitations (FR-WS-02 "emailed if configured") and notifications remain later work.
