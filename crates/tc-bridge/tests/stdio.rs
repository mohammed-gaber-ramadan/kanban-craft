//! The real program, started the way Claude Desktop starts it, against a small
//! stand-in for the server that can also misbehave. The real server and the
//! packed extension are tested together in web/e2e/claude-desktop.spec.ts.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

const TOKEN: &str = "kc_pat_for-tests-only";

struct Program {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: mpsc::Receiver<String>,
}

impl Program {
    fn start(url: &str, token: &str) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_kanban-craft-mcp"))
            .env("KANBAN_CRAFT_URL", url)
            .env("KANBAN_CRAFT_TOKEN", token)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let (tx, lines) = mpsc::channel();
        let out = BufReader::new(child.stdout.take().unwrap());
        std::thread::spawn(move || {
            out.lines()
                .map_while(Result::ok)
                .all(|l| tx.send(l).is_ok())
        });
        Self {
            stdin: child.stdin.take(),
            child,
            lines,
        }
    }

    fn say(&mut self, message: Value) {
        writeln!(self.stdin.as_mut().unwrap(), "{message}").unwrap();
    }

    fn hear(&self) -> Value {
        let line = self
            .lines
            .recv_timeout(Duration::from_secs(20))
            .expect("an answer");
        serde_json::from_str(&line).expect("only JSON on stdout")
    }

    fn ask(&mut self, id: u32, method: &str, params: Value) -> Value {
        self.say(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        let answer = self.hear();
        assert_eq!(answer["id"], id, "{answer}");
        answer
    }

    fn hello(&mut self) -> Value {
        let answer = self.ask(
            1,
            "initialize",
            json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "claude-ai", "version": "0.1.0" } }),
        );
        self.say(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }));
        answer
    }

    /// Ends as Claude Desktop does, by closing stdin; returns the log.
    fn end(mut self) -> String {
        drop(self.stdin.take());
        let status = self.child.wait().unwrap();
        assert!(status.success());
        assert!(self.lines.try_recv().is_err(), "nothing unasked for");
        let mut log = String::new();
        self.child
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut log)
            .unwrap();
        assert!(!log.contains(TOKEN), "the token is never logged");
        log
    }
}

#[derive(Clone, Default)]
struct Seen(Arc<Mutex<Vec<(String, Value)>>>);

impl Seen {
    fn all(&self) -> Vec<(String, Value)> {
        self.0.lock().unwrap().clone()
    }
}

/// Answers every request with what `answer` makes of it: status line and
/// headers, then the body; `None` hangs up without a word.
fn serve(listener: TcpListener, answer: fn(&Value) -> Option<(&'static str, String)>) -> Seen {
    let seen = Seen::default();
    let record = seen.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().map_while(Result::ok) {
            let record = record.clone();
            std::thread::spawn(move || one(stream, &record, answer));
        }
    });
    seen
}

fn one(mut stream: TcpStream, seen: &Seen, answer: fn(&Value) -> Option<(&'static str, String)>) {
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut head = String::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            return;
        }
        if line == "\r\n" {
            break;
        }
        head += &line.to_ascii_lowercase();
    }
    let length = head
        .lines()
        .find_map(|l| l.strip_prefix("content-length: "))
        .map_or(0, |n| n.trim().parse().unwrap());
    let mut body = vec![0; length];
    reader.read_exact(&mut body).unwrap();
    let message: Value = serde_json::from_slice(&body).unwrap();
    seen.0.lock().unwrap().push((head, message.clone()));
    if let Some((status, body)) = answer(&message) {
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }
}

/// A server that works.
fn good(m: &Value) -> Option<(&'static str, String)> {
    let result = match m["method"].as_str().unwrap() {
        "initialize" => json!({
            "protocolVersion": m["params"]["protocolVersion"],
            "capabilities": { "tools": { "listChanged": false } },
            "serverInfo": { "name": "kanban-craft", "version": "0" },
        }),
        "tools/list" => json!({ "tools": [{ "name": "list_boards" }, { "name": "create_cards" }] }),
        "tools/call" => {
            json!({ "content": [{ "type": "text", "text": m["params"].to_string() }], "isError": false })
        }
        "ping" => json!({}),
        other => panic!("unexpected {other}"),
    };
    let answer = json!({ "jsonrpc": "2.0", "id": m["id"], "result": result });
    // Written over several lines, which stdio doesn't allow.
    Some((
        "200 OK\r\nContent-Type: application/json",
        serde_json::to_string_pretty(&answer).unwrap(),
    ))
}

fn local() -> (TcpListener, String) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/mcp", listener.local_addr().unwrap());
    (listener, url)
}

fn text(answer: &Value) -> &str {
    answer["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or_else(|| panic!("{answer}"))
}

#[test]
fn messages_and_answers_pass_through_unchanged() {
    let (listener, url) = local();
    let seen = serve(listener, good);
    let mut p = Program::start(&url, TOKEN);
    let hello = p.hello();
    assert_eq!(hello["result"]["protocolVersion"], "2025-06-18");
    // The bridge can announce a changed list, whatever the server says.
    assert_eq!(
        hello["result"]["capabilities"]["tools"]["listChanged"],
        true
    );
    let tools = p.ask(2, "tools/list", json!({}));
    assert_eq!(tools["result"]["tools"][1]["name"], "create_cards");
    let params = json!({ "name": "create_cards", "arguments": { "title": "Zażółć \"gęślą\" 🎉\nline two", "n": 1.5 } });
    let made = p.ask(3, "tools/call", params.clone());
    assert_eq!(serde_json::from_str::<Value>(text(&made)).unwrap(), params);
    // Many at once: every one gets its own answer.
    for id in 10..40 {
        p.say(json!({ "jsonrpc": "2.0", "id": id, "method": "tools/call", "params": { "name": "n", "arguments": { "id": id } } }));
    }
    for _ in 10..40 {
        let a = p.hear();
        assert!(text(&a).contains(&format!(":{}", a["id"])), "{a}");
    }
    p.end();

    let seen = seen.all();
    // The notification has no use for a server without sessions.
    assert_eq!(seen.len(), 33);
    for (head, _) in &seen {
        assert!(head.starts_with("post /mcp http/1.1"));
        assert!(head.contains(&format!("authorization: bearer {TOKEN}")));
        assert!(head.contains("user-agent: claude-ai/0.1.0 kanban-craft-extension/"));
    }
    assert!(!seen[0].0.contains("mcp-protocol-version"));
    assert!(seen[1].0.contains("mcp-protocol-version: 2025-06-18"));
}

#[test]
fn a_server_that_starts_later_is_found() {
    let (listener, url) = local();
    let address = listener.local_addr().unwrap();
    drop(listener);
    let mut p = Program::start(&url, TOKEN);
    let hello = p.hello();
    assert!(hello["result"]["instructions"]
        .as_str()
        .unwrap()
        .contains("isn't answering"));
    let tools = p.ask(2, "tools/list", json!({}));
    assert_eq!(tools["result"]["tools"].as_array().unwrap().len(), 1);
    let check = tools["result"]["tools"][0]["name"]
        .as_str()
        .unwrap()
        .to_owned();
    let answer = p.ask(3, "tools/call", json!({ "name": check, "arguments": {} }));
    assert_eq!(answer["result"]["isError"], true);
    assert!(text(&answer).contains("Start it") && text(&answer).contains("Nothing was changed"));
    // Alive meanwhile.
    assert_eq!(p.ask(4, "ping", json!({}))["result"], json!({}));

    serve(TcpListener::bind(address).unwrap(), good);
    // By itself, within the time between two attempts.
    assert_eq!(p.hear()["method"], "notifications/tools/list_changed");
    let tools = p.ask(5, "tools/list", json!({}));
    assert_eq!(tools["result"]["tools"].as_array().unwrap().len(), 2);
    p.end();
}

#[test]
fn asking_again_finds_the_server_at_once() {
    let (listener, url) = local();
    let address = listener.local_addr().unwrap();
    drop(listener);
    let mut p = Program::start(&url, TOKEN);
    p.hello();
    let tools = p.ask(2, "tools/list", json!({}));
    let check = tools["result"]["tools"][0]["name"].clone();
    serve(TcpListener::bind(address).unwrap(), good);
    p.say(json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": check, "arguments": {} } }));
    let (first, second) = (p.hear(), p.hear());
    assert!(text(&first).contains("get_connection_info"), "{first}");
    assert_eq!(second["method"], "notifications/tools/list_changed");
    p.end();
}

#[test]
fn a_token_that_is_not_accepted_is_explained_and_not_tried_again() {
    let (listener, url) = local();
    let seen = serve(listener, |_| {
        let e = json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32001, "message": "This access token isn't valid: it may be mistyped, revoked or expired." } });
        Some(("401 Unauthorized", e.to_string()))
    });
    let mut p = Program::start(&url, TOKEN);
    p.hello();
    let tools = p.ask(2, "tools/list", json!({}));
    let why = tools["result"]["tools"][0]["description"].as_str().unwrap();
    assert!(why.contains("revoked or expired") && why.contains("Settings, Plugins"));
    let answer = p.ask(
        3,
        "tools/call",
        json!({ "name": "list_boards", "arguments": {} }),
    );
    assert_eq!(answer["result"]["isError"], true);
    assert!(text(&answer).contains("revoked or expired"));
    // Wrong tokens count against a limit on the server, so no attempts behind the scenes.
    std::thread::sleep(Duration::from_secs(11));
    assert_eq!(seen.all().len(), 3);
    p.end();
}

#[test]
fn a_lost_change_is_never_repeated() {
    let (listener, url) = local();
    let seen = serve(listener, |m| {
        if m["method"] == "tools/call" {
            None
        } else {
            good(m)
        }
    });
    let mut p = Program::start(&url, TOKEN);
    p.hello();
    let answer = p.ask(
        2,
        "tools/call",
        json!({ "name": "create_cards", "arguments": {} }),
    );
    assert_eq!(answer["result"]["isError"], true);
    assert!(
        text(&answer).contains("may already have been saved"),
        "{answer}"
    );
    assert_eq!(seen.all().len(), 2);
    p.end();
}

#[test]
fn the_token_follows_no_redirect() {
    let (elsewhere, target) = local();
    let caught = serve(elsewhere, good);
    let (listener, url) = local();
    static TARGET: Mutex<String> = Mutex::new(String::new());
    *TARGET.lock().unwrap() = target;
    serve(listener, |_| {
        let status = format!(
            "307 Temporary Redirect\r\nLocation: {}",
            TARGET.lock().unwrap()
        );
        Some((Box::leak(status.into_boxed_str()), String::new()))
    });
    let mut p = Program::start(&url, TOKEN);
    p.hello();
    let answer = p.ask(
        2,
        "tools/call",
        json!({ "name": "list_boards", "arguments": {} }),
    );
    assert!(
        text(&answer).contains("isn't Kanban Craft's MCP address (HTTP 307)"),
        "{answer}"
    );
    assert!(caught.all().is_empty());
    p.end();
}

#[test]
fn settings_that_cannot_work_are_explained() {
    let mut p = Program::start("${user_config.server_url}", "");
    p.hello();
    let answer = p.ask(
        2,
        "tools/call",
        json!({ "name": "list_boards", "arguments": {} }),
    );
    assert!(text(&answer).contains("No access token is set"));
    p.end();

    let mut p = Program::start("ftp://files.example", TOKEN);
    p.hello();
    let answer = p.ask(
        2,
        "tools/call",
        json!({ "name": "list_boards", "arguments": {} }),
    );
    assert!(text(&answer).contains("must start with http"));
    // Not JSON, and a method that needs the server.
    writeln!(p.stdin.as_mut().unwrap(), "what?").unwrap();
    assert_eq!(p.hear()["error"]["code"], -32700);
    assert_eq!(
        p.ask(3, "resources/list", json!({}))["error"]["code"],
        -32000
    );
    p.end();
}
