//! Cards from a CSV file (v0.6.0, ADR-0039). The person's browser reads the
//! file; only the rows they chose to add arrive here, and are checked again.
//! See [`tc_store::card_import`].

use crate::boards::require_board;
use crate::error::ApiError;
use crate::session::AtBrowser;
use crate::AppState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;
use tc_core::permissions::BoardAction;
use tc_store::card_import::{CardImport, CardImported};
use uuid::Uuid;

/// The largest request: 5,000 rows with long descriptions.
pub const MAX_BYTES: usize = 32 * 1024 * 1024;

async fn work(
    state: &AppState,
    user: Uuid,
    (ws_id, board_id): (Uuid, Uuid),
    import: &CardImport,
    only_check: bool,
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
    Json(import): Json<CardImport>,
) -> Result<Response, ApiError> {
    work(&state, who.user.id, board, &import, true).await
}

/// Adds all rows, or none.
pub async fn add(
    State(state): State<AppState>,
    who: AtBrowser,
    Path(board): Path<(Uuid, Uuid)>,
    Json(import): Json<CardImport>,
) -> Result<Response, ApiError> {
    work(&state, who.user.id, board, &import, false).await
}
