//! Kanban Craft domain core.
//!
//! Pure rules shared by the storage and HTTP layers: input validation, workspace
//! permissions and the fractional position-key algorithm (ADR-0008). Nothing here
//! performs I/O, so everything is unit-testable in isolation.

pub mod device;
pub mod permissions;
pub mod position;
pub mod validation;

pub use permissions::{Action, BoardAction, BoardRole, BoardVisibility, WorkspaceRole};
pub use validation::ValidationError;
