//! What was entered in the extension's settings, tidied up.

pub const DEFAULT_URL: &str = "http://127.0.0.1:8787/mcp";

pub struct Config {
    /// The server's MCP address, or what is wrong with the one entered.
    pub url: Result<String, String>,
    pub token: Option<String>,
}

impl Config {
    pub fn from_env() -> Self {
        let read = |name| std::env::var(name).unwrap_or_default();
        Self::new(&read("KANBAN_CRAFT_URL"), &read("KANBAN_CRAFT_TOKEN"))
    }

    pub fn new(url: &str, token: &str) -> Self {
        Self {
            url: address(entered(url)),
            token: secret(entered(token)),
        }
    }
}

/// A setting left empty may arrive as its placeholder (`${user_config.…}`).
fn entered(value: &str) -> &str {
    let value = value.trim().trim_matches('"').trim();
    if value.starts_with("${") {
        ""
    } else {
        value
    }
}

/// People paste what their browser shows: without `http://`, without `/mcp`, or
/// the address of a page.
fn address(value: &str) -> Result<String, String> {
    if value.is_empty() {
        return Ok(DEFAULT_URL.to_owned());
    }
    let (scheme, rest) = value.split_once("://").unwrap_or(("http", value));
    let scheme = scheme.to_ascii_lowercase();
    let host = rest.split(['/', '#', '?']).next().unwrap_or("");
    let path = rest[host.len()..].split(['#', '?']).next().unwrap_or("");
    let wrong = |why: &str| {
        Err(format!(
            "The server address in the extension's settings {why}. It looks like {DEFAULT_URL}."
        ))
    };
    if scheme != "http" && scheme != "https" {
        return wrong("must start with http:// or https://");
    }
    if host.contains('@') {
        return wrong("must not contain a name or password");
    }
    if host.is_empty()
        || host.starts_with(':')
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ".-:[]_".contains(c))
        || !path.chars().all(|c| c.is_ascii_graphic())
    {
        return wrong("isn't a web address");
    }
    let path = path.trim_end_matches('/');
    let path = if path.is_empty() { "/mcp" } else { path };
    Ok(format!("{scheme}://{host}{path}"))
}

fn secret(value: &str) -> Option<String> {
    let value = match value.get(..7) {
        Some(start) if start.eq_ignore_ascii_case("bearer ") => value[7..].trim(),
        _ => value,
    };
    // Anything else can't be sent in a header, and isn't a token.
    (!value.is_empty() && value.chars().all(|c| c.is_ascii_graphic())).then(|| value.to_owned())
}

/// Whether the token would cross a network unencrypted.
pub fn unprotected(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://") else {
        return false;
    };
    let host = rest.split('/').next().unwrap_or("");
    !(host.starts_with("127.")
        || host.starts_with("[::1]")
        || host.split(':').next() == Some("localhost"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_completed() {
        for (typed, want) in [
            ("", DEFAULT_URL),
            ("${user_config.server_url}", DEFAULT_URL),
            ("  http://127.0.0.1:8787/mcp ", DEFAULT_URL),
            ("http://127.0.0.1:8787/mcp/", DEFAULT_URL),
            ("127.0.0.1:8787", DEFAULT_URL),
            ("http://127.0.0.1:8787/#/w/1/b/2", DEFAULT_URL),
            ("HTTPS://boards.example", "https://boards.example/mcp"),
            (
                "https://example.com/team/mcp",
                "https://example.com/team/mcp",
            ),
            ("http://[::1]:8787", "http://[::1]:8787/mcp"),
        ] {
            assert_eq!(address(entered(typed)).as_deref(), Ok(want), "{typed}");
        }
        for typed in [
            "ftp://x",
            "http://",
            "http://a b",
            "http://me:pw@host",
            ":8787",
            "file:///c:/x",
        ] {
            let problem = address(entered(typed)).unwrap_err();
            assert!(problem.contains(DEFAULT_URL), "{typed}");
            assert!(!problem.contains("pw"));
        }
    }

    #[test]
    fn tokens_are_cleaned_or_refused() {
        for (typed, want) in [
            (" kc_pat_abc \n", Some("kc_pat_abc")),
            ("Bearer kc_pat_abc", Some("kc_pat_abc")),
            ("\"kc_pat_abc\"", Some("kc_pat_abc")),
            ("", None),
            ("${user_config.access_token}", None),
            ("two words", None),
            ("clé", None),
        ] {
            assert_eq!(secret(entered(typed)).as_deref(), want, "{typed}");
        }
    }

    #[test]
    fn an_open_network_is_noticed() {
        assert!(!unprotected(DEFAULT_URL));
        assert!(!unprotected("http://localhost:8787/mcp"));
        assert!(!unprotected("http://[::1]:8787/mcp"));
        assert!(!unprotected("https://boards.example/mcp"));
        assert!(unprotected("http://192.168.1.20:8787/mcp"));
        assert!(unprotected("http://localhost.example/mcp"));
    }
}
