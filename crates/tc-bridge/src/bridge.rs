//! The protocol side: which messages go to the server, and what Claude Desktop
//! is told while the server can't be used.
//!
//! A server that isn't running mustn't look like a broken extension. So signing
//! on always succeeds; without a server the list of tools has one entry that
//! explains what is wrong, and as soon as the server answers, Claude Desktop is
//! told to fetch the real list.

use crate::config::Config;
use crate::upstream::{Kind, Problem, Upstream};
use serde_json::{json, Value};
use std::sync::Mutex;

/// Revisions of the protocol the server speaks, newest first (`tc-http`, `mcp`).
const VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
/// The one tool there is while the server can't be used.
const CHECK_TOOL: &str = "check_kanban_craft_connection";

pub trait Out: Send + Sync {
    fn send(&self, line: &str);
}

#[derive(Default)]
struct State {
    version: Option<String>,
    client: String,
    /// The last list of tools was the stand-in one, for this reason.
    away: Option<Problem>,
}

pub struct Bridge<O: Out> {
    upstream: Upstream,
    state: Mutex<State>,
    out: O,
}

impl<O: Out> Bridge<O> {
    pub fn new(config: Config, out: O) -> Self {
        Self {
            upstream: Upstream::new(config),
            state: Mutex::new(State {
                client: user_agent(None),
                ..State::default()
            }),
            out,
        }
    }

    pub fn is_first(&self, line: &str) -> bool {
        line.contains("\"initialize\"")
            && serde_json::from_str::<Value>(line).is_ok_and(|m| m["method"] == "initialize")
    }

    /// Handles one line from the client.
    pub fn handle(&self, line: &str) {
        let message = match serde_json::from_str::<Value>(line) {
            Ok(m) => m,
            Err(_) => {
                return self.reply(json!({
                    "jsonrpc": "2.0", "id": null,
                    "error": { "code": -32700, "message": "The message isn't valid JSON." },
                }))
            }
        };
        if let Value::Array(batch) = &message {
            // Allowed by the older revisions; the server answers them as one.
            match self.post(line) {
                Ok(Some(answer)) => self.pass_on(&answer),
                Ok(None) => {}
                Err(problem) => {
                    let answers: Vec<Value> = batch
                        .iter()
                        .filter(|m| is_request(m))
                        .map(|m| failure(m, &problem))
                        .collect();
                    if !answers.is_empty() {
                        self.reply(Value::Array(answers));
                    }
                }
            }
            return;
        }
        // Notifications and answers: the server keeps no sessions, so there is
        // nothing it would do with them.
        if !is_request(&message) {
            return;
        }
        match message["method"].as_str().unwrap_or("") {
            "initialize" => self.initialize(line, &message),
            // About this program, not about the server.
            "ping" => self.reply(result(&message, json!({}))),
            "tools/list" => match self.answer(line) {
                Ok(answer) => {
                    self.state.lock().unwrap().away = None;
                    self.pass_on(&answer);
                }
                Err(problem) => {
                    eprintln!("Kanban Craft bridge: {}", problem.text);
                    let tools = json!({ "tools": [check_tool(&problem)] });
                    self.state.lock().unwrap().away = Some(problem);
                    self.reply(result(&message, tools));
                }
            },
            "tools/call" if message["params"]["name"] == CHECK_TOOL => self.check(&message),
            _ => match self.answer(line) {
                Ok(answer) => self.pass_on(&answer),
                Err(problem) => {
                    eprintln!("Kanban Craft bridge: {}", problem.text);
                    self.reply(failure(&message, &problem));
                }
            },
        }
    }

    /// Tries a server that couldn't be used again; tells the client when it is back.
    pub fn look_again(&self) {
        let waiting = self
            .state
            .lock()
            .unwrap()
            .away
            .as_ref()
            .is_some_and(Problem::may_pass);
        if waiting
            && self
                .post(r#"{"jsonrpc":"2.0","id":0,"method":"ping"}"#)
                .is_ok()
        {
            self.back();
        }
    }

    fn back(&self) {
        if self.state.lock().unwrap().away.take().is_some() {
            eprintln!("Kanban Craft bridge: the server answers now.");
            self.reply(json!({ "jsonrpc": "2.0", "method": "notifications/tools/list_changed" }));
        }
    }

    fn initialize(&self, line: &str, message: &Value) {
        let params = &message["params"];
        {
            let mut state = self.state.lock().unwrap();
            state.client = user_agent(Some(&params["clientInfo"]));
            state.version = None;
        }
        let answer = self
            .answer(line)
            .and_then(|a| serde_json::from_str::<Value>(&a).map_err(|_| unexpected()));
        let answer = match answer {
            Ok(mut answer) => {
                if answer["result"]["capabilities"]["tools"].is_object() {
                    answer["result"]["capabilities"]["tools"]["listChanged"] = json!(true);
                }
                answer
            }
            Err(problem) => {
                eprintln!("Kanban Craft bridge: {}", problem.text);
                let asked = params["protocolVersion"].as_str().unwrap_or("");
                let version = VERSIONS
                    .iter()
                    .find(|v| **v == asked)
                    .unwrap_or(&VERSIONS[0]);
                result(
                    message,
                    json!({
                        "protocolVersion": version,
                        "capabilities": { "tools": { "listChanged": true } },
                        "serverInfo": { "name": "kanban-craft", "title": "Kanban Craft", "version": env!("CARGO_PKG_VERSION") },
                        "instructions": format!(
                            "Kanban Craft can't be used at the moment. {} Its tools appear by themselves once the server answers.",
                            problem.text
                        ),
                    }),
                )
            }
        };
        self.state.lock().unwrap().version = answer["result"]["protocolVersion"]
            .as_str()
            .map(str::to_owned);
        self.reply(answer);
    }

    /// The stand-in tool: is the server back?
    fn check(&self, message: &Value) {
        let call = r#"{"jsonrpc":"2.0","id":0,"method":"tools/call","params":{"name":"get_connection_info","arguments":{}}}"#;
        match self
            .answer(call)
            .and_then(|a| serde_json::from_str::<Value>(&a).map_err(|_| unexpected()))
        {
            Ok(answer) => {
                self.reply(result(message, answer["result"].clone()));
                self.back();
            }
            Err(problem) => self.reply(failure(message, &problem)),
        }
    }

    fn post(&self, line: &str) -> Result<Option<String>, Problem> {
        let (version, client) = {
            let state = self.state.lock().unwrap();
            (state.version.clone(), state.client.clone())
        };
        self.upstream.post(line, version.as_deref(), &client)
    }

    /// Posts a request, which must have an answer.
    fn answer(&self, line: &str) -> Result<String, Problem> {
        self.post(line)?.ok_or_else(unexpected)
    }

    /// The server's answer as it is, on one line (line breaks can only stand
    /// between values: inside texts they are written as \n).
    fn pass_on(&self, answer: &str) {
        self.out.send(&answer.replace(['\n', '\r'], " "));
    }

    fn reply(&self, answer: Value) {
        self.out.send(&answer.to_string());
    }
}

fn unexpected() -> Problem {
    Problem {
        kind: Kind::Refused,
        text: "The server gave an answer that can't be read.".into(),
    }
}

fn is_request(message: &Value) -> bool {
    message["method"].is_string() && message.get("id").is_some_and(|id| !id.is_null())
}

fn result(message: &Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": message["id"], "result": result })
}

/// A problem as the answer to a request. For a tool it is a result, which
/// Claude reads and explains; a protocol error would only show as "failed".
fn failure(message: &Value, problem: &Problem) -> Value {
    if message["method"] == "tools/call" {
        return result(
            message,
            json!({ "content": [{ "type": "text", "text": problem.text }], "isError": true }),
        );
    }
    json!({ "jsonrpc": "2.0", "id": message["id"], "error": { "code": -32000, "message": problem.text } })
}

fn check_tool(problem: &Problem) -> Value {
    json!({
        "name": CHECK_TOOL,
        "title": "Check the connection to Kanban Craft",
        "description": format!(
            "Kanban Craft's own tools aren't available: {} Call this to try again after the person has fixed it.",
            problem.text
        ),
        "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        "annotations": { "readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
    })
}

/// How the token list names this connection ("Last used … by claude-ai/0.1.0").
fn user_agent(client: Option<&Value>) -> String {
    let part = |v: &Value| -> String {
        v.as_str()
            .unwrap_or("")
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || "._-".contains(c) {
                    c
                } else {
                    '-'
                }
            })
            .take(40)
            .collect()
    };
    let me = concat!("kanban-craft-extension/", env!("CARGO_PKG_VERSION"));
    match client.map(|c| (part(&c["name"]), part(&c["version"]))) {
        Some((name, version)) if !name.is_empty() && !version.is_empty() => {
            format!("{name}/{version} {me}")
        }
        Some((name, _)) if !name.is_empty() => format!("{name} {me}"),
        _ => me.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clients_are_named_safely() {
        assert_eq!(
            user_agent(Some(&json!({ "name": "claude-ai", "version": "0.1.0" }))),
            concat!(
                "claude-ai/0.1.0 kanban-craft-extension/",
                env!("CARGO_PKG_VERSION")
            )
        );
        assert!(
            user_agent(Some(&json!({ "name": "a\r\nX: y", "version": 1 })))
                .starts_with("a--X--y kanban")
        );
        assert!(user_agent(Some(&json!(null))).starts_with("kanban-craft-extension/"));
    }

    #[test]
    fn only_requests_are_answered() {
        assert!(is_request(&json!({ "id": 0, "method": "ping" })));
        assert!(!is_request(
            &json!({ "method": "notifications/initialized" })
        ));
        assert!(!is_request(&json!({ "id": 1, "result": {} })));
    }
}
