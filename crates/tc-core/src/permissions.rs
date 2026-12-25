//! Workspace roles, board roles and the actions they allow (PRD §1.5, the
//! approved permission matrix). These pure rules are enforced by the HTTP layer
//! for every request, mirrored by the PostgreSQL row-level security policies
//! (migration 4) and only *mirrored* by the web app to hide controls.
//!
//! | Capability                                   | Owner | Admin          | Member           | Viewer |
//! |----------------------------------------------|:-----:|:--------------:|:----------------:|:------:|
//! | Edit workspace name/description              | ✓     | ✓              |                  |        |
//! | Archive / restore workspace                  | ✓     |                |                  |        |
//! | Invite / remove members, change roles        | ✓     | ✓ (not owners) |                  |        |
//! | Export the workspace's data                  | ✓     | ✓              |                  |        |
//! | Transfer ownership                           | ✓     |                |                  |        |
//! | Create boards                                | ✓     | ✓              | ✓                |        |
//! | See workspace-visible boards                 | ✓     | ✓              | ✓                | ✓      |
//! | Manage / delete a board (from archive)       | ✓     | ✓              | board admin only |        |
//!
//! Board access: workspace-visible boards are seen by every member and edited by
//! members and above; private boards only by their explicit board members.
//! Workspace owners and admins can always manage every board (recovery access).
//! A workspace viewer stays read-only whatever board role they hold.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceRole {
    Owner,
    Admin,
    Member,
    Viewer,
}

impl WorkspaceRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Admin => "admin",
            Self::Member => "member",
            Self::Viewer => "viewer",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "owner" => Some(Self::Owner),
            "admin" => Some(Self::Admin),
            "member" => Some(Self::Member),
            "viewer" => Some(Self::Viewer),
            _ => None,
        }
    }

    /// Owners and admins: member management and recovery access to every board.
    pub fn is_manager(self) -> bool {
        matches!(self, Self::Owner | Self::Admin)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    ViewWorkspace,
    /// Rename or describe the workspace.
    EditWorkspace,
    /// Archive or restore the workspace.
    ArchiveWorkspace,
    /// Take a copy of the workspace's data (also of an archived one).
    ExportWorkspace,
    CreateBoard,
    /// See the board directory (workspace-visible boards).
    ViewBoard,
    /// Star or unstar a board for oneself.
    FavoriteBoard,
    /// Baseline right to edit lists and cards on workspace-visible boards.
    /// Board roles refine it per board, see [`can_board`].
    EditBoardContent,
    /// See the member list of the workspace.
    ViewMembers,
    /// Invite members, revoke invitations, change roles, remove members
    /// (further limited by [`can_change_role`] and [`can_remove_member`]).
    ManageMembers,
    /// Hand the owner role to another member.
    TransferOwnership,
}

pub fn can(role: WorkspaceRole, action: Action) -> bool {
    use Action::*;
    use WorkspaceRole::*;
    match action {
        ViewWorkspace | ViewBoard | FavoriteBoard | ViewMembers => true,
        EditWorkspace | ManageMembers | ExportWorkspace => matches!(role, Owner | Admin),
        ArchiveWorkspace | TransferOwnership => matches!(role, Owner),
        CreateBoard | EditBoardContent => matches!(role, Owner | Admin | Member),
    }
}

/// Whether `actor` may invite someone with `role`. Nobody is invited as owner:
/// ownership is only ever handed over by an owner.
pub fn can_invite(actor: WorkspaceRole, role: WorkspaceRole) -> bool {
    role != WorkspaceRole::Owner && actor.is_manager()
}

/// Whether `actor` may change a member's role from `from` to `to`. The owner
/// role is never granted this way (see [`Action::TransferOwnership`]); admins
/// cannot touch owners. Demoting an owner is allowed for owners as long as
/// another owner remains (checked by the store and the database).
pub fn can_change_role(actor: WorkspaceRole, from: WorkspaceRole, to: WorkspaceRole) -> bool {
    use WorkspaceRole::*;
    if to == Owner {
        return false;
    }
    match actor {
        Owner => true,
        Admin => from != Owner,
        Member | Viewer => false,
    }
}

/// Whether `actor` may remove a member whose role is `target`. Everyone may
/// leave (`is_self`), except the last owner (checked by the store).
pub fn can_remove_member(actor: WorkspaceRole, target: WorkspaceRole, is_self: bool) -> bool {
    use WorkspaceRole::*;
    if is_self {
        return true;
    }
    match actor {
        Owner => true,
        Admin => target != Owner,
        Member | Viewer => false,
    }
}

/// Explicit role on a board. Workspace owners and admins retain recovery access.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BoardRole {
    Admin,
    Editor,
    Viewer,
}

impl BoardRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Admin => "admin",
            Self::Editor => "editor",
            Self::Viewer => "viewer",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "admin" => Some(Self::Admin),
            "editor" => Some(Self::Editor),
            "viewer" => Some(Self::Viewer),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BoardVisibility {
    Workspace,
    Private,
}

impl BoardVisibility {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Workspace => "workspace",
            Self::Private => "private",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "workspace" => Some(Self::Workspace),
            "private" => Some(Self::Private),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BoardAction {
    /// See the board, its lists, cards and archived items.
    View,
    /// Lists and cards: create, edit, move, duplicate, archive, restore.
    Edit,
    /// Settings, visibility, membership, archive, restore and deletion.
    Manage,
}

/// Resolve access for workspace-visible and private boards. A workspace viewer
/// cannot acquire write privileges through a board assignment.
pub fn can_board(
    workspace_role: WorkspaceRole,
    private: bool,
    board_role: Option<BoardRole>,
    action: BoardAction,
) -> bool {
    use BoardAction::*;
    use BoardRole::*;
    use WorkspaceRole::{Admin as WorkspaceAdmin, Owner, Viewer as WorkspaceViewer};
    if matches!(workspace_role, Owner | WorkspaceAdmin) {
        return true;
    }
    if private && board_role.is_none() {
        return false;
    }
    match action {
        View => true,
        Edit if workspace_role == WorkspaceViewer => false,
        Edit => matches!(board_role, Some(Admin | Editor)) || (!private && board_role.is_none()),
        Manage if workspace_role == WorkspaceViewer => false,
        Manage => board_role == Some(Admin),
    }
}

/// Which board roles a workspace member can be given: workspace viewers are
/// read-only everywhere, so they can only be board viewers.
pub fn board_role_allowed(workspace_role: WorkspaceRole, board_role: BoardRole) -> bool {
    workspace_role != WorkspaceRole::Viewer || board_role == BoardRole::Viewer
}

#[cfg(test)]
mod tests {
    use super::*;
    use WorkspaceRole::*;

    const ALL: [WorkspaceRole; 4] = [Owner, Admin, Member, Viewer];

    /// The approved matrix, row by row, for every role.
    #[test]
    fn workspace_matrix() {
        let expect = |action: Action, allowed: &[WorkspaceRole]| {
            for r in ALL {
                assert_eq!(can(r, action), allowed.contains(&r), "{r:?} {action:?}");
            }
        };
        expect(Action::EditWorkspace, &[Owner, Admin]);
        expect(Action::ArchiveWorkspace, &[Owner]);
        expect(Action::ManageMembers, &[Owner, Admin]);
        expect(Action::ExportWorkspace, &[Owner, Admin]);
        expect(Action::TransferOwnership, &[Owner]);
        expect(Action::CreateBoard, &[Owner, Admin, Member]);
        expect(Action::EditBoardContent, &[Owner, Admin, Member]);
        expect(Action::ViewBoard, &ALL);
        expect(Action::ViewMembers, &ALL);
        expect(Action::FavoriteBoard, &ALL);
    }

    #[test]
    fn invitations_never_grant_owner() {
        for actor in ALL {
            assert!(!can_invite(actor, Owner));
        }
        for role in [Admin, Member, Viewer] {
            assert!(can_invite(Owner, role) && can_invite(Admin, role));
            assert!(!can_invite(Member, role) && !can_invite(Viewer, role));
        }
    }

    #[test]
    fn role_changes() {
        // Nobody grants owner by a role change.
        for actor in ALL {
            for from in ALL {
                assert!(!can_change_role(actor, from, Owner));
            }
        }
        // Owners change anyone (last-owner protection is enforced by the store).
        assert!(can_change_role(Owner, Owner, Admin));
        assert!(can_change_role(Owner, Viewer, Admin));
        // Admins change non-owners only, never escalate to owner.
        assert!(can_change_role(Admin, Member, Admin));
        assert!(can_change_role(Admin, Admin, Viewer));
        assert!(!can_change_role(Admin, Owner, Member));
        // Members and viewers change nobody.
        for actor in [Member, Viewer] {
            for from in [Admin, Member, Viewer] {
                for to in [Admin, Member, Viewer] {
                    assert!(!can_change_role(actor, from, to));
                }
            }
        }
    }

    #[test]
    fn member_removal() {
        assert!(can_remove_member(Owner, Owner, false));
        assert!(can_remove_member(Admin, Admin, false));
        assert!(!can_remove_member(Admin, Owner, false));
        assert!(!can_remove_member(Member, Viewer, false));
        assert!(!can_remove_member(Viewer, Member, false));
        for r in ALL {
            assert!(can_remove_member(r, r, true), "anyone may leave");
        }
    }

    #[test]
    fn role_round_trip() {
        for r in ALL {
            assert_eq!(WorkspaceRole::parse(r.as_str()), Some(r));
        }
        assert_eq!(WorkspaceRole::parse("root"), None);
        for r in [BoardRole::Admin, BoardRole::Editor, BoardRole::Viewer] {
            assert_eq!(BoardRole::parse(r.as_str()), Some(r));
        }
        for v in [BoardVisibility::Workspace, BoardVisibility::Private] {
            assert_eq!(BoardVisibility::parse(v.as_str()), Some(v));
        }
        assert_eq!(BoardVisibility::parse("public"), None);
    }
}

#[cfg(test)]
mod board_access_tests {
    use super::*;

    #[test]
    fn private_boards_require_membership_except_for_recovery_roles() {
        for workspace_role in [WorkspaceRole::Member, WorkspaceRole::Viewer] {
            for action in [BoardAction::View, BoardAction::Edit, BoardAction::Manage] {
                assert!(!can_board(workspace_role, true, None, action));
            }
        }
        for workspace_role in [WorkspaceRole::Owner, WorkspaceRole::Admin] {
            assert!(can_board(workspace_role, true, None, BoardAction::Manage));
        }
    }

    #[test]
    fn board_roles_and_workspace_viewer_limit_writes() {
        assert!(can_board(
            WorkspaceRole::Member,
            true,
            Some(BoardRole::Editor),
            BoardAction::Edit
        ));
        assert!(!can_board(
            WorkspaceRole::Member,
            true,
            Some(BoardRole::Editor),
            BoardAction::Manage
        ));
        assert!(!can_board(
            WorkspaceRole::Member,
            true,
            Some(BoardRole::Viewer),
            BoardAction::Edit
        ));
        assert!(can_board(
            WorkspaceRole::Member,
            true,
            Some(BoardRole::Admin),
            BoardAction::Manage
        ));
        assert!(!can_board(
            WorkspaceRole::Viewer,
            true,
            Some(BoardRole::Admin),
            BoardAction::Edit
        ));
        assert!(!can_board(
            WorkspaceRole::Viewer,
            true,
            Some(BoardRole::Admin),
            BoardAction::Manage
        ));
        assert!(can_board(
            WorkspaceRole::Member,
            false,
            None,
            BoardAction::Edit
        ));
        assert!(!can_board(
            WorkspaceRole::Member,
            false,
            None,
            BoardAction::Manage
        ));
        assert!(can_board(
            WorkspaceRole::Viewer,
            false,
            None,
            BoardAction::View
        ));
        assert!(!can_board(
            WorkspaceRole::Viewer,
            false,
            None,
            BoardAction::Edit
        ));
    }

    #[test]
    fn workspace_viewers_only_get_board_viewer() {
        assert!(board_role_allowed(WorkspaceRole::Viewer, BoardRole::Viewer));
        assert!(!board_role_allowed(
            WorkspaceRole::Viewer,
            BoardRole::Editor
        ));
        assert!(!board_role_allowed(WorkspaceRole::Viewer, BoardRole::Admin));
        assert!(board_role_allowed(WorkspaceRole::Member, BoardRole::Admin));
    }
}
