//! Cards from a CSV file (v0.6.0, ADR-0039). The person's browser reads the
//! file; only the rows they chose to add arrive here, and are checked again.
//! See [`tc_store::card_import`].

use crate::boards::require_board;
use crate::error::ApiError;
use crate::handoffs::Report;
use crate::session::AtBrowser;
use crate::AppState;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use tc_core::permissions::BoardAction;
use tc_store::card_import::{CardImport, CardImported};
use uuid::Uuid;

/// The largest request: 5,000 rows with long descriptions.
pub const MAX_BYTES: usize = 32 * 1024 * 1024;

/// The import an assistant prepared, when this is one: it may know how it went.
#[derive(Deserialize)]
pub struct Prepared {
    #[serde(default)]
    handoff: Option<Uuid>,
}

async fn work(
    state: &AppState,
    user: Uuid,
    (ws_id, board_id): (Uuid, Uuid),
    import: &CardImport,
    only_check: bool,
    prepared: Prepared,
) -> Result<Response, ApiError> {
    let mut ws = state.db.begin_workspace(user, ws_id).await?;
    require_board(&mut ws, board_id, BoardAction::Edit).await?;
    let done = ws.import_cards(board_id, import, only_check).await?;
    // Only what was added is kept; a check ends here.
    if matches!(done, CardImported::Done(..)) && !only_check {
        ws.commit().await?;
        if import.cards.len() >= 200 {
            crate::imports::freshen(state).await;
        }
    }
    if let Some(id) = prepared.handoff {
        let result = match &done {
            CardImported::Done(result, _) if !only_check => Report::Imported(json!(result)),
            CardImported::Refused(check) => Report::Checked(json!(check)),
            CardImported::Done(result, _) => Report::Checked(json!(result)),
        };
        state.handoffs.report(user, id, (ws_id, board_id), result);
    }
    Ok(match done {
        CardImported::Refused(check) if only_check => {
            Json(json!({ "check": check })).into_response()
        }
        // The board changed since the check.
        CardImported::Refused(check) => (
            StatusCode::CONFLICT,
            Json(json!({ "error": { "code": "import_rows_changed" }, "check": check })),
        )
            .into_response(),
        CardImported::Done(result, before) => (
            if before {
                StatusCode::OK
            } else {
                StatusCode::CREATED
            },
            Json(json!({ "result": result, "before": before })),
        )
            .into_response(),
    })
}

/// What the rows would add, and what is wrong with them. Changes nothing.
pub async fn check(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(board): Path<(Uuid, Uuid)>,
    Query(prepared): Query<Prepared>,
    Json(import): Json<CardImport>,
) -> Result<Response, ApiError> {
    work(&state, who.user.id, board, &import, true, prepared).await
}

/// Adds all rows, or none.
pub async fn add(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(board): Path<(Uuid, Uuid)>,
    Query(prepared): Query<Prepared>,
    Json(import): Json<CardImport>,
) -> Result<Response, ApiError> {
    work(&state, who.user.id, board, &import, false, prepared).await
}
