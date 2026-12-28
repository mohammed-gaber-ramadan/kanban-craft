//! Kanban Craft Extensions (v0.3.0): built-in, versioned features that board
//! managers turn on per board and workspace owners and admins may block for the
//! whole workspace.
//!
//! Each extension is described by a manifest (id, semantic version, the
//! extension interface version it targets, the permissions it needs, where it
//! appears and its settings). Extensions are part of the program: nothing is
//! downloaded and no third-party code runs. Core features never depend on an
//! extension switch. See docs/guides/extensions.md.

use crate::{StoreError, WorkspaceTx};
use serde::Serialize;
use serde_json::{json, Map, Value};
use sqlx::types::Json;
use uuid::Uuid;

/// The extension interface this program offers.
pub const INTERFACE_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize)]
pub struct Setting {
    pub key: &'static str,
    /// `boolean`, `choice` or `number`.
    pub kind: &'static str,
    pub default: Value,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Manifest {
    pub id: &'static str,
    pub version: &'static str,
    pub interface: u32,
    pub name: &'static str,
    pub description: &'static str,
    pub category: &'static str,
    /// What the extension may read or change (shown before turning it on).
    pub permissions: Vec<&'static str>,
    /// Where it appears in the app.
    pub surfaces: Vec<&'static str>,
    pub settings: Vec<Setting>,
}

fn boolean(key: &'static str, default: bool) -> Setting {
    Setting {
        key,
        kind: "boolean",
        default: json!(default),
        choices: vec![],
        min: None,
        max: None,
    }
}

fn choice(key: &'static str, default: &'static str, choices: Vec<&'static str>) -> Setting {
    Setting {
        key,
        kind: "choice",
        default: json!(default),
        choices,
        min: None,
        max: None,
    }
}

/// Every built-in extension.
pub fn catalog() -> Vec<Manifest> {
    vec![
        Manifest {
            id: "enhanced-calendar",
            version: "1.0.0",
            interface: INTERFACE_VERSION,
            name: "Enhanced calendar",
            description: "Choose the first day of the week, hide weekends or finished cards, and colour calendar entries by priority or label.",
            category: "Planning",
            permissions: vec!["cards:read", "board:settings"],
            surfaces: vec!["calendar-view"],
            settings: vec![
                choice("week_start", "monday", vec!["monday", "sunday"]),
                boolean("show_weekends", true),
                boolean("show_completed", true),
                choice("color_by", "none", vec!["none", "priority", "label"]),
            ],
        },
        Manifest {
            id: "time-tracking",
            version: "1.0.0",
            interface: INTERFACE_VERSION,
            name: "Time tracking and estimates",
            description: "Estimate cards, log time spent, and compare both on tiles, in the table and on the dashboard.",
            category: "Planning",
            permissions: vec!["cards:read", "cards:write:time"],
            surfaces: vec!["card-section", "tile-badge", "table-column", "dashboard-widget"],
            settings: vec![boolean("show_on_tiles", true)],
        },
        Manifest {
            id: "dependencies",
            version: "1.1.0",
            interface: INTERFACE_VERSION,
            name: "Dependencies and blockers",
            description: "Mark cards that block other cards. Blocked cards show a badge until their blockers are complete, their members are told when they can go on, and the Timeline can draw what waits for what.",
            category: "Planning",
            permissions: vec!["cards:read", "cards:write:dependencies"],
            surfaces: vec!["card-section", "tile-badge", "timeline"],
            settings: vec![boolean("warn_on_complete", true)],
        },
        Manifest {
            id: "repeating-tasks",
            version: "1.0.0",
            interface: INTERFACE_VERSION,
            name: "Repeating tasks",
            description: "Cards that come back: when a repeating card is completed, its next occurrence is created with its dates moved on.",
            category: "Automation",
            permissions: vec!["cards:read", "cards:write"],
            surfaces: vec!["card-section", "tile-badge"],
            settings: vec![],
        },
        Manifest {
            id: "voting",
            version: "1.0.0",
            interface: INTERFACE_VERSION,
            name: "Voting",
            description: "Let people vote for the cards that matter most and sort by votes.",
            category: "Collaboration",
            permissions: vec!["cards:read", "cards:write:votes"],
            surfaces: vec!["card-section", "tile-badge"],
            settings: vec![boolean("show_on_tiles", true)],
        },
        Manifest {
            id: "wip-limits",
            version: "1.0.0",
            interface: INTERFACE_VERSION,
            name: "Work-in-progress limits",
            description: "Set a maximum number of cards per list. Lists over their limit are highlighted, and moving into a full list asks first.",
            category: "Planning",
            permissions: vec!["lists:read", "lists:write:limits"],
            surfaces: vec!["list-header", "list-menu"],
            settings: vec![choice("when_full", "warn", vec!["warn", "ask"])],
        },
        Manifest {
            id: "dashboard-widgets",
            version: "1.0.0",
            interface: INTERFACE_VERSION,
            name: "Dashboard widgets",
            description: "Extra charts on the board dashboard: cards created and completed over time, card age per list and estimates against time spent.",
            category: "Reporting",
            permissions: vec!["cards:read", "activity:read"],
            surfaces: vec!["dashboard-widget"],
            settings: vec![boolean("throughput", true), boolean("aging", true), boolean("estimates", true)],
        },
        Manifest {
            id: "calendar-export",
            version: "1.0.0",
            interface: INTERFACE_VERSION,
            name: "Calendar export",
            description: "Download the board's dated cards as an .ics file for any calendar app. The file is made on request; nothing is published.",
            category: "Planning",
            permissions: vec!["cards:read"],
            surfaces: vec!["board-menu"],
            settings: vec![boolean("include_completed", false)],
        },
    ]
}

pub fn manifest(id: &str) -> Option<Manifest> {
    catalog().into_iter().find(|m| m.id == id)
}

/// Settings checked against the manifest; unknown keys are dropped and
/// missing ones get their defaults.
pub fn check_settings(m: &Manifest, raw: &Value) -> Result<Value, StoreError> {
    let bad = StoreError::Invalid("invalid_extension_setting");
    let given = raw.as_object().cloned().unwrap_or_default();
    let mut out = Map::new();
    for s in &m.settings {
        let v = given
            .get(s.key)
            .cloned()
            .unwrap_or_else(|| s.default.clone());
        let ok = match s.kind {
            "boolean" => v.is_boolean(),
            "choice" => v.as_str().is_some_and(|x| s.choices.contains(&x)),
            "number" => v
                .as_i64()
                .is_some_and(|n| s.min.is_none_or_ok(n, true) && s.max.is_none_or_ok(n, false)),
            _ => false,
        };
        if !ok {
            return Err(bad);
        }
        out.insert(s.key.to_string(), v);
    }
    Ok(Value::Object(out))
}

trait Bound {
    fn is_none_or_ok(&self, n: i64, lower: bool) -> bool;
}

impl Bound for Option<i64> {
    fn is_none_or_ok(&self, n: i64, lower: bool) -> bool {
        match self {
            None => true,
            Some(b) if lower => n >= *b,
            Some(b) => n <= *b,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ExtensionState {
    #[serde(flatten)]
    pub manifest: Manifest,
    /// Turned on for this board.
    pub enabled: bool,
    /// Not blocked by the workspace.
    pub allowed: bool,
    /// The board's setting values (the manifest's `settings` describe them).
    #[serde(rename = "values")]
    pub settings: Value,
}

impl WorkspaceTx {
    async fn blocked_extensions(&mut self) -> Result<Vec<String>, StoreError> {
        Ok(sqlx::query_scalar(
            "select extension_id from workspace_extensions where workspace_id = $1 and not allowed",
        )
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?)
    }

    /// Every extension with its state on a board.
    pub async fn board_extensions(
        &mut self,
        board_id: Uuid,
    ) -> Result<Vec<ExtensionState>, StoreError> {
        let rows: Vec<(String, bool, Json<Value>)> = sqlx::query_as(
            "select extension_id, enabled, settings from board_extensions where board_id = $1 and workspace_id = $2",
        )
        .bind(board_id)
        .bind(self.workspace_id)
        .fetch_all(&mut *self.tx)
        .await?;
        let blocked = self.blocked_extensions().await?;
        Ok(catalog()
            .into_iter()
            .map(|m| {
                let row = rows.iter().find(|r| r.0 == m.id);
                let allowed = !blocked.iter().any(|b| b == m.id);
                let settings = row
                    .and_then(|r| check_settings(&m, &r.2 .0).ok())
                    .unwrap_or_else(|| check_settings(&m, &json!({})).unwrap_or(json!({})));
                ExtensionState {
                    enabled: allowed && row.is_some_and(|r| r.1),
                    allowed,
                    settings,
                    manifest: m,
                }
            })
            .collect())
    }

    /// Ids and settings of the extensions turned on (and allowed) for a board.
    pub async fn enabled_extensions(
        &mut self,
        board_id: Uuid,
    ) -> Result<Vec<(String, Value)>, StoreError> {
        Ok(self
            .board_extensions(board_id)
            .await?
            .into_iter()
            .filter(|e| e.enabled)
            .map(|e| (e.manifest.id.to_string(), e.settings))
            .collect())
    }

    /// Fails with `extension_disabled` unless the extension is on for the board.
    pub async fn require_extension(
        &mut self,
        board_id: Uuid,
        id: &str,
    ) -> Result<Value, StoreError> {
        self.enabled_extensions(board_id)
            .await?
            .into_iter()
            .find(|(e, _)| e == id)
            .map(|(_, s)| s)
            .ok_or(StoreError::Conflict("extension_disabled"))
    }

    pub async fn set_board_extension(
        &mut self,
        board_id: Uuid,
        id: &str,
        enabled: Option<bool>,
        settings: Option<&Value>,
    ) -> Result<ExtensionState, StoreError> {
        self.require_writable()?;
        self.active_board(board_id).await?;
        let m = manifest(id).ok_or(StoreError::NotFound)?;
        if enabled == Some(true) && self.blocked_extensions().await?.iter().any(|b| b == id) {
            return Err(StoreError::Conflict("extension_blocked"));
        }
        let current = self
            .board_extensions(board_id)
            .await?
            .into_iter()
            .find(|e| e.manifest.id == id)
            .ok_or(StoreError::NotFound)?;
        let settings = match settings {
            Some(s) => check_settings(&m, s)?,
            None => current.settings.clone(),
        };
        sqlx::query(
            "insert into board_extensions (workspace_id, board_id, extension_id, enabled, settings, updated_by)
             values ($1, $2, $3, $4, $5, $6)
             on conflict (board_id, extension_id) do update
             set enabled = excluded.enabled, settings = excluded.settings, updated_by = excluded.updated_by, updated_at = now()",
        )
        .bind(self.workspace_id)
        .bind(board_id)
        .bind(id)
        .bind(enabled.unwrap_or(current.enabled))
        .bind(Json(settings))
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await?;
        let state = self
            .board_extensions(board_id)
            .await?
            .into_iter()
            .find(|e| e.manifest.id == id)
            .ok_or(StoreError::NotFound)?;
        if enabled.is_some() && enabled != Some(current.enabled) {
            let kind = if state.enabled {
                "extension_enabled"
            } else {
                "extension_disabled"
            };
            self.log(
                board_id,
                None,
                None,
                kind,
                json!({ "name": m.name, "id": m.id }),
            )
            .await?;
        }
        Ok(state)
    }

    /// Workspace-level allow/block list (owners and admins).
    pub async fn workspace_extensions(&mut self) -> Result<Vec<(Manifest, bool, i64)>, StoreError> {
        let blocked = self.blocked_extensions().await?;
        let mut out = Vec::new();
        for m in catalog() {
            let boards: i64 = sqlx::query_scalar(
                "select count(*) from board_extensions e join boards b on b.id = e.board_id
                 where e.workspace_id = $1 and e.extension_id = $2 and e.enabled and b.archived_at is null",
            )
            .bind(self.workspace_id)
            .bind(m.id)
            .fetch_one(&mut *self.tx)
            .await?;
            let allowed = !blocked.iter().any(|b| b == m.id);
            out.push((m, allowed, boards));
        }
        Ok(out)
    }

    pub async fn set_workspace_extension(
        &mut self,
        id: &str,
        allowed: bool,
    ) -> Result<(), StoreError> {
        self.require_writable()?;
        manifest(id).ok_or(StoreError::NotFound)?;
        sqlx::query(
            "insert into workspace_extensions (workspace_id, extension_id, allowed, updated_by) values ($1, $2, $3, $4)
             on conflict (workspace_id, extension_id) do update set allowed = excluded.allowed,
                 updated_by = excluded.updated_by, updated_at = now()",
        )
        .bind(self.workspace_id)
        .bind(id)
        .bind(allowed)
        .bind(self.user_id)
        .execute(&mut *self.tx)
        .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifests_are_complete_and_unique() {
        let all = catalog();
        assert_eq!(all.len(), 8);
        let mut ids: Vec<_> = all.iter().map(|m| m.id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), all.len());
        for m in &all {
            assert_eq!(m.interface, INTERFACE_VERSION);
            assert_eq!(m.version.split('.').count(), 3, "{}", m.id);
            assert!(!m.permissions.is_empty());
            check_settings(m, &json!({})).unwrap();
        }
    }

    #[test]
    fn settings_are_validated() {
        let m = manifest("enhanced-calendar").unwrap();
        let s = check_settings(&m, &json!({"week_start": "sunday", "junk": 1})).unwrap();
        assert_eq!(s["week_start"], "sunday");
        assert!(s.get("junk").is_none());
        assert!(check_settings(&m, &json!({"week_start": "friday"})).is_err());
        assert!(check_settings(&m, &json!({"show_weekends": "yes"})).is_err());
    }
}
