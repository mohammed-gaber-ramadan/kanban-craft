//! Real-time collaboration (FR-COL-01, ADR-0020): a WebSocket per browser tab.
//!
//! * The socket is opened by a signed-in user (session cookie) from an allowed
//!   origin; it is then subscribed to that user's own topic (notifications).
//! * The tab subscribes to one board at a time. Access is checked like a board
//!   load (membership, private-board visibility); the workspace topic of that
//!   board is subscribed too, for membership changes.
//! * Events say *what changed* (board, list, card ids and a kind) — never any
//!   content. Clients refetch through the normal, permission-checked API, so an
//!   event can't reveal anything the receiver may not read.
//! * After every successful write under `/workspaces/{ws}/boards/{board}/…` the
//!   [`publish_writes`] middleware announces the change; handlers add events for
//!   other boards (cross-board moves), access changes and notifications.
//! * When access may have changed (kind `access`), each subscriber re-checks its
//!   own access and is unsubscribed (`revoked`) if it was lost.
//! * Events carry a global sequence number. A slow client that falls behind gets
//!   `resync` and reloads; a reconnecting client always reloads.

use crate::session::{Agent, AtBrowser};
use crate::{ApiError, AppState};
use axum::extract::ws::{Message, Utf8Bytes, WebSocket, WebSocketUpgrade};
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tc_core::permissions::{can_board, BoardAction, BoardRole, BoardVisibility};
use tokio::sync::{broadcast, watch};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Topic {
    Board(Uuid),
    Workspace(Uuid),
    User(Uuid),
}

/// Header the web app sends on every request: a random id per browser tab, so a
/// tab can ignore the events caused by its own (already applied) changes.
pub const CLIENT_HEADER: &str = "x-tc-client";

pub struct Hub {
    topics: Mutex<HashMap<Topic, broadcast::Sender<Utf8Bytes>>>,
    seq: AtomicU64,
    shutdown: watch::Sender<bool>,
}

impl Default for Hub {
    fn default() -> Self {
        Self {
            topics: Mutex::new(HashMap::new()),
            seq: AtomicU64::new(0),
            shutdown: watch::channel(false).0,
        }
    }
}

impl Hub {
    pub fn subscribe(&self, topic: Topic) -> broadcast::Receiver<Utf8Bytes> {
        let mut topics = self.topics.lock().expect("hub lock");
        topics
            .entry(topic)
            .or_insert_with(|| broadcast::channel(256).0)
            .subscribe()
    }

    /// Drops topics nobody listens to any more.
    fn prune(&self) {
        let mut topics = self.topics.lock().expect("hub lock");
        topics.retain(|_, tx| tx.receiver_count() > 0);
    }

    /// Sends an event to everyone subscribed to `topic` (no-op otherwise).
    pub fn publish(&self, topic: Topic, mut event: Value) {
        let topics = self.topics.lock().expect("hub lock");
        let Some(tx) = topics.get(&topic) else { return };
        event["type"] = json!("event");
        event["seq"] = json!(self.seq.fetch_add(1, Ordering::Relaxed) + 1);
        let _ = tx.send(Utf8Bytes::from(event.to_string()));
    }

    pub fn board(&self, board_id: Uuid, kind: &str, card_id: Option<Uuid>, client: Option<&str>) {
        self.publish(
            Topic::Board(board_id),
            json!({ "kind": kind, "board_id": board_id, "card_id": card_id, "client": client }),
        );
    }

    /// Membership or visibility may have changed in a workspace.
    pub fn access(&self, workspace_id: Uuid, board_id: Option<Uuid>) {
        let event = json!({ "kind": "access", "workspace_id": workspace_id, "board_id": board_id });
        match board_id {
            Some(b) => self.publish(Topic::Board(b), event),
            None => self.publish(Topic::Workspace(workspace_id), event),
        }
    }

    /// Tells people they have new notifications.
    pub fn notify(&self, users: &[Uuid]) {
        for u in users {
            self.publish(Topic::User(*u), json!({ "kind": "notification" }));
        }
    }

    /// One or more of a person's sessions ended: each of their sockets asks
    /// whether its own is still good, and closes if not.
    pub fn check_sessions(&self, user: Uuid) {
        self.publish(Topic::User(user), json!({ "kind": "session" }));
    }

    /// Closes every socket (server shutdown).
    pub fn close(&self) {
        let _ = self.shutdown.send(true);
    }

    pub fn topic_count(&self) -> usize {
        self.topics.lock().expect("hub lock").len()
    }
}

/// The client id of a request, if it is well-formed.
pub fn client_id(headers: &HeaderMap) -> Option<String> {
    headers
        .get(CLIENT_HEADER)
        .and_then(|v| v.to_str().ok())
        .filter(|s| {
            s.len() <= 64
                && !s.is_empty()
                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        .map(str::to_owned)
}

/// Announces successful writes to `/workspaces/{ws}/boards/{board}/…` on that
/// board's topic (after the handler committed).
pub async fn publish_writes(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let write = !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    let path = req.uri().path().to_owned();
    let client = client_id(req.headers());
    // An AI client's tool makes many small changes: it announces them itself,
    // together, when it is done.
    let agent = req.extensions().get::<Agent>().cloned();
    let res = next.run(req).await;
    if write && res.status().is_success() {
        if let Some((board, rest)) = board_path(&path) {
            let parts: Vec<&str> = rest.split('/').filter(|s| !s.is_empty()).collect();
            let (kind, card) = match parts.first().copied() {
                None | Some("archive") | Some("restore") => ("board", None),
                // Personal settings: nothing changes for anyone else.
                Some("favorite") | Some("filters") | Some("agent") => return res,
                // Looking at a file changes nothing.
                Some("card-imports") if parts.len() > 1 => return res,
                Some("members") => ("access", None),
                Some("labels") => ("labels", None),
                // A new card: POST lists/{list}/cards.
                Some("lists") if parts.get(2) == Some(&"cards") => ("card", None),
                Some("lists") => ("lists", None),
                Some("cards") => ("card", parts.get(1).and_then(|c| c.parse().ok())),
                Some(_) => ("board", None),
            };
            if let Some(agent) = agent.filter(|_| kind != "access") {
                agent.touch(board, card);
            } else if kind == "access" {
                state.hub.publish(
                    Topic::Board(board),
                    json!({ "kind": "access", "board_id": board }),
                );
            } else {
                state.hub.board(board, kind, card, client.as_deref());
            }
        } else if let Some(ws) = workspace_member_path(&path) {
            state.hub.access(ws, None);
        }
    }
    res
}

/// `(board id, remaining path)` for `…/workspaces/{ws}/boards/{board}/rest`.
fn board_path(path: &str) -> Option<(Uuid, &str)> {
    let i = path.find("/boards/")?;
    if !path[..i].contains("/workspaces/") && !path.starts_with("workspaces/") {
        return None;
    }
    let after = &path[i + "/boards/".len()..];
    let (id, rest) = after.split_once('/').unwrap_or((after, ""));
    Some((id.parse().ok()?, rest))
}

/// The workspace of a membership change (`/workspaces/{ws}/members…` or transfer).
fn workspace_member_path(path: &str) -> Option<Uuid> {
    let i = path.find("/workspaces/")?;
    let after = &path[i + "/workspaces/".len()..];
    let (id, rest) = after.split_once('/')?;
    if rest.starts_with("members")
        || rest.starts_with("transfer-ownership")
        || rest == "archive"
        || rest == "restore"
    {
        id.parse().ok()
    } else {
        None
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMessage {
    Subscribe { workspace_id: Uuid, board_id: Uuid },
    Unsubscribe,
    Ping,
}

/// `GET /api/ws`: upgrades to a WebSocket for the signed-in user.
pub async fn connect(
    State(state): State<AppState>,
    AtBrowser {
        user,
        session: session_id,
    }: AtBrowser,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    // Cross-site WebSocket hijacking: only our own pages may connect.
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    if !origin.is_some_and(|o| state.settings.allowed_origins.iter().any(|a| a == o)) {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "origin_rejected"));
    }
    Ok(ws
        .max_message_size(4 * 1024)
        .max_frame_size(4 * 1024)
        .on_upgrade(move |socket| session(socket, state, user.id, session_id))
        .into_response())
}

/// Whether the user may see the board (same rules as a board load).
async fn can_view(state: &AppState, user: Uuid, ws_id: Uuid, board_id: Uuid) -> bool {
    let Ok(mut ws) = state.db.begin_workspace(user, ws_id).await else {
        return false;
    };
    let Ok(board) = ws.board(board_id).await else {
        return false;
    };
    let ok = can_board(
        ws.role,
        board.visibility == BoardVisibility::Private.as_str(),
        board.board_role.as_deref().and_then(BoardRole::parse),
        BoardAction::View,
    );
    let _ = ws.commit().await;
    ok
}

async fn next_event(
    rx: &mut Option<broadcast::Receiver<Utf8Bytes>>,
) -> Result<Utf8Bytes, broadcast::error::RecvError> {
    match rx {
        Some(r) => r.recv().await,
        None => std::future::pending().await,
    }
}

async fn send(socket: &mut WebSocket, v: Value) -> bool {
    socket
        .send(Message::Text(Utf8Bytes::from(v.to_string())))
        .await
        .is_ok()
}

/// Whether the session a socket was opened with still stands. While the
/// database can't be asked, the socket stays.
async fn signed_in(state: &AppState, session_id: Uuid) -> bool {
    state.db.session_alive(session_id).await.unwrap_or(true)
}

async fn session(mut socket: WebSocket, state: AppState, user: Uuid, session_id: Uuid) {
    let hub = state.hub.clone();
    let mut mine = Some(hub.subscribe(Topic::User(user)));
    let mut board_rx: Option<broadcast::Receiver<Utf8Bytes>> = None;
    let mut ws_rx: Option<broadcast::Receiver<Utf8Bytes>> = None;
    let mut current: Option<(Uuid, Uuid)> = None;
    let mut shutdown = hub.shutdown.subscribe();
    let mut heartbeat = tokio::time::interval(Duration::from_secs(25));
    let mut last_seen = Instant::now();
    if !send(&mut socket, json!({ "type": "hello" })).await {
        return;
    }
    loop {
        tokio::select! {
            _ = shutdown.changed() => break,
            _ = heartbeat.tick() => {
                if last_seen.elapsed() > Duration::from_secs(70) { break; }
                // Also when it ran out by itself.
                if !signed_in(&state, session_id).await {
                    let _ = send(&mut socket, json!({ "type": "signed_out" })).await;
                    break;
                }
                if socket.send(Message::Ping(Default::default())).await.is_err() { break; }
            }
            msg = socket.recv() => {
                let Some(Ok(msg)) = msg else { break };
                last_seen = Instant::now();
                let Message::Text(text) = msg else { continue };
                match serde_json::from_str::<ClientMessage>(text.as_str()) {
                    Ok(ClientMessage::Subscribe { workspace_id, board_id }) => {
                        board_rx = None;
                        ws_rx = None;
                        current = None;
                        if can_view(&state, user, workspace_id, board_id).await {
                            board_rx = Some(hub.subscribe(Topic::Board(board_id)));
                            ws_rx = Some(hub.subscribe(Topic::Workspace(workspace_id)));
                            current = Some((workspace_id, board_id));
                            if !send(&mut socket, json!({ "type": "subscribed", "board_id": board_id })).await { break; }
                        } else if !send(&mut socket, json!({ "type": "error", "code": "not_found", "board_id": board_id })).await {
                            break;
                        }
                        hub.prune();
                    }
                    Ok(ClientMessage::Unsubscribe) => {
                        board_rx = None;
                        ws_rx = None;
                        current = None;
                        hub.prune();
                    }
                    Ok(ClientMessage::Ping) => {
                        if !send(&mut socket, json!({ "type": "pong" })).await { break; }
                    }
                    Err(_) => {
                        if !send(&mut socket, json!({ "type": "error", "code": "bad_message" })).await { break; }
                    }
                }
            }
            ev = next_event(&mut board_rx) => {
                if !forward(&mut socket, ev, &state, user, &mut current, &mut board_rx, &mut ws_rx).await { break; }
            }
            ev = next_event(&mut ws_rx) => {
                if !forward(&mut socket, ev, &state, user, &mut current, &mut board_rx, &mut ws_rx).await { break; }
            }
            ev = next_event(&mut mine) => {
                if ev.as_ref().is_ok_and(|t| t.as_str().contains("\"kind\":\"session\"")) {
                    if signed_in(&state, session_id).await { continue; }
                    let _ = send(&mut socket, json!({ "type": "signed_out" })).await;
                    break;
                }
                let ok = match ev {
                    Ok(text) => socket.send(Message::Text(text)).await.is_ok(),
                    Err(broadcast::error::RecvError::Lagged(_)) => send(&mut socket, json!({ "type": "event", "kind": "notification" })).await,
                    Err(broadcast::error::RecvError::Closed) => true,
                };
                if !ok { break; }
            }
        }
    }
    drop((mine, board_rx, ws_rx));
    hub.prune();
}

/// Forwards a board or workspace event; on `access` events re-checks access.
async fn forward(
    socket: &mut WebSocket,
    ev: Result<Utf8Bytes, broadcast::error::RecvError>,
    state: &AppState,
    user: Uuid,
    current: &mut Option<(Uuid, Uuid)>,
    board_rx: &mut Option<broadcast::Receiver<Utf8Bytes>>,
    ws_rx: &mut Option<broadcast::Receiver<Utf8Bytes>>,
) -> bool {
    let text = match ev {
        Ok(t) => t,
        Err(broadcast::error::RecvError::Lagged(_)) => {
            return send(socket, json!({ "type": "resync" })).await
        }
        Err(broadcast::error::RecvError::Closed) => {
            *board_rx = None;
            *ws_rx = None;
            return true;
        }
    };
    if text.as_str().contains("\"kind\":\"access\"") {
        if let Some((ws_id, board_id)) = *current {
            if !can_view(state, user, ws_id, board_id).await {
                *board_rx = None;
                *ws_rx = None;
                *current = None;
                return send(socket, json!({ "type": "revoked", "board_id": board_id })).await;
            }
        }
    }
    socket.send(Message::Text(text)).await.is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn board_paths() {
        let b = Uuid::now_v7();
        let w = Uuid::now_v7();
        assert_eq!(
            board_path(&format!("/workspaces/{w}/boards/{b}/cards/x")).map(|x| x.0),
            Some(b)
        );
        assert_eq!(
            board_path(&format!("/workspaces/{w}/boards/{b}")).map(|x| x.1),
            Some("")
        );
        assert_eq!(board_path(&format!("/workspaces/{w}/boards")), None);
        assert_eq!(
            workspace_member_path(&format!("/workspaces/{w}/members/{b}")),
            Some(w)
        );
        assert_eq!(
            workspace_member_path(&format!("/workspaces/{w}/boards/{b}")),
            None
        );
    }

    #[test]
    fn client_ids() {
        let mut h = HeaderMap::new();
        h.insert(CLIENT_HEADER, "abc-123".parse().unwrap());
        assert_eq!(client_id(&h).as_deref(), Some("abc-123"));
        h.insert(CLIENT_HEADER, "bad id!".parse().unwrap());
        assert_eq!(client_id(&h), None);
    }

    #[tokio::test]
    async fn publish_reaches_subscribers_only() {
        let hub = Hub::default();
        let b = Uuid::now_v7();
        let mut rx = hub.subscribe(Topic::Board(b));
        hub.board(Uuid::now_v7(), "card", None, None);
        hub.board(b, "card", None, Some("tab-1"));
        let got = rx.recv().await.unwrap();
        assert!(got.as_str().contains("\"client\":\"tab-1\""));
        assert!(got.as_str().contains("\"seq\":"));
        drop(rx);
        hub.prune();
        assert_eq!(hub.topic_count(), 0);
    }
}
