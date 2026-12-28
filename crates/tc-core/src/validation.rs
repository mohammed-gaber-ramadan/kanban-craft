//! Input validation shared by every entry point. Messages are stable codes so the
//! frontend can translate them (ADR-0013).

use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Eq, Error, Serialize)]
#[error("{field}: {code}")]
pub struct ValidationError {
    pub field: &'static str,
    pub code: &'static str,
}

impl ValidationError {
    pub fn new(field: &'static str, code: &'static str) -> Self {
        Self { field, code }
    }
}

pub const PASSWORD_MIN: usize = 10;
pub const PASSWORD_MAX: usize = 128;

/// A short list of the most common passwords of at least 10 characters.
const COMMON_PASSWORDS: &[&str] = &[
    "1234567890",
    "0123456789",
    "qwertyuiop",
    "password12",
    "password123",
    "password1234",
    "1q2w3e4r5t",
    "qwerty1234",
    "qwerty12345",
    "iloveyou123",
    "abcdefghij",
    "abc1234567",
    "1111111111",
    "0000000000",
    "123123123123",
    "aaaaaaaaaa",
    "letmein1234",
    "welcome123",
    "admin12345",
    "administrator",
    "trustno1trustno1",
    "passw0rd123",
    "football123",
    "baseball123",
    "superman123",
    "1qaz2wsx3edc",
    "zaq12wsxcde",
    "princess123",
    "sunshine123",
    "1234qwerty",
    "qwertyuiop123",
    "asdfghjkl1",
    "changeme123",
    "trellocraft",
    "kanbancraft",
];

pub fn normalize_email(raw: &str) -> Result<String, ValidationError> {
    let email = raw.trim().to_lowercase();
    let err = || ValidationError::new("email", "invalid_email");
    if email.len() < 3 || email.len() > 254 || email.chars().any(char::is_whitespace) {
        return Err(err());
    }
    let (local, domain) = email.split_once('@').ok_or_else(err)?;
    if local.is_empty() || local.len() > 64 || domain.contains('@') {
        return Err(err());
    }
    if !domain.contains('.')
        || domain.starts_with('.')
        || domain.ends_with('.')
        || domain.contains("..")
    {
        return Err(err());
    }
    Ok(email)
}

pub fn validate_password(password: &str) -> Result<(), ValidationError> {
    let len = password.chars().count();
    if len < PASSWORD_MIN {
        return Err(ValidationError::new("password", "password_too_short"));
    }
    if len > PASSWORD_MAX {
        return Err(ValidationError::new("password", "password_too_long"));
    }
    let lower = password.to_lowercase();
    if COMMON_PASSWORDS.contains(&lower.as_str()) {
        return Err(ValidationError::new("password", "password_too_common"));
    }
    Ok(())
}

/// The colours a person can give their avatar; the web app knows how each looks.
pub const AVATAR_COLORS: &[&str] = &[
    "blue", "teal", "green", "olive", "amber", "orange", "red", "pink", "purple", "slate",
];

/// How dates and numbers can be written. Formats only: the app's own language
/// is a separate matter. Right-to-left scripts and other calendars wait until
/// the interface supports them. The web app shows the same list (tested there).
#[rustfmt::skip]
pub const FORMAT_LOCALES: &[&str] = &[
    "bg-BG", "ca-ES", "cs-CZ", "da-DK", "de-AT", "de-CH", "de-DE", "el-GR", "en-AU", "en-CA",
    "en-GB", "en-IE", "en-IN", "en-NZ", "en-US", "en-ZA", "es-AR", "es-ES", "es-MX", "et-EE",
    "fi-FI", "fr-BE", "fr-CA", "fr-CH", "fr-FR", "hr-HR", "hu-HU", "id-ID", "it-IT", "ja-JP",
    "ko-KR", "lt-LT", "lv-LV", "nb-NO", "nl-BE", "nl-NL", "pl-PL", "pt-BR", "pt-PT", "ro-RO",
    "ru-RU", "sk-SK", "sl-SI", "sv-SE", "tr-TR", "uk-UA", "vi-VN", "zh-CN", "zh-TW",
];

pub fn avatar_color(raw: &str) -> Result<String, ValidationError> {
    AVATAR_COLORS
        .contains(&raw)
        .then(|| raw.to_string())
        .ok_or_else(|| ValidationError::new("avatar_color", "invalid_color"))
}

pub fn format_locale(raw: &str) -> Result<String, ValidationError> {
    FORMAT_LOCALES
        .contains(&raw)
        .then(|| raw.to_string())
        .ok_or_else(|| ValidationError::new("format_locale", "invalid_locale"))
}

/// One to three letters or digits of any script.
pub fn avatar_initials(raw: &str) -> Result<String, ValidationError> {
    let value = raw.trim();
    let bad = |code| Err(ValidationError::new("avatar_initials", code));
    if value.is_empty() {
        return bad("required");
    }
    if value.chars().count() > 3 {
        return bad("too_long");
    }
    if !value.chars().all(char::is_alphanumeric) {
        return bad("invalid_characters");
    }
    Ok(value.to_string())
}

/// Days archived items and activity can be kept before retention removes them.
pub const ARCHIVED_DAYS: std::ops::RangeInclusive<i32> = 7..=3650;
pub const ACTIVITY_DAYS: std::ops::RangeInclusive<i32> = 30..=3650;
pub const SECURITY_LOG_DAYS: std::ops::RangeInclusive<i32> = 30..=3650;

pub fn days_within(
    field: &'static str,
    days: i32,
    range: std::ops::RangeInclusive<i32>,
) -> Result<i32, ValidationError> {
    if range.contains(&days) {
        Ok(days)
    } else {
        Err(ValidationError::new(field, "days_out_of_range"))
    }
}

fn validate_text(field: &'static str, raw: &str, max: usize) -> Result<String, ValidationError> {
    let value = raw.trim();
    if value.is_empty() {
        return Err(ValidationError::new(field, "required"));
    }
    if value.chars().count() > max {
        return Err(ValidationError::new(field, "too_long"));
    }
    if value.chars().any(|c| c.is_control()) {
        return Err(ValidationError::new(field, "invalid_characters"));
    }
    Ok(value.to_string())
}

/// Multi-line free text (descriptions, Markdown source). Empty is allowed;
/// newlines and tabs are kept; other control characters are rejected.
fn validate_long_text(
    field: &'static str,
    raw: &str,
    max: usize,
) -> Result<String, ValidationError> {
    let value = raw.replace("\r\n", "\n");
    let value = value.trim_end();
    if value.chars().count() > max {
        return Err(ValidationError::new(field, "too_long"));
    }
    if value
        .chars()
        .any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return Err(ValidationError::new(field, "invalid_characters"));
    }
    Ok(value.to_string())
}

pub fn workspace_description(raw: &str) -> Result<String, ValidationError> {
    validate_long_text("description", raw, 1000)
}

pub fn board_description(raw: &str) -> Result<String, ValidationError> {
    validate_long_text("description", raw, 2000)
}

pub fn card_description(raw: &str) -> Result<String, ValidationError> {
    validate_long_text("description", raw, 20_000)
}

/// Board background presets (PRD FR-BRD-03, ADR-0018). Identifiers only: the
/// look is defined in web/src/lib/backgrounds.ts. Must match the database check
/// constraint (migration 0003) and the web catalogue; tests compare all three.
pub const BOARD_BACKGROUNDS: &[&str] = &[
    // Professional solid colours
    "midnight-navy",
    "graphite",
    "slate-blue",
    "ocean-teal",
    "forest-green",
    "deep-burgundy",
    "warm-sand",
    "soft-ivory",
    // Modern gradients
    "ocean-horizon",
    "nordic-blue",
    "emerald-depth",
    "sunset-glow",
    "royal-indigo",
    "arctic-mist",
    "violet-dusk",
    "copper-horizon",
    // Minimal abstract backgrounds
    "quiet-geometry",
    "soft-mesh",
    "contour-waves",
    "dot-grid",
    "blueprint",
    "flowing-lines",
    "layered-shapes",
    "linen",
    // Classic (the Phase 1B palette, kept so existing boards stay valid)
    "indigo",
    "moss",
    "amber",
    "plum",
    "teal",
    "rose",
    "slate",
    "sky",
];

/// The background new boards get when none is chosen.
pub const DEFAULT_BOARD_BACKGROUND: &str = "nordic-blue";

pub fn board_background(raw: &str) -> Result<String, ValidationError> {
    if BOARD_BACKGROUNDS.contains(&raw) {
        Ok(raw.to_string())
    } else {
        Err(ValidationError::new("background", "invalid_background"))
    }
}

pub fn display_name(raw: &str) -> Result<String, ValidationError> {
    validate_text("display_name", raw, 80)
}

pub fn workspace_name(raw: &str) -> Result<String, ValidationError> {
    validate_text("name", raw, 100)
}

pub fn board_title(raw: &str) -> Result<String, ValidationError> {
    validate_text("title", raw, 120)
}

pub fn list_title(raw: &str) -> Result<String, ValidationError> {
    validate_text("title", raw, 120)
}

pub fn card_title(raw: &str) -> Result<String, ValidationError> {
    validate_text("title", raw, 512)
}

/// Invitation lifetimes offered to administrators (days).
pub const INVITATION_DAYS: &[i64] = &[1, 3, 7, 14, 30];
pub const DEFAULT_INVITATION_DAYS: i64 = 7;

pub fn invitation_days(days: i64) -> Result<i64, ValidationError> {
    if INVITATION_DAYS.contains(&days) {
        Ok(days)
    } else {
        Err(ValidationError::new("expires_in_days", "invalid_expiry"))
    }
}

/// Optional invitee email: empty means "anyone holding the link".
pub fn invitation_email(raw: Option<&str>) -> Result<Option<String>, ValidationError> {
    match raw.map(str::trim).filter(|e| !e.is_empty()) {
        Some(e) => normalize_email(e).map(Some),
        None => Ok(None),
    }
}

/// Label colours: ten hues, each light and full (migration 5 check constraint and
/// web/src/lib/labels.ts hold the same list; tests compare them).
pub const LABEL_COLORS: &[&str] = &[
    "green-light",
    "green",
    "yellow-light",
    "yellow",
    "orange-light",
    "orange",
    "red-light",
    "red",
    "purple-light",
    "purple",
    "blue-light",
    "blue",
    "sky-light",
    "sky",
    "lime-light",
    "lime",
    "pink-light",
    "pink",
    "gray-light",
    "gray",
];

pub fn label_color(raw: &str) -> Result<String, ValidationError> {
    if LABEL_COLORS.contains(&raw) {
        Ok(raw.to_string())
    } else {
        Err(ValidationError::new("color", "invalid_color"))
    }
}

/// A label name may be empty (colour-only labels).
pub fn label_name(raw: &str) -> Result<String, ValidationError> {
    let value = raw.trim();
    if value.chars().count() > 60 {
        return Err(ValidationError::new("name", "too_long"));
    }
    if value.chars().any(|c| c.is_control()) {
        return Err(ValidationError::new("name", "invalid_characters"));
    }
    Ok(value.to_string())
}

pub fn checklist_title(raw: &str) -> Result<String, ValidationError> {
    validate_text("title", raw, 200)
}

pub fn checklist_item(raw: &str) -> Result<String, ValidationError> {
    validate_text("text", raw, 500)
}

/// What a person calls an access token ("Claude Code on my laptop").
pub fn token_name(raw: &str) -> Result<String, ValidationError> {
    validate_text("name", raw, 80)
}

/// Comment body (Markdown subset, like descriptions). Must not be empty.
pub fn comment_body(raw: &str) -> Result<String, ValidationError> {
    let value = validate_long_text("body", raw, 10_000)?;
    if value.trim().is_empty() {
        return Err(ValidationError::new("body", "required"));
    }
    Ok(value)
}

pub fn attachment_name(raw: &str) -> Result<String, ValidationError> {
    // File names come from browsers; keep them printable and path-free.
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let cleaned: String = base.chars().filter(|c| !c.is_control()).collect();
    if cleaned.is_empty() {
        return Err(ValidationError::new("name", "required"));
    }
    if cleaned.chars().count() > 255 {
        return Err(ValidationError::new("name", "too_long"));
    }
    Ok(cleaned)
}

/// Web links attached to cards: http(s) only.
pub fn link_url(raw: &str) -> Result<String, ValidationError> {
    let url = raw.trim();
    let err = || ValidationError::new("url", "invalid_url");
    if url.len() > 2048 || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(err());
    }
    let lower = url.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))
        .ok_or_else(err)?;
    if rest.is_empty() || rest.starts_with('/') || rest.contains(['<', '>', '"']) {
        return Err(err());
    }
    Ok(url.to_string())
}

/// Reminder choices, in minutes before the due date.
pub const REMINDER_MINUTES: &[i32] = &[0, 5, 15, 60, 120, 1440, 2880, 10080];

pub fn reminder_minutes(raw: Option<i32>) -> Result<Option<i32>, ValidationError> {
    match raw {
        None => Ok(None),
        Some(m) if REMINDER_MINUTES.contains(&m) => Ok(Some(m)),
        Some(_) => Err(ValidationError::new("reminder_minutes", "invalid_reminder")),
    }
}

/// Typed confirmation (e.g. the workspace name before an ownership transfer).
pub fn confirmation_matches(expected: &str, typed: &str) -> bool {
    expected.trim() == typed.trim()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emails() {
        assert_eq!(
            normalize_email("  Ada@Example.COM ").unwrap(),
            "ada@example.com"
        );
        for bad in [
            "",
            "ada",
            "ada@",
            "@example.com",
            "ada@example",
            "a b@example.com",
            "ada@@example.com",
            "ada@.example.com",
        ] {
            assert!(normalize_email(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn passwords() {
        assert!(validate_password("correct horse battery").is_ok());
        assert_eq!(
            validate_password("short").unwrap_err().code,
            "password_too_short"
        );
        assert_eq!(
            validate_password("Password123").unwrap_err().code,
            "password_too_common"
        );
        assert_eq!(
            validate_password(&"x".repeat(129)).unwrap_err().code,
            "password_too_long"
        );
    }

    #[test]
    fn titles() {
        assert_eq!(card_title("  Draft  ").unwrap(), "Draft");
        assert_eq!(card_title("   ").unwrap_err().code, "required");
        assert_eq!(list_title(&"x".repeat(121)).unwrap_err().code, "too_long");
        assert_eq!(
            board_title("a\u{0007}b").unwrap_err().code,
            "invalid_characters"
        );
        // Arabic and mixed-direction text are accepted as-is.
        assert_eq!(board_title("خطة الإطلاق 2027").unwrap(), "خطة الإطلاق 2027");
    }

    #[test]
    fn card_essentials() {
        assert_eq!(LABEL_COLORS.len(), 20);
        assert!(label_color("green-light").is_ok());
        assert_eq!(label_color("#fff").unwrap_err().code, "invalid_color");
        assert_eq!(label_name("  ").unwrap(), "");
        assert_eq!(label_name(&"x".repeat(61)).unwrap_err().code, "too_long");
        assert_eq!(comment_body("  \n ").unwrap_err().code, "required");
        assert_eq!(
            attachment_name("C:\\fakepath\\report.pdf").unwrap(),
            "report.pdf"
        );
        assert_eq!(attachment_name("../../etc/passwd").unwrap(), "passwd");
        assert!(attachment_name("   ").is_err());
        assert!(link_url("https://example.com/a?b=c").is_ok());
        for bad in [
            "javascript:alert(1)",
            "ftp://x",
            "https://",
            "http:///x",
            "https://a b",
        ] {
            assert!(link_url(bad).is_err(), "{bad}");
        }
        assert_eq!(reminder_minutes(Some(15)).unwrap(), Some(15));
        assert!(reminder_minutes(Some(7)).is_err());
        assert_eq!(reminder_minutes(None).unwrap(), None);
    }

    #[test]
    fn invitations() {
        assert_eq!(invitation_days(7).unwrap(), 7);
        assert_eq!(invitation_days(0).unwrap_err().code, "invalid_expiry");
        assert_eq!(invitation_days(365).unwrap_err().code, "invalid_expiry");
        assert_eq!(invitation_email(None).unwrap(), None);
        assert_eq!(invitation_email(Some("  ")).unwrap(), None);
        assert_eq!(
            invitation_email(Some(" Bo@Example.com "))
                .unwrap()
                .as_deref(),
            Some("bo@example.com")
        );
        assert!(invitation_email(Some("nope")).is_err());
        assert!(confirmation_matches("Northwind", " Northwind "));
        assert!(!confirmation_matches("Northwind", "northwind"));
    }

    #[test]
    fn descriptions_and_backgrounds() {
        assert_eq!(card_description("").unwrap(), "");
        assert_eq!(
            card_description("Line 1\r\n\tLine 2\n\n").unwrap(),
            "Line 1\n\tLine 2"
        );
        assert_eq!(
            card_description("a\u{0000}b").unwrap_err().code,
            "invalid_characters"
        );
        assert_eq!(
            workspace_description(&"x".repeat(1001)).unwrap_err().code,
            "too_long"
        );
        assert!(board_background("moss").is_ok());
        assert!(board_background("quiet-geometry").is_ok());
        assert!(board_background(DEFAULT_BOARD_BACKGROUND).is_ok());
        assert_eq!(BOARD_BACKGROUNDS.len(), 32);
        let unique: std::collections::HashSet<_> = BOARD_BACKGROUNDS.iter().collect();
        assert_eq!(unique.len(), BOARD_BACKGROUNDS.len());
        assert_eq!(
            board_background("Moss").unwrap_err().code,
            "invalid_background"
        );
        assert_eq!(board_background("").unwrap_err().code, "invalid_background");
        assert_eq!(
            board_background("red; background:url(x)").unwrap_err().code,
            "invalid_background"
        );
    }

    #[test]
    fn profiles() {
        assert_eq!(avatar_initials(" bb ").unwrap(), "bb");
        assert_eq!(avatar_initials("خط").unwrap(), "خط");
        for (wrong, code) in [
            ("", "required"),
            ("ABCD", "too_long"),
            ("<b", "invalid_characters"),
            ("🙂", "invalid_characters"),
        ] {
            assert_eq!(avatar_initials(wrong).unwrap_err().code, code, "{wrong}");
        }
        assert!(AVATAR_COLORS.iter().all(|c| avatar_color(c).is_ok()));
        assert_eq!(avatar_color("#ff0000").unwrap_err().code, "invalid_color");
        assert!(format_locale("de-DE").is_ok());
        for wrong in ["de", "de_DE", "xx-XX", ""] {
            assert_eq!(format_locale(wrong).unwrap_err().code, "invalid_locale");
        }
    }

    #[test]
    fn retention_days() {
        for (range, least) in [
            (ARCHIVED_DAYS, 7),
            (ACTIVITY_DAYS, 30),
            (SECURITY_LOG_DAYS, 30),
        ] {
            for ok in [least, 3650] {
                assert_eq!(days_within("days", ok, range.clone()).unwrap(), ok);
            }
            for wrong in [i32::MIN, -1, 0, least - 1, 3651, i32::MAX] {
                assert_eq!(
                    days_within("days", wrong, range.clone()).unwrap_err().code,
                    "days_out_of_range"
                );
            }
        }
    }
}
