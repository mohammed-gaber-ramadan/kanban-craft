//! Reading a whole workspace for an export (ADR-0032).
//!
//! [`TABLES`] is the export format: which tables, which columns, in which
//! order. Every column is named, so nothing new is exported by accident; what is
//! left out on purpose is in [`LEFT_OUT_TABLES`] and [`LEFT_OUT_COLUMNS`]. A test
//! compares both with the real database, so a new table or column has to be
//! decided about.
//!
//! Everything is read as the person who exports, through row-level security, in
//! one read-only snapshot: the result is the workspace at one moment.

use crate::{Db, StoreError, WorkspaceTx};
use serde::Serialize;
use sqlx::FromRow;
use time::OffsetDateTime;
use uuid::Uuid;

pub struct Table {
    pub name: &'static str,
    /// `workspace_id` is left out everywhere: it is the same on every row.
    pub columns: &'static [&'static str],
    /// The columns that name a person.
    pub people: &'static [&'static str],
    pub order: &'static str,
}

/// In an order in which rows can be put back: what is referred to comes first.
pub const TABLES: &[Table] = &[
    Table {
        name: "workspaces",
        columns: &[
            "id",
            "name",
            "description",
            "theme",
            "created_by",
            "created_at",
            "updated_at",
            "archived_at",
            "version",
        ],
        people: &["created_by"],
        order: "id",
    },
    Table {
        name: "workspace_members",
        columns: &["user_id", "role", "joined_at"],
        people: &["user_id"],
        order: "joined_at, user_id",
    },
    Table {
        name: "workspace_extensions",
        columns: &["extension_id", "allowed", "updated_by", "updated_at"],
        people: &["updated_by"],
        order: "extension_id",
    },
    Table {
        name: "templates",
        columns: &[
            "id",
            "owner_id",
            "kind",
            "scope",
            "category",
            "name",
            "description",
            "payload",
            "created_at",
            "updated_at",
        ],
        people: &["owner_id"],
        order: "created_at, id",
    },
    Table {
        name: "boards",
        columns: &[
            "id",
            "title",
            "description",
            "background",
            "visibility",
            "created_by",
            "created_at",
            "updated_at",
            "archived_at",
            "version",
        ],
        people: &["created_by"],
        order: "created_at, id",
    },
    Table {
        name: "board_members",
        columns: &["board_id", "user_id", "role", "added_by", "added_at"],
        people: &["user_id", "added_by"],
        order: "board_id, added_at, user_id",
    },
    Table {
        name: "board_extensions",
        columns: &[
            "board_id",
            "extension_id",
            "enabled",
            "settings",
            "updated_by",
            "updated_at",
        ],
        people: &["updated_by"],
        order: "board_id, extension_id",
    },
    Table {
        name: "lists",
        columns: &[
            "id",
            "board_id",
            "title",
            "position",
            "pinned",
            "wip_limit",
            "created_by",
            "created_at",
            "updated_at",
            "archived_at",
            "version",
        ],
        people: &["created_by"],
        order: "board_id, position collate \"C\", id",
    },
    Table {
        name: "labels",
        columns: &[
            "id",
            "board_id",
            "name",
            "color",
            "created_by",
            "created_at",
        ],
        people: &["created_by"],
        order: "board_id, created_at, id",
    },
    Table {
        name: "custom_fields",
        columns: &[
            "id",
            "board_id",
            "name",
            "kind",
            "options",
            "default_value",
            "show_on_card",
            "position",
            "created_by",
            "created_at",
            "updated_at",
        ],
        people: &["created_by"],
        order: "board_id, position collate \"C\", id",
    },
    Table {
        name: "automations",
        columns: &[
            "id",
            "board_id",
            "name",
            "kind",
            "enabled",
            "trigger",
            "conditions",
            "actions",
            "events",
            "schedule",
            "next_run_at",
            "last_run_at",
            "created_by",
            "updated_by",
            "created_at",
            "updated_at",
            "version",
        ],
        people: &["created_by", "updated_by"],
        order: "board_id, created_at, id",
    },
    Table {
        name: "cards",
        columns: &[
            "id",
            "board_id",
            "list_id",
            "title",
            "description",
            "position",
            "priority",
            "start_at",
            "start_has_time",
            "due_at",
            "due_complete",
            "reminder_minutes",
            "estimate_minutes",
            "recurrence",
            "location_name",
            "location_lat",
            "location_lng",
            "created_by",
            "created_at",
            "updated_at",
            "archived_at",
            "version",
        ],
        people: &["created_by"],
        order: "board_id, list_id, position collate \"C\", id",
    },
    Table {
        name: "card_assignees",
        columns: &["card_id", "user_id", "assigned_by", "assigned_at"],
        people: &["user_id", "assigned_by"],
        order: "card_id, assigned_at, user_id",
    },
    Table {
        name: "card_labels",
        columns: &["card_id", "label_id"],
        people: &[],
        order: "card_id, label_id",
    },
    Table {
        name: "card_field_values",
        columns: &["card_id", "field_id", "board_id", "value", "updated_at"],
        people: &[],
        order: "card_id, field_id",
    },
    Table {
        name: "card_dependencies",
        columns: &["card_id", "blocker_id", "created_by", "created_at"],
        people: &["created_by"],
        order: "card_id, blocker_id",
    },
    Table {
        // For a duplicate, card_id is the duplicate and other_id the original.
        name: "card_links",
        columns: &[
            "id",
            "kind",
            "card_id",
            "other_id",
            "created_by",
            "created_at",
        ],
        people: &["created_by"],
        order: "created_at, id",
    },
    Table {
        name: "card_votes",
        columns: &["card_id", "user_id", "created_at"],
        people: &["user_id"],
        order: "card_id, created_at, user_id",
    },
    Table {
        name: "card_watchers",
        columns: &["card_id", "user_id", "created_at"],
        people: &["user_id"],
        order: "card_id, created_at, user_id",
    },
    Table {
        name: "list_watchers",
        columns: &["list_id", "user_id", "created_at"],
        people: &["user_id"],
        order: "list_id, created_at, user_id",
    },
    Table {
        name: "time_entries",
        columns: &[
            "id",
            "card_id",
            "user_id",
            "user_name",
            "minutes",
            "note",
            "spent_on",
            "created_at",
        ],
        people: &["user_id"],
        order: "card_id, spent_on, id",
    },
    Table {
        name: "checklists",
        columns: &[
            "id",
            "card_id",
            "title",
            "position",
            "created_by",
            "created_at",
        ],
        people: &["created_by"],
        order: "card_id, position collate \"C\", id",
    },
    Table {
        name: "checklist_items",
        columns: &[
            "id",
            "checklist_id",
            "card_id",
            "text",
            "position",
            "done",
            "done_by",
            "done_at",
            "assignee_id",
            "due_at",
            "reminder_minutes",
            "linked_card_id",
            "created_by",
            "created_at",
        ],
        people: &["done_by", "assignee_id", "created_by"],
        order: "checklist_id, position collate \"C\", id",
    },
    Table {
        name: "attachments",
        columns: &[
            "id",
            "card_id",
            "uploader_id",
            "uploader_name",
            "kind",
            "name",
            "url",
            "content_type",
            "size_bytes",
            "sha256",
            "created_at",
        ],
        people: &["uploader_id"],
        order: "card_id, created_at, id",
    },
    Table {
        // Replies come after what they answer: ids and times grow.
        name: "comments",
        columns: &[
            "id",
            "card_id",
            "author_id",
            "author_name",
            "parent_id",
            "body",
            "created_at",
            "edited_at",
            "deleted_at",
        ],
        people: &["author_id"],
        order: "card_id, parent_id is not null, created_at, id",
    },
    Table {
        name: "activities",
        columns: &[
            "id",
            "board_id",
            "card_id",
            "list_id",
            "actor_id",
            "actor_name",
            "kind",
            "data",
            "automation_id",
            "created_at",
        ],
        people: &["actor_id"],
        order: "created_at, id",
    },
];

/// Tables that are not in an export, and why.
pub const LEFT_OUT_TABLES: &[(&str, &str)] = &[
    ("_sqlx_migrations", "database housekeeping"),
    ("instance_state", "settings of the whole installation"),
    (
        "users",
        "accounts; only names, and the email of members, are exported",
    ),
    ("sessions", "sign-in secrets"),
    ("password_resets", "sign-in secrets"),
    (
        "security_events",
        "about accounts, not the workspace's work",
    ),
    (
        "workspace_retention",
        "deletes things: switched on anew, never by loading a copy",
    ),
    ("retention_runs", "technical log"),
    ("removed_files", "files waiting to be cleaned up"),
    ("access_tokens", "sign-in secrets"),
    ("agent_requests", "remembered answers to AI clients"),
    ("agent_approvals", "personal, and over within minutes"),
    (
        "ai_connections",
        "one person's own sign-in at an AI provider",
    ),
    ("ai_system_provider", "settings of the whole installation"),
    (
        "ai_system_workspaces",
        "decided by the administrator of an installation",
    ),
    ("ai_usage", "what the installation's AI provider cost"),
    ("oauth_clients", "sign-in of AI clients"),
    ("oauth_codes", "sign-in secrets"),
    ("oauth_secrets", "sign-in secrets"),
    (
        "workspace_invitations",
        "invitation links are secrets, and end",
    ),
    ("workspace_logos", "exported as a picture"),
    ("workspace_exports", "the record of exports itself"),
    ("workspace_imports", "about this installation's copy"),
    ("card_imports", "only so that a file isn't added twice"),
    ("notifications", "personal, and only pointers to the rest"),
    ("saved_filters", "personal"),
    ("board_favorites", "personal"),
    ("board_visits", "personal"),
    ("automation_runs", "technical log"),
    ("jobs", "work waiting for the server"),
];

/// Columns of exported tables that are not in an export, and why.
pub const LEFT_OUT_COLUMNS: &[(&str, &str, &str)] = &[
    (
        "workspaces",
        "notices_from",
        "when this copy began to send notices",
    ),
    (
        "workspaces",
        "imported_at",
        "about this installation's copy",
    ),
    (
        "attachments",
        "unavailable",
        "a file that isn't there isn't in the export either",
    ),
    ("boards", "event_seq", "counter for live updates"),
    (
        "activities",
        "via",
        "the name somebody gave their own AI connection",
    ),
    ("cards", "search", "search index, made from the text"),
    ("comments", "search", "search index, made from the text"),
];

/// How many rows are held in memory at a time.
const BATCH: usize = 500;

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ExportRecord {
    pub id: Uuid,
    pub user_id: Option<Uuid>,
    pub user_name: Option<String>,
    pub format: String,
    pub status: String,
    pub error: Option<String>,
    pub file_name: String,
    pub size_bytes: Option<i64>,
    pub sha256: Option<String>,
    pub problems: i32,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    pub finished_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub downloaded_at: Option<OffsetDateTime>,
}

/// An uploaded file to copy into an export.
#[derive(Debug, Clone, FromRow)]
pub struct ExportFile {
    pub id: Uuid,
    pub name: String,
    pub content_type: Option<String>,
    pub size_bytes: Option<i64>,
    pub sha256: Option<String>,
}

pub struct ExportLogo {
    pub content_type: String,
    pub data: Vec<u8>,
}

pub struct Outcome<'a> {
    pub status: &'a str,
    pub error: Option<&'a str>,
    pub size_bytes: Option<i64>,
    pub sha256: Option<&'a str>,
    pub problems: i32,
}

/// One table's rows as JSON objects, a batch at a time.
fn rows_sql(t: &Table) -> String {
    let filter = if t.name == "workspaces" {
        "id"
    } else {
        "workspace_id"
    };
    format!(
        "select row_to_json(x)::text from (select {} from {} where {filter} = tc_current_workspace() order by {}) x",
        t.columns
            .iter()
            .map(|c| format!("\"{c}\""))
            .collect::<Vec<_>>()
            .join(", "),
        t.name,
        t.order
    )
}

/// Everyone the exported rows name: members with their address, others (who
/// have left) by name only.
fn people_sql() -> String {
    let ids = TABLES
        .iter()
        .flat_map(|t| {
            let filter = if t.name == "workspaces" {
                "id"
            } else {
                "workspace_id"
            };
            t.people.iter().map(move |c| {
                format!(
                    "select {c} as id from {} where {filter} = tc_current_workspace()",
                    t.name
                )
            })
        })
        .collect::<Vec<_>>()
        .join(" union ");
    format!(
        "select row_to_json(x)::text from (
           select u.id, u.display_name as name, m.user_id is not null as member,
                  case when m.user_id is not null then u.email::text end as email
           from ({ids}) p join users u on u.id = p.id
           left join workspace_members m on m.user_id = u.id and m.workspace_id = tc_current_workspace()
           order by u.id) x"
    )
}

impl Db {
    /// Like [`Db::begin_workspace`], but nothing can be changed and everything
    /// is seen as it was at the first read. Times are given in UTC.
    pub async fn begin_export(
        &self,
        user_id: Uuid,
        workspace_id: Uuid,
    ) -> Result<WorkspaceTx, StoreError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("set transaction isolation level repeatable read, read only")
            .execute(&mut *tx)
            .await?;
        sqlx::query("select set_config('TimeZone', 'UTC', true)")
            .execute(&mut *tx)
            .await?;
        crate::enter_workspace(tx, user_id, workspace_id).await
    }
}

/// Reads one query's rows in batches, without holding all of them.
pub struct Rows<'a> {
    ws: &'a mut WorkspaceTx,
    done: bool,
}

impl Rows<'_> {
    /// The next rows, as JSON text; empty at the end.
    pub async fn next(&mut self) -> Result<Vec<String>, StoreError> {
        if self.done {
            return Ok(Vec::new());
        }
        let rows: Vec<String> =
            sqlx::query_scalar(&format!("fetch forward {BATCH} from tc_export"))
                .fetch_all(&mut *self.ws.tx)
                .await?;
        if rows.len() < BATCH {
            self.done = true;
            sqlx::query("close tc_export")
                .execute(&mut *self.ws.tx)
                .await?;
        }
        Ok(rows)
    }
}

impl WorkspaceTx {
    async fn export_rows(&mut self, sql: &str) -> Result<Rows<'_>, StoreError> {
        sqlx::query(&format!("declare tc_export no scroll cursor for {sql}"))
            .execute(&mut *self.tx)
            .await?;
        Ok(Rows {
            ws: self,
            done: false,
        })
    }

    pub async fn export_table(&mut self, table: &Table) -> Result<Rows<'_>, StoreError> {
        self.export_rows(&rows_sql(table)).await
    }

    pub async fn export_people(&mut self) -> Result<Rows<'_>, StoreError> {
        self.export_rows(&people_sql()).await
    }

    pub async fn export_logo(&mut self) -> Result<Option<ExportLogo>, StoreError> {
        let row: Option<(String, Vec<u8>)> = sqlx::query_as(
            "select content_type, data from workspace_logos where workspace_id = tc_current_workspace()",
        )
        .fetch_optional(&mut *self.tx)
        .await?;
        Ok(row.map(|(content_type, data)| ExportLogo { content_type, data }))
    }

    /// The uploaded files, in the order of the attachments table.
    pub async fn export_files(&mut self) -> Result<Vec<ExportFile>, StoreError> {
        Ok(sqlx::query_as(
            "select id, name, content_type, size_bytes, sha256 from attachments
             where workspace_id = tc_current_workspace() and kind = 'file'
             order by card_id, created_at, id",
        )
        .fetch_all(&mut *self.tx)
        .await?)
    }

    pub async fn record_export(
        &mut self,
        id: Uuid,
        format: &str,
        file_name: &str,
    ) -> Result<(), StoreError> {
        sqlx::query(
            "insert into workspace_exports (id, workspace_id, user_id, format, file_name)
             values ($1, $2, tc_current_user(), $3, $4)",
        )
        .bind(id)
        .bind(self.workspace_id)
        .bind(format)
        .bind(file_name)
        .execute(&mut *self.tx)
        .await?;
        Ok(())
    }

    pub async fn finish_export(&mut self, id: Uuid, o: Outcome<'_>) -> Result<(), StoreError> {
        let updated = sqlx::query(
            "update workspace_exports set status = $2, error = $3, size_bytes = $4, sha256 = $5,
                    problems = $6, finished_at = now()
             where id = $1 and status = 'running'",
        )
        .bind(id)
        .bind(o.status)
        .bind(o.error)
        .bind(o.size_bytes)
        .bind(o.sha256)
        .bind(o.problems)
        .execute(&mut *self.tx)
        .await?;
        if updated.rows_affected() == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    pub async fn mark_export_downloaded(&mut self, id: Uuid) -> Result<(), StoreError> {
        sqlx::query(
            "update workspace_exports set downloaded_at = coalesce(downloaded_at, now()) where id = $1",
        )
        .bind(id)
        .execute(&mut *self.tx)
        .await?;
        Ok(())
    }

    /// The latest exports of this workspace, newest first.
    pub async fn exports(&mut self) -> Result<Vec<ExportRecord>, StoreError> {
        Ok(sqlx::query_as(
            "select e.id, e.user_id, u.display_name as user_name, e.format, e.status, e.error,
                    e.file_name, e.size_bytes, e.sha256, e.problems, e.created_at, e.finished_at,
                    e.downloaded_at
             from workspace_exports e left join users u on u.id = e.user_id
             where e.workspace_id = tc_current_workspace()
             order by e.created_at desc, e.id desc limit 20",
        )
        .fetch_all(&mut *self.tx)
        .await?)
    }
}
