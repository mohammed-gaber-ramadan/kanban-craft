//! Claude over Anthropic's Messages API with a Developer API key of the
//! organization (ADR-0042). Written from
//! https://platform.claude.com/docs/en/api/messages, read on 2026-12-29.
//!
//! One request, streamed. No tools, no files, no prompt caching, no stored
//! conversation, and nothing about the person who asks. There is no second try,
//! no other model and no other way to pay.

use super::events::Events;
use super::net::{self, Unreachable, Url};
use super::provider::{Ask, Provider, Said, Secret, Stop, System, Usage, MAX_ANSWER};
use http::Method;
use serde_json::{json, Value};
use std::time::Duration;

pub const ID: &str = "claude_api";
const VERSION: &str = "2026-10-21";
const JSON: &str = "application/json";
/// How long the body of a refusal may take.
const REFUSAL: Duration = Duration::from_secs(30);
/// A model may think for a while before the first word.
const SILENCE: Duration = Duration::from_secs(120);
const MAX_JSON: usize = 1024 * 1024;

/// US cents for a million tokens.
#[derive(Debug, Clone, Copy)]
struct Price {
    input: i64,
    output: i64,
}

#[derive(Debug, Clone, Copy)]
pub struct Known {
    pub id: &'static str,
    pub name: &'static str,
    price: Price,
    /// Prompts with more tokens than this cost more.
    long: Option<(i64, Price)>,
    /// Anthropic keeps what is sent for this many days with this model.
    pub kept_days: Option<u32>,
}

/// When the prices were read at
/// https://platform.claude.com/docs/en/about-claude/pricing.
pub const PRICES_FROM: &str = "2026-12-29";

const fn price(input: i64, output: i64) -> Price {
    Price { input, output }
}

/// The models an administrator can choose. The first is the default.
pub const MODELS: [Known; 3] = [
    Known {
        id: "claude-haiku-5-5",
        name: "Claude Haiku 5.5",
        price: price(10, 50),
        long: Some((100_000, price(50, 250))),
        kept_days: None,
    },
    Known {
        id: "claude-sonnet-5-6",
        name: "Claude Sonnet 5.6",
        price: price(200, 1000),
        long: None,
        kept_days: None,
    },
    Known {
        id: "claude-opus-5-6",
        name: "Claude Opus 5.6",
        price: price(400, 2000),
        long: None,
        kept_days: Some(30),
    },
];

impl Known {
    pub fn find(id: &str) -> Option<&'static Self> {
        MODELS.iter().find(|m| m.id == id)
    }

    /// US cents for a million tokens in and out.
    pub fn prices(&self) -> (i64, i64) {
        (self.price.input, self.price.output)
    }

    /// Millionths of a US dollar, rounded up. `us`: worked on in the US only,
    /// which a Claude workspace can demand and which costs a tenth more.
    pub fn cost(&self, input: i64, output: i64, us: bool) -> i64 {
        let p = match self.long {
            Some((over, p)) if input > over => p,
            _ => self.price,
        };
        let sum = input * p.input + output * p.output;
        let sum = if us { sum * 11 / 10 + 1 } else { sum };
        (sum + 99) / 100
    }

    /// The most a request can cost. A token is at least one byte of text, so
    /// there can't be more tokens than bytes, apart from the frame around them.
    pub fn most(&self, ask: &Ask) -> i64 {
        let bytes = ask.instructions.len() + ask.turns.iter().map(|t| t.text.len()).sum::<usize>();
        self.cost(bytes as i64 + 1000, ask.max_tokens.into(), true)
    }
}

/// Where the API is. Only a stand-in on this computer replaces it.
#[derive(Debug, Clone)]
pub struct ClaudeService {
    messages: Url,
    stand_in: bool,
}

impl ClaudeService {
    pub fn anthropic() -> Self {
        Self::at("https://api.anthropic.com", false).expect("a fixed address is valid")
    }

    /// A stand-in for tests: `http://127.0.0.1:<port>`, nothing else.
    pub fn stand_in(base: &str) -> Option<Self> {
        let base = base.trim_end_matches('/');
        base.strip_prefix("http://127.0.0.1:")
            .filter(|port| port.parse::<u16>().is_ok_and(|p| p > 0))?;
        Self::at(base, true)
    }

    fn at(base: &str, stand_in: bool) -> Option<Self> {
        Some(Self {
            messages: Url::parse(&format!("{base}/v1/messages"))?,
            stand_in,
        })
    }
}

/// Whether this can be a Developer API key, without asking anybody. Keys that
/// administer an organization, and what signs a person in, are turned away.
pub fn check_key(text: &str) -> Result<Secret, &'static str> {
    let text = text.trim();
    if text.starts_with("sk-ant-admin") {
        return Err("ai_key_admin");
    }
    if ["sk-ant-oat", "sk-ant-ort", "sk-ant-sid"]
        .iter()
        .any(|p| text.starts_with(p))
    {
        return Err("ai_key_login");
    }
    let plain = text
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !text.starts_with("sk-ant-") || !(30..=300).contains(&text.len()) || !plain {
        return Err("ai_key_format");
    }
    Ok(Secret::new(text.to_owned()))
}

pub struct Claude {
    service: ClaudeService,
}

/// What an error of the API means here. The message is looked at only for the
/// two limits that have no code of their own, and never passed on.
fn stop_for(status: u16, body: &Value) -> Stop {
    let error = &body["error"];
    let message = error["message"].as_str().unwrap_or("").to_ascii_lowercase();
    let code = match error["details"]["error_code"].as_str().unwrap_or("") {
        "enforced_spend_limit_reached" | "contract_spend_limit_reached" => "org_spend_limit",
        "organization_on_hold" => "org_billing",
        _ if message.contains("specified") && message.contains("usage limits") => "org_spend_limit",
        _ if message.contains("credit balance is too low") => "org_billing",
        _ => match (error["type"].as_str().unwrap_or(""), status) {
            ("authentication_error", _) | ("", 401) => "org_key_refused",
            ("billing_error", _) | ("", 402) => "org_billing",
            ("permission_error" | "not_found_error", _) | ("", 403 | 404) => {
                "org_model_unavailable"
            }
            ("request_too_large", _) | ("", 413) => "org_ai_too_large",
            ("rate_limit_error", _) | ("", 429) => "org_rate_limited",
            ("overloaded_error", _) | ("", 529) => "org_overloaded",
            _ => "org_provider_error",
        },
    };
    Stop::Organization(code)
}

fn usage(v: &Value, before: Usage) -> Usage {
    let n = |k: &str| v[k].as_i64().unwrap_or(0).max(0);
    let input = n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens");
    Usage {
        // Only the start always says it; later numbers include it or leave it out.
        input: before.input.max(input),
        output: before.output.max(n("output_tokens")),
        us: before.us || v["inference_geo"] == "us",
        complete: before.complete,
    }
}

impl Claude {
    pub fn new(service: ClaudeService) -> Self {
        Self { service }
    }

    pub fn is_stand_in(&self) -> bool {
        self.service.stand_in
    }

    fn body(ask: &Ask) -> String {
        // One message for each side in turn, however many things were said.
        let mut messages: Vec<(&str, Vec<Value>)> = Vec::new();
        for t in &ask.turns {
            let role = if t.person { "user" } else { "assistant" };
            let text = json!({ "type": "text", "text": t.text });
            match messages.last_mut() {
                Some((r, parts)) if *r == role => parts.push(text),
                _ => messages.push((role, vec![text])),
            }
        }
        let messages: Vec<Value> = messages
            .into_iter()
            .map(|(role, content)| json!({ "role": role, "content": content }))
            .collect();
        json!({
            "model": ask.model,
            "max_tokens": ask.max_tokens,
            "system": ask.instructions,
            "messages": messages,
            "output_config": { "effort": "low" },
            "stream": true,
        })
        .to_string()
    }
}

impl Provider for Claude {
    type Owner = System;

    async fn answer(
        &self,
        owner: &System,
        ask: Ask,
        on: &mut (dyn FnMut(Said<'_>) + Send),
    ) -> Result<(), Stop> {
        let offline = |_| Stop::Organization("org_unreachable");
        let line = net::reach(&self.service.messages).await.map_err(offline)?;
        // From here on it may cost something, whatever comes back.
        on(Said::Sent);
        let sent = line.send(
            Method::POST,
            JSON,
            Some(owner.key.expose()),
            &[("anthropic-version", VERSION)],
            Self::body(&ask),
        );
        let mut reply = tokio::time::timeout(SILENCE, sent)
            .await
            .unwrap_or(Err(Unreachable))
            .map_err(offline)?;
        let status = reply.status();
        if status != 200 {
            let body = tokio::time::timeout(REFUSAL, reply.all(MAX_JSON))
                .await
                .unwrap_or(Err(Unreachable))
                .unwrap_or_default();
            // Turned away: there is no answer to pay for.
            on(Said::Used(Usage {
                complete: true,
                ..Usage::default()
            }));
            let stop = stop_for(
                status,
                &serde_json::from_slice(&body).unwrap_or(Value::Null),
            );
            tracing::warn!(status, code = stop.code(), "Claude turned a request away");
            return Err(stop);
        }
        let mut events = Events::default();
        let mut used = Usage::default();
        let mut reason = String::new();
        let mut length = 0;
        loop {
            let piece = tokio::time::timeout(SILENCE, reply.piece())
                .await
                .unwrap_or(Err(Unreachable))
                .map_err(|_| Stop::Interrupted)?;
            let Some(piece) = piece else {
                // Without "message_stop" it isn't an answer.
                return Err(Stop::Interrupted);
            };
            for e in events.push(&piece)? {
                match e["type"].as_str().unwrap_or("") {
                    "message_start" => {
                        used = usage(&e["message"]["usage"], used);
                        on(Said::Used(used));
                    }
                    "content_block_delta" if e["delta"]["type"] == "text_delta" => {
                        let text = e["delta"]["text"].as_str().unwrap_or("");
                        length += text.len();
                        if length > MAX_ANSWER {
                            return Err(Stop::TooLong);
                        }
                        on(Said::Text(text));
                    }
                    "message_delta" => {
                        used = usage(&e["usage"], used);
                        if let Some(r) = e["delta"]["stop_reason"].as_str() {
                            r.clone_into(&mut reason);
                            used.complete = true;
                        }
                        on(Said::Used(used));
                    }
                    "message_stop" => {
                        return match reason.as_str() {
                            "end_turn" | "stop_sequence" => Ok(()),
                            "max_tokens" | "model_context_window_exceeded" => Err(Stop::TooLong),
                            "refusal" => Err(Stop::Organization("org_declined")),
                            _ => Err(Stop::Interrupted),
                        }
                    }
                    "error" => return Err(stop_for(0, &e)),
                    _ => {}
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::provider::Turn;
    use super::*;

    #[test]
    fn only_developer_keys_are_taken() {
        let end = "x".repeat(40);
        assert_eq!(
            check_key(&format!("  sk-ant-api03-{end}\n"))
                .unwrap()
                .expose(),
            format!("sk-ant-api03-{end}")
        );
        for (key, code) in [
            (format!("sk-ant-admin01-{end}"), "ai_key_admin"),
            (format!("sk-ant-oat01-{end}"), "ai_key_login"),
            (format!("sk-ant-sid01-{end}"), "ai_key_login"),
            (format!("sk-proj-{end}"), "ai_key_format"),
            ("sk-ant-short".into(), "ai_key_format"),
            (format!("sk-ant-api03 {end}"), "ai_key_format"),
            (format!("sk-ant-api03-{end}\r\nx: y"), "ai_key_format"),
            (String::new(), "ai_key_format"),
        ] {
            assert_eq!(check_key(&key).unwrap_err(), code, "{key}");
        }
    }

    #[test]
    fn costs_are_rounded_up_and_never_too_low() {
        let haiku = Known::find("claude-haiku-5-5").unwrap();
        assert_eq!(haiku.cost(100_000, 0, false), 10_000); // $0.10 a million
        assert_eq!(haiku.cost(100_001, 0, false), 50_001); // a long prompt costs more
        assert_eq!(haiku.cost(20_000, 600, false), 2_300);
        assert_eq!(haiku.cost(1, 0, false), 1);
        assert_eq!(MODELS[1].cost(20_000, 600, false), 46_000);
        assert_eq!(MODELS[2].cost(20_000, 600, false), 92_000);
        assert!(haiku.cost(20_000, 600, true) >= 2_530);
        let ask = Ask {
            model: haiku.id.into(),
            instructions: "é".repeat(100),
            turns: vec![Turn {
                person: true,
                text: "a".repeat(9_800),
            }],
            max_tokens: 2000,
        };
        assert!(haiku.most(&ask) >= haiku.cost(10_000 + 1000, 2000, true));
    }

    #[test]
    fn what_went_wrong_is_told_apart() {
        let none = Value::Null;
        let e = |kind: &str, message: &str, code: &Value| {
            json!({ "type": "error", "error": {
                "type": kind, "message": message, "details": { "error_code": code }
            } })
        };
        let bad = "invalid_request_error";
        for (status, body, code) in [
            (
                401,
                e("authentication_error", "x", &none),
                "org_key_refused",
            ),
            (
                400,
                e(
                    bad,
                    "Your credit balance is too low to access the Anthropic API.",
                    &none,
                ),
                "org_billing",
            ),
            (402, e("billing_error", "x", &none), "org_billing"),
            (
                400,
                e(
                    bad,
                    "You have reached your specified API usage limits.",
                    &none,
                ),
                "org_spend_limit",
            ),
            (
                400,
                e(
                    bad,
                    "You have reached your specified workspace API usage limits.",
                    &none,
                ),
                "org_spend_limit",
            ),
            (
                429,
                e(
                    "rate_limit_error",
                    "x",
                    &json!("enforced_spend_limit_reached"),
                ),
                "org_spend_limit",
            ),
            (429, e("rate_limit_error", "x", &none), "org_rate_limited"),
            (
                404,
                e("not_found_error", "model: x", &none),
                "org_model_unavailable",
            ),
            (529, e("overloaded_error", "x", &none), "org_overloaded"),
            (0, e("overloaded_error", "x", &none), "org_overloaded"),
            (429, Value::Null, "org_rate_limited"),
            (500, Value::Null, "org_provider_error"),
            (
                400,
                e(bad, "max_tokens: too many", &none),
                "org_provider_error",
            ),
        ] {
            assert_eq!(stop_for(status, &body).code(), code, "{status} {body}");
        }
    }

    #[test]
    fn both_sides_take_turns_in_what_is_sent() {
        let turn = |person, text: &str| Turn {
            person,
            text: text.into(),
        };
        let body: Value = serde_json::from_str(&Claude::body(&Ask {
            model: "m".into(),
            instructions: "i".into(),
            turns: vec![
                turn(true, "data"),
                turn(true, "one"),
                turn(false, "two"),
                turn(true, "three"),
            ],
            max_tokens: 700,
        }))
        .unwrap();
        let sent = body["messages"].as_array().unwrap();
        let roles: Vec<&str> = sent.iter().map(|m| m["role"].as_str().unwrap()).collect();
        assert_eq!(roles, ["user", "assistant", "user"]);
        assert_eq!(sent[0]["content"][1]["text"], "one");
        assert_eq!(body["max_tokens"], 700);
        // Nothing that could act, and nothing about who asks.
        for k in [
            "tools",
            "metadata",
            "mcp_servers",
            "container",
            "temperature",
        ] {
            assert!(body.get(k).is_none(), "{k}");
        }
    }

    #[test]
    fn only_a_stand_in_on_this_computer_replaces_anthropic() {
        assert!(ClaudeService::stand_in("http://127.0.0.1:4011").is_some_and(|s| s.stand_in));
        for bad in [
            "https://api.example.com",
            "http://localhost:1",
            "http://127.0.0.1:80/x",
        ] {
            assert!(ClaudeService::stand_in(bad).is_none(), "{bad}");
        }
    }
}
