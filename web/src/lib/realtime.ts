// Live updates (ADR-0020): one WebSocket per tab, shared by the notification
// bell (the person's own topic) and the open board. Events only say what
// changed; listeners refetch through the normal API. Reconnects with backoff and
// tells listeners to reload after any gap. A silent network loss is detected by
// a heartbeat (no message for 65 s closes the socket); going offline closes it
// at once and coming back online reconnects immediately. The connection state is
// mirrored on <html data-live="connecting|live|offline"> for tests and support.

const PING_MS = 25_000;
const STALE_MS = 65_000;

export interface RealtimeMessage {
  type: "hello" | "event" | "subscribed" | "error" | "revoked" | "resync" | "pong" | "reconnected" | "signed_out";
  kind?: string;
  board_id?: string | null;
  card_id?: string | null;
  workspace_id?: string | null;
  client?: string | null;
  seq?: number;
  code?: string;
}

type Listener = (m: RealtimeMessage) => void;

class Realtime {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private board: { workspace_id: string; board_id: string } | null = null;
  private retry = 0;
  private timer: number | undefined;
  private started = false;
  private everOpened = false;
  private heartbeat: number | undefined;
  private lastMessage = 0;

  start() {
    if (this.started || typeof WebSocket === "undefined") return;
    this.started = true;
    window.addEventListener("offline", this.onOffline);
    window.addEventListener("online", this.onOnline);
    this.connect();
  }

  stop() {
    this.started = false;
    window.removeEventListener("offline", this.onOffline);
    window.removeEventListener("online", this.onOnline);
    window.clearTimeout(this.timer);
    window.clearInterval(this.heartbeat);
    this.ws?.close();
    this.ws = null;
  }

  private setState(state: "connecting" | "live" | "offline") {
    document.documentElement.dataset.live = state;
  }

  private onOffline = () => {
    // The socket can't deliver anything now; close it so the gap is noticed.
    this.ws?.close();
    this.setState("offline");
  };

  private onOnline = () => {
    if (!this.started || this.ws) return;
    this.retry = 0;
    window.clearTimeout(this.timer);
    this.connect();
  };

  private connect() {
    if (!this.started) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      // Wait for the "online" event instead of retrying blindly.
      this.setState("offline");
      return;
    }
    this.setState("connecting");
    const url = new URL("api/ws", document.baseURI);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.schedule();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.lastMessage = Date.now();
      this.setState("live");
      if (this.board) this.send({ type: "subscribe", ...this.board });
      // After a gap, whatever changed meanwhile is reloaded.
      if (this.everOpened) this.emit({ type: "reconnected" });
      this.everOpened = true;
      window.clearInterval(this.heartbeat);
      this.heartbeat = window.setInterval(() => {
        if (Date.now() - this.lastMessage > STALE_MS) ws.close();
        else this.send({ type: "ping" });
      }, PING_MS);
    };
    ws.onmessage = (e) => {
      this.lastMessage = Date.now();
      try {
        const m = JSON.parse(String(e.data)) as RealtimeMessage;
        if (m.type === "signed_out") this.stop();
        this.emit(m);
      } catch {
        /* ignore malformed messages */
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      window.clearInterval(this.heartbeat);
      if (navigator.onLine === false) {
        this.setState("offline");
        return;
      }
      this.setState("connecting");
      this.schedule();
    };
  }

  private schedule() {
    if (!this.started) return;
    window.clearTimeout(this.timer);
    const delay = Math.min(30_000, 1000 * 2 ** this.retry) * (0.75 + Math.random() * 0.5);
    this.retry = Math.min(this.retry + 1, 5);
    this.timer = window.setTimeout(() => this.connect(), delay);
  }

  private send(m: object) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private emit(m: RealtimeMessage) {
    for (const l of this.listeners) l(m);
  }

  /** Follows one board (replacing any previous one). */
  watchBoard(workspace_id: string, board_id: string) {
    this.board = { workspace_id, board_id };
    this.start();
    this.send({ type: "subscribe", workspace_id, board_id });
  }

  unwatchBoard(board_id: string) {
    if (this.board?.board_id !== board_id) return;
    this.board = null;
    this.send({ type: "unsubscribe" });
  }

  on(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

export const realtime = new Realtime();
