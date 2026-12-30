//! The security log (FR-PRV-04, ADR-0034): what happened to accounts.
//!
//! Entries are only ever added; the database refuses changes, and removes them
//! by age. They hold names of things and roles, never a password, a token, a
//! link or an address somebody typed.

use crate::{Db, StoreError};
use serde::Serialize;
use serde_json::Value;
use sqlx::{FromRow, PgExecutor};
use time::OffsetDateTime;
use uuid::Uuid;

/// Groups people can filter by, with the kinds in each.
pub const GROUPS: &[(&str, &[&str])] = &[
    ("sign_in", &["sign_in"]),
    (
        "password",
        &[
            "password_changed",
            "password_reset_requested",
            "password_reset_link",
            "password_reset_completed",
        ],
    ),
    (
        "sessions",
        &["session_ended", "sessions_ended", "signed_out_everywhere"],
    ),
    (
        "account",
        &[
            "account_created",
            "account_deleted",
            "admin_granted",
            "registration_changed",
        ],
    ),
    (
        "workspaces",
        &[
            "role_changed",
            "member_removed",
            "ownership_transferred",
            "retention_changed",
        ],
    ),
    (
        "integrations",
        &[
            "token_created",
            "token_revoked",
            "app_connected",
            "app_disconnected",
            "integrations_revoked",
        ],
    ),
    (
        "installation",
        &[
            "security_log_changed",
            "backup_made",
            "backup_downloaded",
            "backup_deleted",
            "backup_schedule_changed",
            "backup_restored",
            "ai_key_set",
            "ai_key_removed",
            "ai_provider_changed",
            "ai_provider_tested",
        ],
    ),
];

pub fn group(kind: &str) -> &'static str {
    GROUPS
        .iter()
        .find(|(_, kinds)| kinds.contains(&kind))
        .map_or("account", |(g, _)| g)
}

pub struct NewEvent<'a> {
    pub kind: &'a str,
    pub ok: bool,
    /// The account it is about.
    pub user: Option<Uuid>,
    /// Who did it; `None` for the server itself.
    pub actor: Option<Uuid>,
    pub workspace: Option<Uuid>,
    pub device: Option<String>,
    pub data: Value,
}

impl<'a> NewEvent<'a> {
    /// Something a person did to their own account.
    pub fn own(kind: &'a str, user: Uuid) -> Self {
        Self {
            kind,
            ok: true,
            user: Some(user),
            actor: Some(user),
            workspace: None,
            device: None,
            data: Value::Object(Default::default()),
        }
    }
    pub fn failed(mut self) -> Self {
        self.ok = false;
        self
    }
    pub fn about(mut self, user: Uuid) -> Self {
        self.user = Some(user);
        self
    }
    pub fn within(mut self, workspace: Uuid) -> Self {
        self.workspace = Some(workspace);
        self
    }
    pub fn from_device(mut self, device: Option<String>) -> Self {
        self.device = device;
        self
    }
    pub fn with(mut self, data: Value) -> Self {
        self.data = data;
        self
    }
}

#[derive(Debug, FromRow, Serialize)]
pub struct SecurityEvent {
    pub id: Uuid,
    #[serde(with = "time::serde::rfc3339")]
    pub at: OffsetDateTime,
    pub kind: String,
    pub outcome: String,
    pub user_id: Option<Uuid>,
    /// `None` for an unknown address, or an account from before a restore.
    pub user_name: Option<String>,
    pub actor_id: Option<Uuid>,
    pub actor_name: Option<String>,
    /// Only for administrators' view, to tell people with the same name apart.
    pub user_email: Option<String>,
    pub workspace_id: Option<Uuid>,
    /// `None` unless the reader is a member of the workspace.
    pub workspace_name: Option<String>,
    pub device: Option<String>,
    pub data: Value,
}

#[derive(Default)]
pub struct EventFilter {
    pub group: Option<String>,
    pub from: Option<OffsetDateTime>,
    pub to: Option<OffsetDateTime>,
    /// Entries older than this one.
    pub before: Option<Uuid>,
    pub limit: i64,
}

/// Adds an entry, on its own or as part of a transaction.
pub async fn record(executor: impl PgExecutor<'_>, event: &NewEvent<'_>) -> Result<(), StoreError> {
    sqlx::query(
        "insert into security_events (id, kind, outcome, user_id, actor_id, workspace_id, device, data)
         values ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(Uuid::now_v7())
    .bind(event.kind)
    .bind(if event.ok { "success" } else { "failure" })
    .bind(event.user)
    .bind(event.actor)
    .bind(event.workspace)
    .bind(event.device.as_deref())
    .bind(&event.data)
    .execute(executor)
    .await?;
    Ok(())
}

impl Db {
    pub async fn record_event(&self, event: &NewEvent<'_>) -> Result<(), StoreError> {
        record(&self.pool, event).await
    }

    /// Entries a person may see, newest first. `everyone` asks for the whole
    /// installation; the database only grants that to its administrators.
    pub async fn security_events(
        &self,
        reader: Uuid,
        everyone: bool,
        filter: &EventFilter,
    ) -> Result<Vec<SecurityEvent>, StoreError> {
        let kinds: Option<Vec<&str>> = match filter.group.as_deref() {
            None => None,
            Some(g) => Some(
                GROUPS
                    .iter()
                    .find(|(name, _)| *name == g)
                    .ok_or(StoreError::Invalid("invalid_filter"))?
                    .1
                    .to_vec(),
            ),
        };
        let mut tx = self.begin_user(reader).await?;
        let rows = sqlx::query_as::<_, SecurityEvent>(
            "select e.id, e.at, e.kind, e.outcome, e.user_id, u.display_name as user_name,
                    e.actor_id, a.display_name as actor_name,
                    case when $2 and u.deleted_at is null then u.email::text end as user_email,
                    e.workspace_id, w.name as workspace_name, e.device, e.data
             from security_events e
             left join users u on u.id = e.user_id
             left join users a on a.id = e.actor_id
             left join workspaces w on w.id = e.workspace_id
             where ($2 or e.user_id = $1 or e.actor_id = $1)
               and ($3::text[] is null or e.kind = any($3))
               and ($4::timestamptz is null or e.at >= $4)
               and ($5::timestamptz is null or e.at < $5)
               and ($6::uuid is null or (e.at, e.id) < (select b.at, b.id from security_events b where b.id = $6))
             order by e.at desc, e.id desc
             limit $7",
        )
        .bind(reader)
        .bind(everyone)
        .bind(kinds)
        .bind(filter.from)
        .bind(filter.to)
        .bind(filter.before)
        .bind(filter.limit)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(rows)
    }

    /// How many days the log is kept.
    pub async fn security_log_days(&self) -> Result<i32, StoreError> {
        Ok(
            sqlx::query_scalar("select security_log_days from instance_state where id")
                .fetch_one(&self.pool)
                .await?,
        )
    }

    pub async fn set_security_log_days(&self, days: i32) -> Result<(), StoreError> {
        sqlx::query("update instance_state set security_log_days = $1 where id")
            .bind(days)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn prune_security_events(&self) -> Result<i64, StoreError> {
        Ok(sqlx::query_scalar("select tc_prune_security_events()")
            .fetch_one(&self.pool)
            .await?)
    }
}
