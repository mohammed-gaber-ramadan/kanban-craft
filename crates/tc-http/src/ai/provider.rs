//! What an AI provider is to Crafty, and whose allowance a call
//! spends (ADR-0041, ADR-0042).
//!
//! The owner is part of the type. A provider for personal plans takes a
//! [`Personal`] and nothing else, and only the signed-in person's own request
//! can make one. A provider the installation pays for takes a [`System`], which
//! exists only for a call that has its place within the administrator's limits.
//! No code can spend a personal plan for "the system", or the other way round.

use std::future::Future;
use uuid::Uuid;

/// A secret that can't slip into a log line.
#[derive(Clone)]
pub struct Secret(String);

impl Secret {
    pub fn new(s: String) -> Self {
        Self(s)
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("(secret)")
    }
}

/// One person, using their own connection. Made by `Ai::own_connection` from
/// who is signed in; the fields are there to compare, never to look up.
#[derive(Debug)]
pub struct Personal {
    pub(super) user: Uuid,
    pub(super) connection: Uuid,
    pub(super) access: Secret,
}

/// The installation as the one who pays, for one call. Made only by
/// `Ai::reserve`, after the call was counted.
#[derive(Debug)]
pub struct System {
    pub(super) key: Secret,
}

/// Who can own a connection to a provider.
pub trait Owner: private::Sealed + Send + Sync {}
impl Owner for Personal {}
impl Owner for System {}

mod private {
    pub trait Sealed {}
    impl Sealed for super::Personal {}
    impl Sealed for super::System {}
}

#[derive(Debug, Clone)]
pub struct Model {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone)]
pub struct Turn {
    pub person: bool,
    pub text: String,
}

/// Everything one request says. There is no place for tools: this version can
/// only answer.
pub struct Ask {
    pub model: String,
    pub instructions: String,
    pub turns: Vec<Turn>,
    /// The longest answer, where the provider takes a limit.
    pub max_tokens: u32,
}

/// The longest answer that is kept, in bytes.
pub const MAX_ANSWER: usize = 60_000;

/// Tokens of one request, as far as the provider has told.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Usage {
    pub input: i64,
    pub output: i64,
    /// Worked on in the US only, which costs more.
    pub us: bool,
    /// These are the final numbers.
    pub complete: bool,
}

/// What comes in while a provider answers.
pub enum Said<'a> {
    /// The request goes out now.
    Sent,
    Text(&'a str),
    Used(Usage),
}

/// Why there is no (complete) answer. The codes go to the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stop {
    /// A limit of the plan, or the one the person set for this app.
    UsageLimit,
    UsageUnavailable,
    NotEligible,
    NoPermission,
    SignInAgain,
    Unsupported,
    Offline,
    Interrupted,
    TooLong,
    Refused,
    /// Something about the organization's own account at the provider.
    Organization(&'static str),
    /// The person, or a change of what they may do.
    Cancelled(&'static str),
}

impl Stop {
    pub fn code(self) -> &'static str {
        match self {
            Self::UsageLimit => "usage_limit",
            Self::UsageUnavailable => "usage_unavailable",
            Self::NotEligible => "plan_not_eligible",
            Self::NoPermission => "no_plan_permission",
            Self::SignInAgain => "sign_in_again",
            Self::Unsupported => "unsupported",
            Self::Offline => "provider_unreachable",
            Self::Interrupted => "interrupted",
            Self::TooLong => "answer_too_long",
            Self::Refused => "provider_refused",
            Self::Organization(code) | Self::Cancelled(code) => code,
        }
    }
}

pub trait Provider: Send + Sync {
    /// Whose allowance is used.
    type Owner: Owner;

    /// One answer, piece by piece. Sent once: whatever goes wrong, there is no
    /// second try, no other account and no other way to pay. Dropping the
    /// future ends the request.
    fn answer(
        &self,
        owner: &Self::Owner,
        ask: Ask,
        on: &mut (dyn FnMut(Said<'_>) + Send),
    ) -> impl Future<Output = Result<(), Stop>> + Send;
}
