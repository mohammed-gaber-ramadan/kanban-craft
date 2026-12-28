use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;
use tc_core::ValidationError;
use tc_store::StoreError;

/// JSON error: `{"error": {"code": "...", "field": "..."}}`. Codes are stable and
/// translated by the frontend; internal details are only logged.
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub field: Option<&'static str>,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str) -> Self {
        Self {
            status,
            code,
            field: None,
        }
    }
    pub fn unauthorized() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "unauthenticated")
    }
    pub fn forbidden() -> Self {
        Self::new(StatusCode::FORBIDDEN, "forbidden")
    }
    pub fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found")
    }
    pub fn internal() -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal_error")
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = match self.field {
            Some(field) => json!({ "error": { "code": self.code, "field": field } }),
            None => json!({ "error": { "code": self.code } }),
        };
        (self.status, Json(body)).into_response()
    }
}

impl From<ValidationError> for ApiError {
    fn from(e: ValidationError) -> Self {
        Self {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            code: e.code,
            field: Some(e.field),
        }
    }
}

impl From<StoreError> for ApiError {
    fn from(e: StoreError) -> Self {
        match e {
            StoreError::NotFound => Self::not_found(),
            StoreError::Conflict(code) => Self::new(StatusCode::CONFLICT, code),
            StoreError::RegistrationClosed => {
                Self::new(StatusCode::FORBIDDEN, "registration_closed")
            }
            StoreError::Forbidden => Self::forbidden(),
            StoreError::ReadOnly => Self::new(StatusCode::FORBIDDEN, "workspace_archived"),
            StoreError::Invalid(code) => Self::new(StatusCode::UNPROCESSABLE_ENTITY, code),
            StoreError::Position(_) => Self::new(StatusCode::CONFLICT, "invalid_position"),
            other => {
                // Guards raised by database triggers (migration 4).
                match other.sqlstate().as_deref() {
                    Some("TC001") => return Self::new(StatusCode::CONFLICT, "last_owner"),
                    Some("TC003") => return Self::new(StatusCode::CONFLICT, "last_admin"),
                    Some("TC002") => {
                        return Self::new(StatusCode::CONFLICT, "invitation_not_pending")
                    }
                    _ => {}
                }
                // An RLS violation here means a request slipped past the application
                // checks: never leak details, answer as "not found" and log loudly.
                if other.sqlstate().as_deref() == Some("42501") {
                    tracing::error!(error = %other, "row-level security rejected a request");
                    return Self::not_found();
                }
                tracing::error!(error = %other, "storage error");
                Self::internal()
            }
        }
    }
}

pub async fn api_not_found() -> ApiError {
    ApiError::not_found()
}
