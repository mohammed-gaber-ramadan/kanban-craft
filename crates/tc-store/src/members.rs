//! Workspace members, invitations, ownership transfer and board membership.
//!
//! Permission *decisions* are made by the HTTP layer with `tc_core::permissions`;
//! the queries here are additionally constrained by the row-level security
//! policies of migration 4 (who may change which membership rows, invitation
//! visibility by token, and the "always one owner" trigger).

use crate::error::map_constraint;
use crate::workspaces::WorkspaceSummary;
use crate::{Db, StoreError, Tx, WorkspaceTx};
use serde::Serialize;
use sqlx::FromRow;
use tc_core::WorkspaceRole;
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct Member {
    pub user_id: Uuid,
    pub display_name: String,
    pub email: String,
    /// Colour and initials they chose (`teal/AB`), if any.
    pub avatar: Option<String>,
    pub role: String,
    #[serde(with = "time::serde::rfc3339")]
    pub joined_at: OffsetDateTime,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct Invitation {
    pub id: Uuid,
    pub email: Option<String>,
    pub role: String,
    /// `pending`, `accepted`, `revoked` or `expired`.
    pub status: String,
    pub invited_by_name: String,
    pub accepted_by_name: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub expires_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    pub accepted_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub revoked_at: Option<OffsetDateTime>,
}

/// What an invitee sees before joining (no other workspace data).
#[derive(Debug, Clone, FromRow, Serialize)]
pub struct InvitationPreview {
    pub workspace_id: Uuid,
    pub workspace_name: String,
    pub role: String,
    pub invited_by_name: String,
    /// When set, only an account with this email can accept.
    pub email: Option<String>,
    pub status: String,
    #[serde(with = "time::serde::rfc3339")]
    pub expires_at: OffsetDateTime,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct BoardMember {
    pub user_id: Uuid,
    pub display_name: String,
    pub email: String,
    pub avatar: Option<String>,
    /// Board role: `admin`, `editor` or `viewer`.
    pub role: String,
    pub workspace_role: String,
}

/// New invitation data (the token itself never reaches the database).
pub struct NewInvitation<'a> {
    pub email: Option<&'a str>,
    pub role: WorkspaceRole,
    pub days: i64,
    pub token_hash: &'a [u8],
}

const STATUS: &str = "case
        when i.revoked_at is not null then 'revoked'
        when i.accepted_at is not null then 'accepted'
        when i.expires_at <= now() then 'expired'
        else 'pending' end";

fn invitation_columns() -> String {
    format!(
        "i.id, i.email::text as email, i.role, {STATUS} as status,
         inv.display_name as invited_by_name, acc.display_name as accepted_by_name,
         i.created_at, i.expires_at, i.accepted_at, i.revoked_at"
    )
}

/// Sets the invitation token context for this transaction (hex SHA-256).
async fn set_invite_context(tx: &mut Tx, token_hash: &[u8]) -> Result<(), StoreError> {
    let hex: String = token_hash.iter().map(|b| format!("{b:02x}")).collect();
    sqlx::query("select set_config('app.invite_token_hash', $1, true)")
        .bind(hex)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn set_user_context(tx: &mut Tx, user_id: Uuid) -> Result<(), StoreError> {
    sqlx::query("select set_config('app.user_id', $1, true)")
        .bind(user_id.to_string())
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Checks a pending invitation (already in invitation context) for the user with
/// `email`, returning its id, workspace and role, or the precise reason it can't
/// be used. Locks the invitation row so concurrent acceptances serialise.
async fn usable_invitation(
    tx: &mut Tx,
    token_hash: &[u8],
    email: &str,
) -> Result<(Uuid, Uuid, String), StoreError> {
    let row: Option<(Uuid, Uuid, String, Option<String>, String, bool)> = sqlx::query_as(&format!(
        "select i.id, i.workspace_id, i.role, i.email::text, {STATUS}, w.archived_at is not null
         from workspace_invitations i join workspaces w on w.id = i.workspace_id
         where i.token_hash = $1
         for update of i"
    ))
    .bind(token_hash)
    .fetch_optional(&mut **tx)
    .await?;
    let (id, workspace_id, role, invited_email, status, archived) =
        row.ok_or(StoreError::NotFound)?;
    match status.as_str() {
        "pending" => {}
        "accepted" => return Err(StoreError::Conflict("invitation_used")),
        "revoked" => return Err(StoreError::Conflict("invitation_revoked")),
        _ => return Err(StoreError::Conflict("invitation_expired")),
    }
    if archived {
        return Err(StoreError::ReadOnly);
    }
    if invited_email.is_some_and(|e| !e.eq_ignore_ascii_case(email)) {
        return Err(StoreError::Conflict("invitation_email_mismatch"));
    }
    Ok((id, workspace_id, role))
}

/// Joins the workspace of a usable invitation and marks it used. The caller has
/// set the user and invitation contexts.
pub(crate) async fn accept_in_tx(
    tx: &mut Tx,
    user_id: Uuid,
    email: &str,
    token_hash: &[u8],
) -> Result<WorkspaceSummary, StoreError> {
    let (id, workspace_id, role) = usable_invitation(tx, token_hash, email).await?;
    let already: Option<String> = sqlx::query_scalar(
        "select role from workspace_members where workspace_id = $1 and user_id = tc_current_user()",
    )
    .bind(workspace_id)
    .fetch_optional(&mut **tx)
    .await?;
    if already.is_some() {
        return Err(StoreError::Conflict("already_member"));
    }
    sqlx::query("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, $3)")
        .bind(workspace_id)
        .bind(user_id)
        .bind(&role)
        .execute(&mut **tx)
        .await
        .map_err(|e| map_constraint(e, "already_member"))?;
    let used = sqlx::query(
        "update workspace_invitations set accepted_at = now(), accepted_by = $2
         where id = $1 and accepted_at is null and revoked_at is null and expires_at > now()",
    )
    .bind(id)
    .bind(user_id)
    .execute(&mut **tx)
    .await?;
    if used.rows_affected() != 1 {
        return Err(StoreError::Conflict("invitation_used"));
    }
    Ok(sqlx::query_as::<_, WorkspaceSummary>(
        "select w.id, w.name, w.description, m.role, w.archived_at is not null as archived, w.version, w.created_at,
                w.theme, null::bigint as logo_version
         from workspaces w
         join workspace_members m on m.workspace_id = w.id and m.user_id = tc_current_user()
         where w.id = $1",
    )
    .bind(workspace_id)
    .fetch_one(&mut **tx)
    .await?)
}

/// Validates an invitation for someone registering with `email` (inside the
/// registration transaction, before the account exists).
pub(crate) async fn check_invitation_for_email(
    tx: &mut Tx,
    token_hash: &[u8],
    email: &str,
) -> Result<(), StoreError> {
    set_invite_context(tx, token_hash).await?;
    usable_invitation(tx, token_hash, email).await.map(|_| ())
}

impl Db {
    /// What the holder of an invitation token may see before joining. `None`
    /// for an unknown token.
    pub async fn invitation_preview(
        &self,
        token_hash: &[u8],
    ) -> Result<Option<InvitationPreview>, StoreError> {
        let mut tx = self.begin().await?;
        set_invite_context(&mut tx, token_hash).await?;
        let preview = sqlx::query_as::<_, InvitationPreview>(&format!(
            "select i.workspace_id, w.name as workspace_name, i.role,
                    inv.display_name as invited_by_name, i.email::text as email,
                    case when w.archived_at is not null and {STATUS} = 'pending' then 'archived'
                         else {STATUS} end as status,
                    i.expires_at
             from workspace_invitations i
             join workspaces w on w.id = i.workspace_id
             join users inv on inv.id = i.invited_by
             where i.token_hash = $1"
        ))
        .bind(token_hash)
        .fetch_optional(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(preview)
    }

    /// Accepts an invitation for a signed-in user: single use, unexpired,
    /// unrevoked, matching email (if the invitation names one).
    pub async fn accept_invitation(
        &self,
        user_id: Uuid,
        email: &str,
        token_hash: &[u8],
    ) -> Result<WorkspaceSummary, StoreError> {
        let mut tx = self.begin().await?;
        set_user_context(&mut tx, user_id).await?;
        set_invite_context(&mut tx, token_hash).await?;
        let ws = accept_in_tx(&mut tx, user_id, email, token_hash).await?;
        tx.commit().await?;
        Ok(ws)
    }
}

impl WorkspaceTx {
    // ---------------------------------------------------------------- members

    pub async fn members(&mut self) -> Result<Vec<Member>, StoreError> {
        Ok(sqlx::query_as::<_, Member>(
            "select m.user_id, u.display_name, u.email::text as email, u.avatar, m.role, m.joined_at
             from workspace_members m join users u on u.id = m.user_id
             where m.workspace_id = $1
             order by case m.role when 'owner' then 0 when 'admin' then 1 when 'member' then 2 else 3 end,
                      lower(u.display_name), m.user_id",
        )
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// A member's workspace role (`NotFound` for non-members).
    pub async fn member_role(&mut self, user_id: Uuid) -> Result<WorkspaceRole, StoreError> {
        let role: Option<String> = sqlx::query_scalar(
            "select role from workspace_members where workspace_id = $1 and user_id = $2",
        )
        .bind(self.workspace_id)
        .bind(user_id)
        .fetch_optional(&mut *self.tx)
        .await?;
        role.as_deref()
            .and_then(WorkspaceRole::parse)
            .ok_or(StoreError::NotFound)
    }

    async fn owner_count(&mut self) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar(
            "select count(*) from workspace_members where workspace_id = $1 and role = 'owner'",
        )
        .bind(self.workspace_id)
        .fetch_one(&mut *self.tx)
        .await?)
    }

    /// Changes a member's role (never to owner: see [`WorkspaceTx::transfer_ownership`]).
    /// Demoting the last owner is refused with `last_owner`.
    pub async fn set_member_role(
        &mut self,
        user_id: Uuid,
        role: WorkspaceRole,
    ) -> Result<Member, StoreError> {
        self.require_writable()?;
        if role == WorkspaceRole::Owner {
            return Err(StoreError::Forbidden);
        }
        let current = self.member_role(user_id).await?;
        if current == WorkspaceRole::Owner && self.owner_count().await? <= 1 {
            return Err(StoreError::Conflict("last_owner"));
        }
        let manages_all =
            |r: WorkspaceRole| matches!(r, WorkspaceRole::Owner | WorkspaceRole::Admin);
        if manages_all(current) && !manages_all(role) {
            // Losing owner/admin rights hides the private boards they are not a
            // member of: unassign them there first.
            self.release_assignments(user_id, None).await?;
        }
        let updated = sqlx::query(
            "update workspace_members set role = $3 where workspace_id = $1 and user_id = $2",
        )
        .bind(self.workspace_id)
        .bind(user_id)
        .bind(role.as_str())
        .execute(&mut *self.tx)
        .await?;
        if updated.rows_affected() == 0 {
            return Err(StoreError::NotFound);
        }
        if user_id == self.user_id {
            self.role = role;
        }
        self.member(user_id).await
    }

    async fn member(&mut self, user_id: Uuid) -> Result<Member, StoreError> {
        sqlx::query_as::<_, Member>(
            "select m.user_id, u.display_name, u.email::text as email, u.avatar, m.role, m.joined_at
             from workspace_members m join users u on u.id = m.user_id
             where m.workspace_id = $1 and m.user_id = $2",
        )
        .bind(self.workspace_id)
        .bind(user_id)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// Removes a member (or the caller, leaving). Their board memberships go with
    /// them. The last owner can't leave or be removed (`last_owner`).
    pub async fn remove_member(&mut self, user_id: Uuid) -> Result<(), StoreError> {
        self.require_writable()?;
        let current = self.member_role(user_id).await?;
        if current == WorkspaceRole::Owner && self.owner_count().await? <= 1 {
            return Err(StoreError::Conflict("last_owner"));
        }
        let deleted =
            sqlx::query("delete from workspace_members where workspace_id = $1 and user_id = $2")
                .bind(self.workspace_id)
                .bind(user_id)
                .execute(&mut *self.tx)
                .await?;
        if deleted.rows_affected() == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    /// Makes `to` the owner and the caller (an owner) an admin. The new owner is
    /// promoted first, so the workspace is never without an owner.
    pub async fn transfer_ownership(&mut self, to: Uuid) -> Result<(), StoreError> {
        self.require_writable()?;
        if to == self.user_id {
            return Err(StoreError::Invalid("cannot_transfer_to_self"));
        }
        self.member_role(to).await?;
        let promoted = sqlx::query(
            "update workspace_members set role = 'owner' where workspace_id = $1 and user_id = $2",
        )
        .bind(self.workspace_id)
        .bind(to)
        .execute(&mut *self.tx)
        .await?;
        if promoted.rows_affected() == 0 {
            return Err(StoreError::NotFound);
        }
        let demoted = sqlx::query(
            "update workspace_members set role = 'admin' where workspace_id = $1 and user_id = $2",
        )
        .bind(self.workspace_id)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await?;
        if demoted.rows_affected() == 0 {
            return Err(StoreError::Forbidden);
        }
        self.role = WorkspaceRole::Admin;
        Ok(())
    }

    // ------------------------------------------------------------ invitations

    /// Invitations of this workspace: every pending one plus those that ended in
    /// the last 30 days (newest first, at most 100).
    pub async fn invitations(&mut self) -> Result<Vec<Invitation>, StoreError> {
        Ok(sqlx::query_as::<_, Invitation>(&format!(
            "select {} from workspace_invitations i
             join users inv on inv.id = i.invited_by
             left join users acc on acc.id = i.accepted_by
             where i.workspace_id = $1
               and ({STATUS} = 'pending' or i.created_at > now() - interval '30 days')
             order by i.created_at desc
             limit 100",
            invitation_columns()
        ))
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    async fn invitation(&mut self, id: Uuid) -> Result<Invitation, StoreError> {
        sqlx::query_as::<_, Invitation>(&format!(
            "select {} from workspace_invitations i
             join users inv on inv.id = i.invited_by
             left join users acc on acc.id = i.accepted_by
             where i.id = $1 and i.workspace_id = $2",
            invitation_columns()
        ))
        .bind(id)
        .bind(self.workspace_id)
        .fetch_optional(&mut *self.tx)
        .await?
        .ok_or(StoreError::NotFound)
    }

    pub async fn create_invitation(
        &mut self,
        new: NewInvitation<'_>,
    ) -> Result<Invitation, StoreError> {
        self.require_writable()?;
        if new.role == WorkspaceRole::Owner {
            return Err(StoreError::Forbidden);
        }
        if let Some(email) = new.email {
            let member: Option<Uuid> = sqlx::query_scalar(
                "select m.user_id from workspace_members m join users u on u.id = m.user_id
                 where m.workspace_id = $1 and u.email = $2",
            )
            .bind(self.workspace_id)
            .bind(email)
            .fetch_optional(&mut *self.tx)
            .await?;
            if member.is_some() {
                return Err(StoreError::Conflict("already_member"));
            }
        }
        let id = Uuid::now_v7();
        sqlx::query(
            "insert into workspace_invitations (id, workspace_id, email, role, token_hash, invited_by, expires_at)
             values ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7))",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(new.email)
        .bind(new.role.as_str())
        .bind(new.token_hash)
        .bind(self.user_id)
        .bind(new.days as i32)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| map_constraint(e, "token_conflict"))?;
        self.invitation(id).await
    }

    pub async fn revoke_invitation(&mut self, id: Uuid) -> Result<Invitation, StoreError> {
        self.require_writable()?;
        let updated = sqlx::query(
            "update workspace_invitations set revoked_at = now(), revoked_by = $3
             where id = $1 and workspace_id = $2 and accepted_at is null and revoked_at is null",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await?;
        let invitation = self.invitation(id).await?;
        if updated.rows_affected() == 0 {
            return Err(StoreError::Conflict("invitation_not_pending"));
        }
        Ok(invitation)
    }

    // ------------------------------------------------------- board membership

    pub async fn board_members(&mut self, board_id: Uuid) -> Result<Vec<BoardMember>, StoreError> {
        self.board(board_id).await?;
        Ok(sqlx::query_as::<_, BoardMember>(
            "select bm.user_id, u.display_name, u.email::text as email, u.avatar, bm.role, m.role as workspace_role
             from board_members bm
             join workspace_members m on m.workspace_id = bm.workspace_id and m.user_id = bm.user_id
             join users u on u.id = bm.user_id
             where bm.board_id = $1 and bm.workspace_id = $2
             order by case bm.role when 'admin' then 0 when 'editor' then 1 else 2 end,
                      lower(u.display_name), bm.user_id",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// Adds a workspace member to a board or changes their board role.
    pub async fn set_board_member(
        &mut self,
        board_id: Uuid,
        user_id: Uuid,
        role: &str,
    ) -> Result<(), StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        self.member_role(user_id).await?;
        sqlx::query(
            "insert into board_members (board_id, workspace_id, user_id, role, added_by)
             values ($1, $2, $3, $4, $5)
             on conflict (board_id, user_id) do update set role = excluded.role",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .bind(user_id)
        .bind(role)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await
        .map_err(|e| map_constraint(e, "already_member"))?;
        Ok(())
    }

    pub async fn remove_board_member(
        &mut self,
        board_id: Uuid,
        user_id: Uuid,
    ) -> Result<(), StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        // Unassign first, while the person (possibly the caller, leaving with
        // read-only rights) can still see the board's cards.
        self.release_assignments(user_id, Some(board_id)).await?;
        let deleted = sqlx::query(
            "delete from board_members where board_id = $1 and workspace_id = $2 and user_id = $3",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .bind(user_id)
        .execute(&mut *self.tx)
        .await?;
        if deleted.rows_affected() == 0 {
            return Err(StoreError::NotFound);
        }
        // Someone who can no longer see a private board is unassigned from its cards.
        self.prune_assignees(board_id).await?;
        Ok(())
    }
}
