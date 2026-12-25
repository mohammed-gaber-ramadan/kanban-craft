//! Kanban Craft for Claude Desktop (ADR-0030).
//!
//! Claude Desktop starts local MCP servers as programs and talks to them over
//! stdin and stdout, one JSON message per line. This program passes those
//! messages on to a Kanban Craft server's MCP address (`POST /mcp`) and the
//! answers back. It knows no tools, no permissions and no database: all of that
//! stays in the server, which checks the access token on every call.
//!
//! Settings come from the environment, where Claude Desktop puts what was
//! entered in the extension's settings: `KANBAN_CRAFT_URL` and
//! `KANBAN_CRAFT_TOKEN`. The token is never written anywhere. stdout carries
//! protocol messages only; notes for the log go to stderr, without the token and
//! without what people wrote.

mod bridge;
mod config;
mod upstream;

use bridge::{Bridge, Out};
use std::io::{self, BufRead, IsTerminal, Write};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

/// Requests passed on at the same time.
const AT_ONCE: usize = 8;
/// How often a server that didn't answer is tried again.
const RETRY: Duration = Duration::from_secs(10);

struct Stdout;

impl Out for Stdout {
    fn send(&self, line: &str) {
        let mut out = io::stdout().lock();
        // The client has gone: there is nobody left to tell.
        let _ = writeln!(out, "{line}").and_then(|()| out.flush());
    }
}

fn main() {
    if std::env::args().any(|a| a == "--version") {
        println!("kanban-craft-mcp {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    if io::stdin().is_terminal() {
        eprintln!(
            "This program is part of the Kanban Craft extension for Claude Desktop, which starts it by itself.\n\
             To install the extension, open kanban-craft.mcpb with Claude Desktop."
        );
        return;
    }
    let config = config::Config::from_env();
    match &config.url {
        Ok(url) => eprintln!(
            "Kanban Craft bridge {}: {url}{}",
            env!("CARGO_PKG_VERSION"),
            if config::unprotected(url) {
                " (not encrypted: use this address only on a network you trust)"
            } else {
                ""
            }
        ),
        Err(problem) => eprintln!("Kanban Craft bridge: {problem}"),
    }
    let bridge = Arc::new(Bridge::new(config, Stdout));

    let watcher = bridge.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(RETRY);
        watcher.look_again();
    });

    let running = Arc::new((Mutex::new(0usize), Condvar::new()));
    let mut input = io::stdin().lock();
    let mut line = Vec::new();
    loop {
        line.clear();
        match input.read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let text = String::from_utf8_lossy(&line).trim().to_owned();
        if text.is_empty() {
            continue;
        }
        // The first message decides the protocol version of the ones after it.
        if bridge.is_first(&text) {
            bridge.handle(&text);
            continue;
        }
        let (count, freed) = &*running;
        let mut n = count.lock().unwrap();
        while *n >= AT_ONCE {
            n = freed.wait(n).unwrap();
        }
        *n += 1;
        drop(n);
        let (bridge, running) = (bridge.clone(), running.clone());
        std::thread::spawn(move || {
            bridge.handle(&text);
            *running.0.lock().unwrap() -= 1;
            running.1.notify_all();
        });
    }
    // Claude Desktop closed the connection: finish what is under way.
    let (count, freed) = &*running;
    let _ = freed.wait_timeout_while(count.lock().unwrap(), Duration::from_secs(20), |n| *n > 0);
}
