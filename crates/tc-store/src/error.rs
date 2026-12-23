use thiserror::Error;

#[derive(Debug, Error)]
pub enum StoreError {
    #[error("not found")]
    NotFound,
    #[error("conflict: {0}")]
    Conflict(&'static str),
    #[error("registration is closed")]
    RegistrationClosed,
    #[error("forbidden")]
    Forbidden,
    #[error("workspace is archived (read-only)")]
    ReadOnly,
    #[error("invalid input: {0}")]
    Invalid(&'static str),
    #[error("invalid position: {0}")]
    Position(#[from] tc_core::position::KeyError),
    #[error("database error: {0}")]
    Database(#[from] sqlx::Error),
    #[error("migration error: {0}")]
    Migrate(#[from] sqlx::migrate::MigrateError),
}

impl StoreError {
    /// PostgreSQL SQLSTATE of the underlying error, if any.
    pub fn sqlstate(&self) -> Option<String> {
        match self {
            StoreError::Database(sqlx::Error::Database(e)) => e.code().map(|c| c.to_string()),
            _ => None,
        }
    }
}

/// Maps unique and foreign-key violations to domain errors.
pub(crate) fn map_constraint(err: sqlx::Error, unique: &'static str) -> StoreError {
    if let sqlx::Error::Database(db) = &err {
        match db.code().as_deref() {
            Some("23505") => return StoreError::Conflict(unique),
            Some("23503") => return StoreError::NotFound,
            _ => {}
        }
    }
    StoreError::Database(err)
}
