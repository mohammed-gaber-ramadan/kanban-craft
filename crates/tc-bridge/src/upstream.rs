//! One request to the server, and what went wrong in words a person can act on.

use crate::config::Config;
use serde_json::Value;
use std::io::ErrorKind;
use std::time::Duration;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

/// Largest answer accepted.
const MAX_ANSWER: u64 = 32 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Kind {
    /// The settings can't work as they are.
    Settings,
    /// Nothing answers at the address; nothing was sent.
    Unreachable,
    /// The connection broke or timed out after the request was sent.
    Lost,
    /// The token isn't accepted.
    Token,
    /// The server answered, but not with a result.
    Refused,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problem {
    pub kind: Kind,
    pub text: String,
}

impl Problem {
    fn new(kind: Kind, text: impl Into<String>) -> Self {
        Self {
            kind,
            text: text.into(),
        }
    }

    /// Whether trying again later can help without changing the settings.
    pub fn may_pass(&self) -> bool {
        !matches!(self.kind, Kind::Settings | Kind::Token)
    }
}

pub struct Upstream {
    config: Config,
    agent: ureq::Agent,
}

impl Upstream {
    pub fn new(config: Config) -> Self {
        let local = config.url.as_ref().is_ok_and(|u| {
            ["http://127.", "http://localhost", "http://[::1]"]
                .iter()
                .any(|p| u.starts_with(p))
        });
        let mut builder = ureq::Agent::config_builder()
            .http_status_as_error(false)
            // The token goes to the address that was entered and nowhere else.
            .max_redirects(0)
            .max_redirects_will_error(false)
            // A connection of its own for every request: an old one, closed by a
            // server that was restarted, would look like a lost request.
            .max_idle_connections(0)
            .timeout_connect(Some(Duration::from_secs(5)))
            .timeout_global(Some(Duration::from_secs(120)))
            .tls_config(
                TlsConfig::builder()
                    .provider(TlsProvider::NativeTls)
                    .root_certs(RootCerts::PlatformVerifier)
                    .build(),
            );
        if local {
            builder = builder.proxy(None);
        }
        Self {
            config,
            agent: builder.build().into(),
        }
    }

    /// Posts a message; `None` when the server has nothing to answer.
    pub fn post(
        &self,
        body: &str,
        version: Option<&str>,
        client: &str,
    ) -> Result<Option<String>, Problem> {
        let url = self
            .config
            .url
            .as_ref()
            .map_err(|why| Problem::new(Kind::Settings, why.clone()))?;
        let Some(token) = &self.config.token else {
            return Err(Problem::new(
                Kind::Settings,
                "No access token is set. In Kanban Craft, open the account menu, choose Developer integrations and create a token. \
                 Then paste it in Claude Desktop under Settings, Plugins, Kanban Craft.",
            ));
        };
        let mut request = self
            .agent
            .post(url)
            .header("Authorization", format!("Bearer {token}"))
            .header("Accept", "application/json, text/event-stream")
            .header("Content-Type", "application/json")
            .header("User-Agent", client);
        if let Some(version) = version {
            request = request.header("MCP-Protocol-Version", version);
        }
        let mut response = request.send(body).map_err(|e| failed(&e, url))?;
        let status = response.status().as_u16();
        let text = response
            .body_mut()
            .with_config()
            .limit(MAX_ANSWER)
            .read_to_string()
            .map_err(|e| match e {
                ureq::Error::BodyExceedsLimit(_) => Problem::new(
                    Kind::Refused,
                    "The answer is too large. Ask for less at once.",
                ),
                e => failed(&e, url),
            })?;
        match status {
            202 | 204 => Ok(None),
            200 if serde_json::from_str::<Value>(&text).is_ok() => Ok(Some(text)),
            _ => Err(refused(status, &text, url)),
        }
    }
}

fn failed(e: &ureq::Error, url: &str) -> Problem {
    use ureq::{Error, Timeout};
    let unreachable = || {
        Problem::new(
            Kind::Unreachable,
            format!(
                "Kanban Craft isn't answering at {url}. Start it with “Start Kanban Craft” on its computer, and compare the address \
                 with the one on the Developer integrations page. Nothing was changed."
            ),
        )
    };
    let lost = || {
        Problem::new(
            Kind::Lost,
            "The connection to Kanban Craft was lost before it answered. A change may already have been saved: look before repeating it.",
        )
    };
    match e {
        Error::HostNotFound | Error::ConnectionFailed => unreachable(),
        Error::Timeout(Timeout::Resolve | Timeout::Connect) => unreachable(),
        Error::Io(io)
            if matches!(
                io.kind(),
                ErrorKind::ConnectionRefused | ErrorKind::HostUnreachable | ErrorKind::NetworkUnreachable | ErrorKind::NotFound
            ) =>
        {
            unreachable()
        }
        Error::Timeout(_) | Error::Io(_) => lost(),
        Error::NativeTls(_) | Error::Tls(_) => Problem::new(
            Kind::Refused,
            format!("No secure connection to {url}: its certificate isn't trusted on this computer, or the address is http rather than https."),
        ),
        e => Problem::new(Kind::Refused, format!("The request to {url} failed: {e}.")),
    }
}

/// An answer that isn't a result. The server's own words are kept when it is a
/// Kanban Craft server: they say what to do.
fn refused(status: u16, body: &str, url: &str) -> Problem {
    let said = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| v["error"]["message"].as_str().map(str::to_owned));
    match (status, said) {
        (401, said) => Problem::new(
            Kind::Token,
            format!(
                "{} Then put it in Claude Desktop under Settings, Plugins, Kanban Craft.",
                said.unwrap_or_else(|| {
                    "The access token isn't accepted. Create a new one in Kanban Craft under Developer integrations.".into()
                })
            ),
        ),
        (429, said) => Problem::new(Kind::Refused, said.unwrap_or_else(|| "Too many requests. Wait a minute.".into())),
        (500.., None) => Problem::new(
            Kind::Refused,
            format!("The server at {url} has a problem (HTTP {status}). Try again in a moment."),
        ),
        (_, Some(said)) => Problem::new(Kind::Refused, said),
        _ => Problem::new(
            Kind::Refused,
            format!(
                "What answers at {url} isn't Kanban Craft's MCP address (HTTP {status}). \
                 Copy the address from the Developer integrations page."
            ),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const URL: &str = "http://127.0.0.1:8787/mcp";

    #[test]
    fn refusals_say_what_to_do() {
        let body = r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"This access token isn't valid: it may be mistyped, revoked or expired. Create a new one in Kanban Craft under Developer integrations."}}"#;
        let p = refused(401, body, URL);
        assert_eq!(p.kind, Kind::Token);
        assert!(p.text.contains("revoked or expired") && p.text.contains("Settings, Plugins"));
        assert!(!p.may_pass());

        let off = r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"The MCP endpoint is switched off on this server (TC_MCP=false)."}}"#;
        assert!(refused(404, off, URL).text.contains("switched off"));
        // The web app's page, or a login page of something else.
        assert!(refused(200, "<!doctype html>", URL)
            .text
            .contains("isn't Kanban Craft"));
        assert!(refused(302, "", URL).text.contains("HTTP 302"));
        assert!(refused(502, "Bad gateway", URL).text.contains("Try again"));
        assert!(refused(429, "", URL).may_pass());
    }
}
