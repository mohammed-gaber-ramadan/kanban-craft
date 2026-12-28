//! Users, sessions and the instance registration policy (not tenant-scoped).

use crate::error::map_constraint;
use crate::members::{accept_in_tx, check_invitation_for_email};
use crate::workspaces::WorkspaceSummary;
use crate::{Db, StoreError};
use serde::Serialize;
use sqlx::FromRow;
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct User {
    pub id: Uuid,
    pub email: String,
    pub display_name: String,
    pub is_instance_admin: bool,
    pub locale: String,
    // Chosen by the person; `None` is how it always looked.
    pub avatar_color: Option<String>,
    pub avatar_initials: Option<String>,
    pub format_locale: Option<String>,
    pub time_zone: Option<String>,
}

#[derive(Debug, Clone, FromRow)]
pub struct Credentials {
    pub id: Uuid,
    pub password_hash: String,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct InstanceState {
    pub initialized: bool,
    pub open_registration: bool,
}

pub struct NewUser<'a> {
    pub email: &'a str,
    pub display_name: &'a str,
    pub password_hash: &'a str,
}

pub struct NewSession<'a> {
    pub user_id: Uuid,
    pub token_hash: &'a [u8],
    pub idle: time::Duration,
    pub absolute: time::Duration,
    pub user_agent: Option<&'a str>,
    pub ip: Option<&'a str>,
}

pub(crate) const USER_COLUMNS: &str =
    "id, email::text as email, display_name, is_instance_admin, locale,
    avatar_color, avatar_initials, format_locale, time_zone";

impl Db {
    pub async fn instance_state(&self) -> Result<InstanceState, StoreError> {
        Ok(sqlx::query_as::<_, InstanceState>(
            "select initialized_at is not null as initialized, open_registration from instance_state where id",
        )
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn set_open_registration(&self, open: bool) -> Result<(), StoreError> {
        sqlx::query("update instance_state set open_registration = $1 where id")
            .bind(open)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Registers a user. The single `instance_state` row is locked `FOR UPDATE`, so
    /// concurrent first registrations are serialised: exactly one becomes the
    /// instance administrator; afterwards the registration policy applies (D1).
    pub async fn register_user(&self, new: NewUser<'_>) -> Result<User, StoreError> {
        self.register(new, None).await.map(|(user, _)| user)
    }

    /// Registers a user through a workspace invitation and joins its workspace in
    /// the same transaction. A valid invitation is accepted even when open
    /// registration is off (invite-only installations, decision D1); an unusable
    /// one fails the whole registration, so no account is left behind.
    pub async fn register_invited_user(
        &self,
        new: NewUser<'_>,
        token_hash: &[u8],
    ) -> Result<(User, WorkspaceSummary), StoreError> {
        let (user, ws) = self.register(new, Some(token_hash)).await?;
        Ok((user, ws.ok_or(StoreError::NotFound)?))
    }

    async fn register(
        &self,
        new: NewUser<'_>,
        invitation: Option<&[u8]>,
    ) -> Result<(User, Option<WorkspaceSummary>), StoreError> {
        let mut tx = self.pool.begin().await?;
        let (initialized, open): (bool, bool) = sqlx::query_as(
            "select initialized_at is not null, open_registration from instance_state where id for update",
        )
        .fetch_one(&mut *tx)
        .await?;
        if let Some(token_hash) = invitation {
            if !initialized {
                return Err(StoreError::NotFound);
            }
            check_invitation_for_email(&mut tx, token_hash, new.email).await?;
        } else if initialized && !open {
            return Err(StoreError::RegistrationClosed);
        }
        let is_admin = !initialized;
        let user = sqlx::query_as::<_, User>(&format!(
            "insert into users (id, email, display_name, password_hash, is_instance_admin)
             values ($1, $2, $3, $4, $5) returning {USER_COLUMNS}"
        ))
        .bind(Uuid::now_v7())
        .bind(new.email)
        .bind(new.display_name)
        .bind(new.password_hash)
        .bind(is_admin)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| map_constraint(e, "email_taken"))?;
        if is_admin {
            sqlx::query(
                "update instance_state set initialized_at = now(), admin_user_id = $1, open_registration = false where id",
            )
            .bind(user.id)
            .execute(&mut *tx)
            .await?;
        }
        let workspace = match invitation {
            Some(token_hash) => {
                sqlx::query("select set_config('app.user_id', $1, true)")
                    .bind(user.id.to_string())
                    .execute(&mut *tx)
                    .await?;
                Some(accept_in_tx(&mut tx, user.id, new.email, token_hash).await?)
            }
            None => None,
        };
        tx.commit().await?;
        Ok((user, workspace))
    }

    pub async fn credentials_by_email(
        &self,
        email: &str,
    ) -> Result<Option<Credentials>, StoreError> {
        Ok(sqlx::query_as::<_, Credentials>(
            "select id, password_hash from users where email = $1 and deleted_at is null",
        )
        .bind(email)
        .fetch_optional(&self.pool)
        .await?)
    }

    pub async fn user_by_id(&self, id: Uuid) -> Result<Option<User>, StoreError> {
        Ok(sqlx::query_as::<_, User>(&format!(
            "select {USER_COLUMNS} from users where id = $1 and deleted_at is null"
        ))
        .bind(id)
        .fetch_optional(&self.pool)
        .await?)
    }

    pub async fn create_session(&self, s: NewSession<'_>) -> Result<(), StoreError> {
        Self::insert_session(&self.pool, s).await
    }

    pub(crate) async fn insert_session(
        executor: impl sqlx::PgExecutor<'_>,
        s: NewSession<'_>,
    ) -> Result<(), StoreError> {
        let now = OffsetDateTime::now_utc();
        sqlx::query(
            "insert into sessions (id, user_id, token_hash, idle_expires_at, absolute_expires_at, user_agent, ip)
             values ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(Uuid::now_v7())
        .bind(s.user_id)
        .bind(s.token_hash)
        .bind(now + s.idle.min(s.absolute))
        .bind(now + s.absolute)
        .bind(s.user_agent.map(|u| truncate(u, 512)))
        .bind(s.ip.map(|i| truncate(i, 64)))
        .execute(executor)
        .await?;
        Ok(())
    }

    /// Resolves a session token hash to its user and session id, sliding the idle expiry at most
    /// once a minute. Expired sessions resolve to `None`.
    pub async fn user_for_session(
        &self,
        token_hash: &[u8],
        idle: time::Duration,
    ) -> Result<Option<(User, Uuid)>, StoreError> {
        let row: Option<(Uuid, Uuid, bool)> = sqlx::query_as(
            "select s.id, s.user_id, s.last_seen_at < now() - interval '60 seconds'
             from sessions s
             where s.token_hash = $1 and s.idle_expires_at > now() and s.absolute_expires_at > now()",
        )
        .bind(token_hash)
        .fetch_optional(&self.pool)
        .await?;
        let Some((session_id, user_id, stale)) = row else {
            return Ok(None);
        };
        if stale {
            sqlx::query(
                "update sessions set last_seen_at = now(),
                        idle_expires_at = least(now() + $2, absolute_expires_at)
                 where id = $1",
            )
            .bind(session_id)
            .bind(idle)
            .execute(&self.pool)
            .await?;
        }
        Ok(self.user_by_id(user_id).await?.map(|u| (u, session_id)))
    }

    /// Ends a session; returns whose it was.
    pub async fn delete_session(&self, token_hash: &[u8]) -> Result<Option<Uuid>, StoreError> {
        Ok(
            sqlx::query_scalar("delete from sessions where token_hash = $1 returning user_id")
                .bind(token_hash)
                .fetch_optional(&self.pool)
                .await?,
        )
    }

    pub async fn delete_expired_sessions(&self) -> Result<u64, StoreError> {
        let r = sqlx::query(
            "delete from sessions where idle_expires_at <= now() or absolute_expires_at <= now()",
        )
        .execute(&self.pool)
        .await?;
        Ok(r.rows_affected())
    }
}

fn truncate(s: &str, max: usize) -> &str {
    match s.char_indices().nth(max) {
        Some((idx, _)) => &s[..idx],
        None => s,
    }
}
