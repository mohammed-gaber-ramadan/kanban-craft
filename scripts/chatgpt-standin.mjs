// A stand-in for OpenAI's side of the Secure MCP Tunnel, for tests on this
// computer only: it hands requests to the real `tunnel-client` program and
// signs in the way ChatGPT's documentation describes. It follows the published
// protocol (openai/tunnel-client, docs/protocol.md). It is not ChatGPT, and a
// passing run is no proof that ChatGPT itself connects.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";

export class Standin {
  /** Keys the "service" accepts, as in Platform → API keys. */
  keys = new Set();
  /** Refuse to talk at all, like a lost connection. */
  offline = false;
  polls = 0;
  #queue = [];
  #waiting = [];
  #answers = new Map();

  async listen(port = 0) {
    this.server = http.createServer((req, res) => this.#serve(req, res));
    await new Promise((ok) => this.server.listen(port, "127.0.0.1", ok));
    this.url = `http://127.0.0.1:${this.server.address().port}`;
    return this;
  }

  close() {
    this.server.closeAllConnections();
    this.server.close();
  }

  async #serve(req, res) {
    if (this.offline) return req.socket.destroy();
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    let text = "";
    for await (const chunk of req) text += chunk;
    if (!this.keys.has(req.headers.authorization?.replace("Bearer ", ""))) {
      return send(401, { error: { message: "Incorrect API key provided", type: "invalid_request_error", code: "invalid_api_key" } });
    }
    const path = req.url.split("?")[0];
    if (path.endsWith("/poll")) {
      this.polls += 1;
      if (this.#queue.length) return send(200, { commands: this.#queue.splice(0) });
      const waiter = (commands) => {
        clearTimeout(timer);
        if (commands) send(200, { commands });
        else {
          res.writeHead(204);
          res.end();
        }
      };
      const timer = setTimeout(() => {
        this.#waiting = this.#waiting.filter((w) => w !== waiter);
        waiter();
      }, 1500);
      req.on("close", () => (this.#waiting = this.#waiting.filter((w) => w !== waiter)));
      this.#waiting.push(waiter);
      return;
    }
    if (path.endsWith("/response")) {
      const answer = JSON.parse(text);
      this.#answers.get(answer.request_id)?.(answer);
      return send(200, { status: "ok" });
    }
    const id = path.split("/").pop();
    send(200, { id, name: "Kanban Craft test", description: "", organization_ids: ["org-test"], workspace_ids: ["ws-test"], tenant_ids: [] });
  }

  /** One command through the tunnel; the answer as the client posts it. */
  command(command_type, channel, jsonrpc, headers = {}, timeout = 20_000) {
    const request_id = randomUUID();
    const command = { request_id, shard_token: "test", command_type, channel, created_at: new Date().toISOString(), response_timeout: "20s", headers, jsonrpc };
    return new Promise((ok, no) => {
      const timer = setTimeout(() => {
        this.#answers.delete(request_id);
        no(new Error("no answer through the tunnel"));
      }, timeout);
      this.#answers.set(request_id, (a) => {
        // A notification comes first when a server streams; the answer follows.
        if (a.resp_type === "jsonrpc_notify") return;
        clearTimeout(timer);
        this.#answers.delete(request_id);
        ok(a);
      });
      const waiter = this.#waiting.shift();
      if (waiter) waiter([command]);
      else this.#queue.push(command);
    });
  }

  rpc(channel, method, params, token) {
    const headers = {
      Accept: ["application/json, text/event-stream"],
      "Content-Type": ["application/json"],
      "User-Agent": ["openai-mcp/1.0.0"],
      ...(token ? { Authorization: [`Bearer ${token}`] } : {}),
    };
    return this.command("jsonrpc", channel, { jsonrpc: "2.0", id: 1, method, params }, headers);
  }
}

/** What ChatGPT does with a server behind a tunnel, step by step. */
export class Client {
  redirect = "https://chatgpt.com/connector/oauth/standin";
  constructor(service) {
    this.service = service;
  }

  /** Finds the sign-in: refused, then the server's description, then who signs in. */
  async discover() {
    const refused = await this.service.rpc("main", "initialize", hello);
    const found = (await this.service.command("oauth_discovery", "main", {})).resp_json;
    // The service learns which addresses the tunnel opens, and calls them there.
    const list = await this.#inside("list_targets", {});
    this.targets = list.targets ?? [];
    const about = this.targets.find((t) => t.label.startsWith("oauth-auth-server-metadata"));
    const meta = about ? (await this.#fetch(about.label, "GET")).body : null;
    return { refused, resource: found.resource, meta };
  }

  /** The tunnel's own tools: they reach only the addresses found above. */
  async #inside(name, args) {
    if (!this.session) {
      const a = await this.service.rpc("harpoon", "initialize", hello);
      const h = a.resp_headers ?? {};
      this.session = (h["Mcp-Session-Id"] ?? h["mcp-session-id"])?.[0] ?? "";
      await this.service.command("jsonrpc", "harpoon", { jsonrpc: "2.0", method: "notifications/initialized" }, this.#headers());
    }
    const a = await this.service.command("jsonrpc", "harpoon", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }, this.#headers());
    const out = a.resp_json?.result?.structuredContent;
    if (!out || a.resp_json.result.isError) throw new Error(`the tunnel refused ${name} ${JSON.stringify(args)}: ${JSON.stringify(a.resp_json ?? a)}`);
    return out;
  }
  #headers() {
    return { Accept: ["application/json, text/event-stream"], "Content-Type": ["application/json"], "Mcp-Session-Id": [this.session] };
  }
  async #fetch(label, method, body, type) {
    const out = await this.#inside("call_target", { label, method, headers: { Accept: "application/json", ...(type ? { "Content-Type": type } : {}) }, ...(body ? { body } : {}) });
    return { status: out.status_code, body: JSON.parse(Buffer.from(out.body_base64 ?? "", "base64").toString() || "null") };
  }
  #post(endpoint, body, type) {
    const label = this.targets.find((t) => t.tags.includes(endpoint))?.label;
    if (!label) throw new Error(`the tunnel doesn't open the ${endpoint}`);
    return this.#fetch(label, "POST", body, type);
  }

  async register() {
    const r = await this.#post("registration-endpoint", JSON.stringify({ client_name: "ChatGPT", redirect_uris: [this.redirect], token_endpoint_auth_method: "none" }), "application/json");
    this.id = r.body?.client_id;
    return r;
  }

  /** The address the person's browser opens to approve. */
  address(meta, resource, scope = "read write boards automation") {
    this.verifier = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: this.id,
      redirect_uri: this.redirect,
      scope,
      state: "standin-state",
      code_challenge: createHash("sha256").update(this.verifier).digest("base64url"),
      code_challenge_method: "S256",
      resource,
    });
    return `${meta.authorization_endpoint}?${query}`;
  }

  #form(fields) {
    return this.#post("token-endpoint", new URLSearchParams({ client_id: this.id, ...fields }).toString(), "application/x-www-form-urlencoded");
  }
  async exchange(code, resource) {
    const r = await this.#form({ grant_type: "authorization_code", code, redirect_uri: this.redirect, code_verifier: this.verifier, resource });
    this.secrets = r.body;
    return r;
  }
  async renew() {
    const r = await this.#form({ grant_type: "refresh_token", refresh_token: this.secrets.refresh_token });
    if (r.status === 200) this.secrets = r.body;
    return r;
  }

  call(tool, args = {}) {
    return this.service.rpc("main", "tools/call", { name: tool, arguments: args }, this.secrets?.access_token);
  }
  list() {
    return this.service.rpc("main", "tools/list", {}, this.secrets?.access_token);
  }
}

const hello = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "openai-mcp", version: "1.0.0" } };
