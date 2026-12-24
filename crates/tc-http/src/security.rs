//! CSRF guard, security headers and request tracing.

use crate::{ApiError, AppState};
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use std::net::SocketAddr;
use tracing::Span;

/// Header the web app sends on every state-changing request. Browsers cannot add
/// custom headers to cross-site form posts, and cross-origin `fetch` with it would
/// need a CORS preflight that this server never approves.
pub const CSRF_HEADER: &str = "x-tc-request";

pub async fn csrf_guard(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let safe = matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    if !safe {
        let headers = req.headers();
        if headers.get(CSRF_HEADER).and_then(|v| v.to_str().ok()) != Some("1") {
            return ApiError::new(StatusCode::FORBIDDEN, "csrf_rejected").into_response();
        }
        if let Some(origin) = headers.get(header::ORIGIN) {
            let origin = origin.to_str().unwrap_or("");
            if !state.settings.allowed_origins.iter().any(|o| o == origin) {
                tracing::warn!(origin, "rejected request from disallowed origin");
                return ApiError::new(StatusCode::FORBIDDEN, "csrf_rejected").into_response();
            }
        } else if let Some(site) = headers.get("sec-fetch-site").and_then(|v| v.to_str().ok()) {
            if site != "same-origin" && site != "none" {
                return ApiError::new(StatusCode::FORBIDDEN, "csrf_rejected").into_response();
            }
        }
    }
    next.run(req).await
}

pub async fn no_store(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; \
base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

pub async fn security_headers(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let is_asset = req.uri().path().starts_with("/assets/");
    let mut res = next.run(req).await;
    let success = res.status().is_success();
    let h = res.headers_mut();
    // Responses with their own, stricter policy (downloaded attachments) keep it.
    if !h.contains_key("content-security-policy") {
        // An administrator-chosen map image provider (TC_MAP_TILES) is the only
        // outside origin pictures may come from; nothing else is ever loaded.
        match state.settings.map_tiles.as_deref().and_then(tile_origin) {
            Some(origin) => {
                let csp = CSP.replace(
                    "img-src 'self' data: blob:",
                    &format!("img-src 'self' data: blob: {origin}"),
                );
                if let Ok(v) = HeaderValue::from_str(&csp) {
                    h.insert("content-security-policy", v);
                }
            }
            None => {
                h.insert("content-security-policy", HeaderValue::from_static(CSP));
            }
        }
    }
    h.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    h.insert("referrer-policy", HeaderValue::from_static("same-origin"));
    h.insert("x-frame-options", HeaderValue::from_static("DENY"));
    h.insert(
        "cross-origin-opener-policy",
        HeaderValue::from_static("same-origin"),
    );
    h.insert(
        "permissions-policy",
        HeaderValue::from_static("camera=(), microphone=(), geolocation=(), payment=()"),
    );
    if state.settings.cookie_secure {
        h.insert(
            "strict-transport-security",
            HeaderValue::from_static("max-age=31536000"),
        );
    }
    if is_asset && success {
        // Vite file names carry a content hash.
        h.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    }
    res
}

/// Tracing span with method and path only: no query strings, headers or cookies.
pub fn make_span(req: &Request) -> Span {
    tracing::info_span!("request", method = %req.method(), path = %req.uri().path())
}

/// The peer address of the TCP connection (proxies are not trusted in Phase 1A).
pub fn client_ip_from_parts(parts: &http::request::Parts) -> String {
    parts
        .extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ci| ci.0.ip().to_string())
        .unwrap_or_else(|| "unknown".to_string())
}

/// `https://host[:port]` of a tile URL template (https only, no wildcards).
pub(crate) fn tile_origin(template: &str) -> Option<String> {
    let rest = template.strip_prefix("https://")?;
    let host = rest.split('/').next()?;
    if host.is_empty()
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b':')
    {
        return None;
    }
    Some(format!("https://{host}"))
}

#[cfg(test)]
mod tile_tests {
    use super::tile_origin;

    #[test]
    fn only_https_hosts_are_allowed() {
        assert_eq!(
            tile_origin("https://tile.openstreetmap.org/{z}/{x}/{y}.png").as_deref(),
            Some("https://tile.openstreetmap.org")
        );
        assert_eq!(tile_origin("http://tiles.example/{z}"), None);
        assert_eq!(tile_origin("https://evil.example;script-src *"), None);
    }
}
