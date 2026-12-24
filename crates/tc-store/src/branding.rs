//! v0.3.0: workspace themes (brand colours, navigation and header style, icon,
//! default board background) and the workspace logo. Owners and admins change
//! them (checked by the HTTP layer; the logo also by row-level security).
//! Branding only sets the workspace's accent tokens: people's own application
//! theme, light/dark choice and board backgrounds are never overridden.

use crate::{StoreError, WorkspaceTx};
use serde_json::{json, Map, Value};
use sqlx::types::Json;
use tc_core::validation;

pub const LOGO_MAX_BYTES: usize = 256 * 1024;

pub const NAV_STYLES: &[&str] = &["default", "tinted", "brand"];
pub const HEADER_STYLES: &[&str] = &["default", "brand"];

/// `#rrggbb` (lower case) or an error.
pub fn hex_color(raw: &str) -> Result<String, StoreError> {
    let s = raw.trim().to_ascii_lowercase();
    if s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(s)
    } else {
        Err(StoreError::Invalid("invalid_color"))
    }
}

fn channel(c: u8) -> f64 {
    let c = f64::from(c) / 255.0;
    if c <= 0.03928 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

/// WCAG relative luminance of `#rrggbb`.
pub fn luminance(hex: &str) -> f64 {
    let v = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(0);
    0.2126 * channel(v(1)) + 0.7152 * channel(v(3)) + 0.0722 * channel(v(5))
}

pub fn contrast(a: &str, b: &str) -> f64 {
    let (x, y) = (luminance(a), luminance(b));
    let (hi, lo) = if x > y { (x, y) } else { (y, x) };
    (hi + 0.05) / (lo + 0.05)
}

/// The readable text colour on a brand colour (black or white, whichever
/// contrasts more).
pub fn on_color(hex: &str) -> &'static str {
    if contrast(hex, "#ffffff") >= contrast(hex, "#111111") {
        "#ffffff"
    } else {
        "#111111"
    }
}

/// Normalises a theme: known keys only, valid values, contrast facts added.
pub fn check_theme(raw: &Value) -> Result<Value, StoreError> {
    let obj = raw
        .as_object()
        .ok_or(StoreError::Invalid("invalid_theme"))?;
    let mut out = Map::new();
    for key in ["brand", "accent"] {
        if let Some(v) = obj
            .get(key)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            let c = hex_color(v)?;
            out.insert(format!("{key}_on"), json!(on_color(&c)));
            out.insert(key.to_string(), json!(c));
        }
    }
    for (key, allowed) in [("nav", NAV_STYLES), ("header", HEADER_STYLES)] {
        let v = obj.get(key).and_then(Value::as_str).unwrap_or("default");
        if !allowed.contains(&v) {
            return Err(StoreError::Invalid("invalid_theme"));
        }
        out.insert(key.to_string(), json!(v));
    }
    if let Some(icon) = obj
        .get("icon")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if icon.chars().count() > 2 || icon.chars().any(char::is_control) {
            return Err(StoreError::Invalid("invalid_icon"));
        }
        out.insert("icon".into(), json!(icon));
    }
    if let Some(bg) = obj
        .get("default_background")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        let bg = validation::board_background(bg)
            .map_err(|_| StoreError::Invalid("invalid_background"))?;
        out.insert("default_background".into(), json!(bg));
    }
    Ok(Value::Object(out))
}

/// The image type proven by a logo's first bytes (PNG, JPEG, WebP, GIF).
pub fn logo_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else {
        None
    }
}

impl WorkspaceTx {
    pub async fn set_workspace_theme(&mut self, raw: &Value) -> Result<Value, StoreError> {
        self.require_writable()?;
        let theme = check_theme(raw)?;
        sqlx::query("update workspaces set theme = $2, version = version + 1, updated_at = now() where id = $1")
            .bind(self.workspace_id)
            .bind(Json(&theme))
            .execute(&mut *self.tx)
            .await?;
        Ok(theme)
    }

    pub async fn set_logo(&mut self, bytes: &[u8]) -> Result<(), StoreError> {
        self.require_writable()?;
        if bytes.len() > LOGO_MAX_BYTES {
            return Err(StoreError::Invalid("logo_too_large"));
        }
        let ct = logo_type(bytes).ok_or(StoreError::Invalid("unsupported_image"))?;
        sqlx::query(
            "insert into workspace_logos (workspace_id, content_type, data) values ($1, $2, $3)
             on conflict (workspace_id) do update set content_type = excluded.content_type, data = excluded.data, updated_at = now()",
        )
        .bind(self.workspace_id)
        .bind(ct)
        .bind(bytes)
        .execute(&mut *self.tx)
        .await?;
        Ok(())
    }

    pub async fn delete_logo(&mut self) -> Result<(), StoreError> {
        self.require_writable()?;
        sqlx::query("delete from workspace_logos where workspace_id = $1")
            .bind(self.workspace_id)
            .execute(&mut *self.tx)
            .await?;
        Ok(())
    }

    pub async fn logo(&mut self) -> Result<(String, Vec<u8>), StoreError> {
        sqlx::query_as("select content_type, data from workspace_logos where workspace_id = $1")
            .bind(self.workspace_id)
            .fetch_optional(&mut *self.tx)
            .await?
            .ok_or(StoreError::NotFound)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn themes_are_normalised_with_readable_text() {
        let t = check_theme(&json!({"brand": "#0B5FFF", "nav": "brand", "icon": "NW", "junk": 1}))
            .unwrap();
        assert_eq!(t["brand"], "#0b5fff");
        assert_eq!(t["brand_on"], "#ffffff");
        assert_eq!(t["header"], "default");
        assert!(t.get("junk").is_none());
        assert_eq!(
            check_theme(&json!({"brand": "#ffe066"})).unwrap()["brand_on"],
            "#111111"
        );
        assert!(check_theme(&json!({"brand": "red"})).is_err());
        assert!(check_theme(&json!({"nav": "neon"})).is_err());
        assert!(check_theme(&json!({"icon": "abc"})).is_err());
    }

    #[test]
    fn contrast_matches_wcag() {
        assert!((contrast("#000000", "#ffffff") - 21.0).abs() < 0.01);
        assert!(contrast(on_color("#4453c7"), "#4453c7") >= 4.5);
    }

    #[test]
    fn logo_bytes_are_proven() {
        assert_eq!(logo_type(b"\x89PNG\r\n\x1a\nrest"), Some("image/png"));
        assert_eq!(logo_type(b"<svg onload=x>"), None);
    }
}
