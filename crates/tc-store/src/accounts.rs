//! Looking after one's own account (I9, ADR-0034): password, recovery links,
//! profile, signed-in browsers and leaving for good.

use crate::identity::{NewSession, User, USER_COLUMNS};
use crate::security::{record, NewEvent};
use crate::{Db, StoreError, Tx};
use serde::Serialize;
use serde_json::json;
use sqlx::FromRow;
use time::OffsetDateTime;
use uuid::Uuid;

/// How long a recovery link works.
pub const RESET_LIFETIME: time::Duration = time::Duration::minutes(30);

/// A browser somebody is signed in with. Never holds the token or its hash.
#[derive(Debug, FromRow)]
pub struct SessionRow {
    pub id: Uuid,
    pub user_agent: Option<String>,
    pub created_at: OffsetDateTime,
    pub last_seen_at: OffsetDateTime,
    pub expires_at: OffsetDateTime,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ResetState {
    Valid,
    Expired,
    Used,
    Superseded,
    Unknown,
}

/// Which links to make useless when a password changes.
pub enum PasswordProof<'a> {
    /// The person knows the current one: the hash it was checked against.
    CurrentHash(&'a str),
    /// The person holds a recovery link: the hash of its token.
    ResetToken(&'a [u8]),
}

pub struct Profile<'a> {
    pub display_name: &'a str,
    pub avatar_color: Option<&'a str>,
    pub avatar_initials: Option<&'a str>,
    pub format_locale: Option<&'a str>,
    pub time_zone: Option<&'a str>,
}

/// What stands around an account, shown before deleting it.
#[derive(Debug, Serialize)]
pub struct Assessment {
    pub workspaces: Vec<AssessedWorkspace>,
    /// The only administrator of the installation.
    pub last_admin: bool,
    pub sessions: i64,
    pub tokens: i64,
    pub connections: i64,
    pub automations: i64,
    pub personal_templates: i64,
    pub cards_created: i64,
    pub comments: i64,
    pub files: i64,
    pub assignments: i64,
}

#[derive(Debug, FromRow, Serialize)]
pub struct AssessedWorkspace {
    pub id: Uuid,
    pub name: String,
    pub role: String,
    pub archived: bool,
    pub members: i64,
    /// No other owner. With other members it blocks; without any, it can go
    /// together with the account.
    pub sole_owner: bool,
    pub boards: i64,
}

/// Ends every session of a person but `keep`; counts the ones still in use.
async fn end_all(tx: &mut Tx, user: Uuid, keep: Option<Uuid>) -> Result<i64, StoreError> {
    Ok(sqlx::query_scalar(
        "with d as (
                 delete from sessions where user_id = $1 and id is distinct from $2
                 returning idle_expires_at > now() and absolute_expires_at > now() as alive)
             select count(*) filter (where alive) from d",
    )
    .bind(user)
    .bind(keep)
    .fetch_one(&mut **tx)
    .await?)
}

async fn revoke_all_integrations(tx: &mut Tx, user: Uuid) -> Result<i64, StoreError> {
    sqlx::query("delete from oauth_codes where user_id = $1 and token_id is null")
        .bind(user)
        .execute(&mut **tx)
        .await?;
    let n = sqlx::query(
        "update access_tokens set revoked_at = now() where user_id = $1 and revoked_at is null",
    )
    .bind(user)
    .execute(&mut **tx)
    .await?;
    Ok(n.rows_affected() as i64)
}

impl Db {
    // ----------------------------------------------------------- password

    /// The stored hash, to check the current password against.
    pub async fn password_hash(&self, user: Uuid) -> Result<String, StoreError> {
        sqlx::query_scalar("select password_hash from users where id = $1 and deleted_at is null")
            .bind(user)
            .fetch_optional(&self.pool)
            .await?
            .ok_or(StoreError::NotFound)
    }

    /// Gives an account a new password. Everything that goes with it happens
    /// together or not at all: every browser is signed out, open recovery links
    /// stop working, integrations end if asked, and it is written down.
    ///
    /// With the current password the person stays signed in, in `session`; with a
    /// recovery link they sign in afresh. Returns whose password it was, or
    /// `None` when the link doesn't work (any more) or the password was changed
    /// in the meantime.
    pub async fn set_password(
        &self,
        proof: PasswordProof<'_>,
        user: Option<Uuid>,
        new_hash: &str,
        revoke_integrations: bool,
        session: Option<NewSession<'_>>,
        device: Option<String>,
    ) -> Result<Option<Uuid>, StoreError> {
        let mut tx = self.pool.begin().await?;
        let (user, kind) = match proof {
            PasswordProof::CurrentHash(hash) => {
                let user = user.ok_or(StoreError::NotFound)?;
                let same: Option<bool> = sqlx::query_scalar(
                    "select password_hash = $2 from users where id = $1 and deleted_at is null for update",
                )
                .bind(user)
                .bind(hash)
                .fetch_optional(&mut *tx)
                .await?;
                if same != Some(true) {
                    return Ok(None);
                }
                (user, "password_changed")
            }
            PasswordProof::ResetToken(token) => {
                // One statement decides: of two attempts at once, only one finds
                // the link unused.
                let user: Option<Uuid> = sqlx::query_scalar(
                    "update password_resets set used_at = now()
                     where token_hash = $1 and used_at is null and superseded_at is null and expires_at > now()
                     returning user_id",
                )
                .bind(token)
                .fetch_optional(&mut *tx)
                .await?;
                let Some(user) = user else { return Ok(None) };
                (user, "password_reset_completed")
            }
        };
        let updated = sqlx::query(
            "update users set password_hash = $2, password_changed_at = now(), updated_at = now()
             where id = $1 and deleted_at is null",
        )
        .bind(user)
        .bind(new_hash)
        .execute(&mut *tx)
        .await?;
        if updated.rows_affected() == 0 {
            return Ok(None);
        }
        sqlx::query(
            "update password_resets set superseded_at = now()
             where user_id = $1 and used_at is null and superseded_at is null",
        )
        .bind(user)
        .execute(&mut *tx)
        .await?;
        let ended = end_all(&mut tx, user, None).await?;
        let revoked = if revoke_integrations {
            revoke_all_integrations(&mut tx, user).await?
        } else {
            0
        };
        // The browser that did it is signed in again, so it isn't an "other" one.
        let others = (ended - i64::from(session.is_some())).max(0);
        if let Some(s) = session {
            Self::insert_session(&mut *tx, s).await?;
        }
        record(
            &mut *tx,
            &NewEvent::own(kind, user)
                .from_device(device.clone())
                .with(json!({ "sessions": others, "integrations": revoked })),
        )
        .await?;
        if revoked > 0 {
            record(
                &mut *tx,
                &NewEvent::own("integrations_revoked", user)
                    .from_device(device)
                    .with(json!({ "count": revoked })),
            )
            .await?;
        }
        tx.commit().await?;
        Ok(Some(user))
    }

    // ----------------------------------------------------------- recovery

    /// Makes a recovery link for an account. Any earlier link stops working:
    /// only the newest one counts. `None` when there is no such account.
    pub async fn create_reset(
        &self,
        email: &str,
        token_hash: &[u8],
        administrator: bool,
    ) -> Result<Option<(User, OffsetDateTime)>, StoreError> {
        let mut tx = self.pool.begin().await?;
        // The account's row first: two requests at once take turns.
        let user = sqlx::query_as::<_, User>(&format!(
            "select {USER_COLUMNS} from users where email = $1 and deleted_at is null for update"
        ))
        .bind(email)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(user) = user else { return Ok(None) };
        sqlx::query(
            "update password_resets set superseded_at = now()
             where user_id = $1 and used_at is null and superseded_at is null",
        )
        .bind(user.id)
        .execute(&mut *tx)
        .await?;
        let expires_at: OffsetDateTime = sqlx::query_scalar(
            "insert into password_resets (id, user_id, token_hash, via, expires_at)
             values ($1, $2, $3, $4, now() + $5) returning expires_at",
        )
        .bind(Uuid::now_v7())
        .bind(user.id)
        .bind(token_hash)
        .bind(if administrator {
            "administrator"
        } else {
            "email"
        })
        .bind(RESET_LIFETIME)
        .fetch_one(&mut *tx)
        .await?;
        if administrator {
            let mut event = NewEvent::own("password_reset_link", user.id);
            event.actor = None;
            record(&mut *tx, &event).await?;
        }
        tx.commit().await?;
        Ok(Some((user, expires_at)))
    }

    /// Whether a link still works, without using it.
    pub async fn reset_state(&self, token_hash: &[u8]) -> Result<ResetState, StoreError> {
        let row: Option<(bool, bool, bool)> = sqlx::query_as(
            "select used_at is not null, superseded_at is not null, expires_at <= now()
             from password_resets where token_hash = $1",
        )
        .bind(token_hash)
        .fetch_optional(&self.pool)
        .await?;
        Ok(match row {
            None => ResetState::Unknown,
            Some((true, _, _)) => ResetState::Used,
            Some((_, true, _)) => ResetState::Superseded,
            Some((_, _, true)) => ResetState::Expired,
            Some(_) => ResetState::Valid,
        })
    }

    /// Links are kept a month, so an old one can still say why it doesn't work.
    pub async fn prune_resets(&self) -> Result<u64, StoreError> {
        Ok(
            sqlx::query(
                "delete from password_resets where created_at < now() - interval '30 days'",
            )
            .execute(&self.pool)
            .await?
            .rows_affected(),
        )
    }

    // ------------------------------------------------------------ profile

    pub async fn update_profile(
        &self,
        user: Uuid,
        profile: Profile<'_>,
    ) -> Result<User, StoreError> {
        if let Some(zone) = profile.time_zone {
            let known: bool = sqlx::query_scalar(
                "select exists (select 1 from pg_timezone_names where name = $1)",
            )
            .bind(zone)
            .fetch_one(&self.pool)
            .await?;
            if !known {
                return Err(StoreError::Invalid("invalid_time_zone"));
            }
        }
        sqlx::query_as::<_, User>(&format!(
            "update users set display_name = $2, avatar_color = $3, avatar_initials = $4,
                    format_locale = $5, time_zone = $6, updated_at = now()
             where id = $1 and deleted_at is null returning {USER_COLUMNS}"
        ))
        .bind(user)
        .bind(profile.display_name)
        .bind(profile.avatar_color)
        .bind(profile.avatar_initials)
        .bind(profile.format_locale)
        .bind(profile.time_zone)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(StoreError::NotFound)
    }

    /// When the account was made and its password last changed.
    pub async fn account_dates(
        &self,
        user: Uuid,
    ) -> Result<(OffsetDateTime, Option<OffsetDateTime>), StoreError> {
        Ok(
            sqlx::query_as("select created_at, password_changed_at from users where id = $1")
                .bind(user)
                .fetch_one(&self.pool)
                .await?,
        )
    }

    // ----------------------------------------------------------- sessions

    /// The browsers a person is signed in with now, last used first.
    pub async fn sessions(&self, user: Uuid) -> Result<Vec<SessionRow>, StoreError> {
        Ok(sqlx::query_as::<_, SessionRow>(
            "select id, user_agent, created_at, last_seen_at,
                    least(idle_expires_at, absolute_expires_at) as expires_at
             from sessions
             where user_id = $1 and idle_expires_at > now() and absolute_expires_at > now()
             order by last_seen_at desc, id",
        )
        .bind(user)
        .fetch_all(&self.pool)
        .await?)
    }

    /// Whether a browser is still signed in (for connections that stay open).
    pub async fn session_alive(&self, id: Uuid) -> Result<bool, StoreError> {
        Ok(sqlx::query_scalar(
            "select exists (select 1 from sessions where id = $1
                and idle_expires_at > now() and absolute_expires_at > now())",
        )
        .bind(id)
        .fetch_one(&self.pool)
        .await?)
    }

    /// Signs out one of the person's own browsers.
    pub async fn end_session(
        &self,
        user: Uuid,
        id: Uuid,
        device: Option<String>,
    ) -> Result<(), StoreError> {
        let mut tx = self.pool.begin().await?;
        let agent: Option<Option<String>> = sqlx::query_scalar(
            "delete from sessions where id = $1 and user_id = $2 returning user_agent",
        )
        .bind(id)
        .bind(user)
        .fetch_optional(&mut *tx)
        .await?;
        let agent = agent.ok_or(StoreError::NotFound)?;
        record(
            &mut *tx,
            &NewEvent::own("session_ended", user)
                .from_device(device)
                .with(json!({ "ended": tc_core::device::phrase(agent.as_deref()) })),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Signs out every browser of a person, or every one but `keep`.
    pub async fn end_sessions(
        &self,
        user: Uuid,
        keep: Option<Uuid>,
        device: Option<String>,
    ) -> Result<i64, StoreError> {
        let mut tx = self.pool.begin().await?;
        let n = end_all(&mut tx, user, keep).await?;
        let kind = if keep.is_some() {
            "sessions_ended"
        } else {
            "signed_out_everywhere"
        };
        record(
            &mut *tx,
            &NewEvent::own(kind, user)
                .from_device(device)
                .with(json!({ "count": n })),
        )
        .await?;
        tx.commit().await?;
        Ok(n)
    }

    // ----------------------------------------------------------- deletion

    /// What deleting an account would touch. Counts what the person themselves
    /// can see, in the workspaces they are in.
    pub async fn assess_deletion(&self, user: &User) -> Result<Assessment, StoreError> {
        let mut tx = self.begin_user(user.id).await?;
        let ids: Vec<Uuid> = sqlx::query_scalar(
            "select workspace_id from workspace_members where user_id = $1 order by workspace_id",
        )
        .bind(user.id)
        .fetch_all(&mut *tx)
        .await?;
        let mut workspaces = Vec::new();
        let (mut cards, mut comments, mut files, mut assigned) = (0i64, 0i64, 0i64, 0i64);
        let (mut templates, mut automations) = (0i64, 0i64);
        for id in ids {
            sqlx::query("select set_config('app.workspace_id', $1, true)")
                .bind(id.to_string())
                .execute(&mut *tx)
                .await?;
            workspaces.push(
                sqlx::query_as::<_, AssessedWorkspace>(
                    "select w.id, w.name, m.role, w.archived_at is not null as archived,
                            (select count(*) from workspace_members x where x.workspace_id = w.id) as members,
                            m.role = 'owner' and not exists (
                                select 1 from workspace_members o
                                where o.workspace_id = w.id and o.role = 'owner' and o.user_id <> m.user_id) as sole_owner,
                            (select count(*) from boards b where b.workspace_id = w.id) as boards
                     from workspaces w join workspace_members m on m.workspace_id = w.id and m.user_id = $2
                     where w.id = $1",
                )
                .bind(id)
                .bind(user.id)
                .fetch_one(&mut *tx)
                .await?,
            );
            let row: (i64, i64, i64, i64, i64, i64) = sqlx::query_as(
                "select (select count(*) from cards where workspace_id = $1 and created_by = $2),
                        (select count(*) from comments where workspace_id = $1 and author_id = $2 and deleted_at is null),
                        (select count(*) from attachments where workspace_id = $1 and uploader_id = $2),
                        (select count(*) from card_assignees where workspace_id = $1 and user_id = $2)
                          + (select count(*) from checklist_items where workspace_id = $1 and assignee_id = $2),
                        (select count(*) from templates where workspace_id = $1 and owner_id = $2 and scope = 'personal'),
                        (select count(*) from automations where workspace_id = $1 and created_by = $2 and enabled)",
            )
            .bind(id)
            .bind(user.id)
            .fetch_one(&mut *tx)
            .await?;
            cards += row.0;
            comments += row.1;
            files += row.2;
            assigned += row.3;
            templates += row.4;
            automations += row.5;
        }
        let own: (i64, i64, i64, bool) = sqlx::query_as(
            "select (select count(*) from sessions where user_id = $1
                       and idle_expires_at > now() and absolute_expires_at > now()),
                    count(*) filter (where oauth_client_id is null),
                    count(*) filter (where oauth_client_id is not null),
                    exists (select 1 from users u where u.is_instance_admin and u.deleted_at is null and u.id <> $1)
             from access_tokens
             where user_id = $1 and revoked_at is null and (expires_at is null or expires_at > now())",
        )
        .bind(user.id)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        workspaces.sort_by_key(|w| w.name.to_lowercase());
        Ok(Assessment {
            workspaces,
            last_admin: user.is_instance_admin && !own.3,
            sessions: own.0,
            tokens: own.1,
            connections: own.2,
            automations,
            personal_templates: templates,
            cards_created: cards,
            comments,
            files,
            assignments: assigned,
        })
    }

    /// Deletes an account (`tc_delete_account`): all of it, or nothing. Returns
    /// the workspaces the person was in.
    pub async fn delete_account(
        &self,
        user: Uuid,
        checked_hash: &str,
        drop_workspaces: &[Uuid],
    ) -> Result<Vec<Uuid>, StoreError> {
        let mut tx = self.pool.begin().await?;
        let same: Option<bool> = sqlx::query_scalar(
            "select password_hash = $2 from users where id = $1 and deleted_at is null for update",
        )
        .bind(user)
        .bind(checked_hash)
        .fetch_optional(&mut *tx)
        .await?;
        if same != Some(true) {
            return Err(StoreError::Conflict("password_changed_meanwhile"));
        }
        let workspaces: Vec<Uuid> = sqlx::query_scalar("select tc_delete_account($1, $2)")
            .bind(user)
            .bind(drop_workspaces)
            .fetch_one(&mut *tx)
            .await?;
        record(&mut *tx, &NewEvent::own("account_deleted", user)).await?;
        tx.commit().await?;
        Ok(workspaces)
    }

    // ------------------------------------------------------ administrators

    /// Makes an account an administrator of the installation (command line only).
    pub async fn grant_admin(&self, email: &str) -> Result<Option<(User, bool)>, StoreError> {
        let mut tx = self.pool.begin().await?;
        let before: Option<bool> = sqlx::query_scalar(
            "select is_instance_admin from users where email = $1 and deleted_at is null for update",
        )
        .bind(email)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(before) = before else {
            return Ok(None);
        };
        let user = sqlx::query_as::<_, User>(&format!(
            "update users set is_instance_admin = true, updated_at = now() where email = $1 returning {USER_COLUMNS}"
        ))
        .bind(email)
        .fetch_one(&mut *tx)
        .await?;
        if !before {
            let mut event = NewEvent::own("admin_granted", user.id);
            event.actor = None;
            record(&mut *tx, &event).await?;
        }
        tx.commit().await?;
        Ok(Some((user, !before)))
    }

    /// After loading a backup: everybody signs in again, and links and
    /// approvals from the past open nothing. `integrations` also ends every
    /// access token and connection. Returns (sessions, tokens) ended.
    pub async fn secure_after_restore(&self, integrations: bool) -> Result<(u64, u64), StoreError> {
        let mut tx = self.pool.begin().await?;
        let sessions = sqlx::query("delete from sessions")
            .execute(&mut *tx)
            .await?
            .rows_affected();
        sqlx::query(
            "update password_resets set superseded_at = now() where used_at is null and superseded_at is null",
        )
        .execute(&mut *tx)
        .await?;
        sqlx::query("delete from oauth_codes where token_id is null")
            .execute(&mut *tx)
            .await?;
        sqlx::query("select tc_end_ai_connections()")
            .execute(&mut *tx)
            .await?;
        let tokens = if integrations {
            sqlx::query("update access_tokens set revoked_at = now() where revoked_at is null")
                .execute(&mut *tx)
                .await?
                .rows_affected()
        } else {
            0
        };
        record(
            &mut *tx,
            &NewEvent {
                kind: "backup_restored",
                ok: true,
                user: None,
                actor: None,
                workspace: None,
                device: None,
                data: json!({ "sessions": sessions, "integrations": tokens }),
            },
        )
        .await?;
        tx.commit().await?;
        Ok((sessions, tokens))
    }
}
