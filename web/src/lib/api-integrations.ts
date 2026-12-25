// Access tokens and the MCP endpoint, for the Developer integrations page.
import { request } from "./api";

export type Scope = "write" | "boards" | "automation" | "delete";

export interface AccessToken {
  id: string;
  name: string;
  /** The first characters, to recognise it; the rest is never sent again. */
  token_prefix: string;
  /** The client that signed in with OAuth, such as ChatGPT; null for a token made here. */
  app: string | null;
  scopes: Scope[];
  /** Null: every workspace of the person. */
  workspace_ids: string[] | null;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  last_client: string | null;
  revoked_at: string | null;
  expired: boolean;
}

export interface Integrations {
  tokens: AccessToken[];
  scopes: Scope[];
  limit: number;
  mcp: { enabled: boolean; path: string; transport: string; protocol_versions: string[]; tools: number };
}

export interface NewAccessToken {
  name: string;
  scopes: Scope[];
  workspace_ids: string[] | null;
  expires_in_days: number | null;
}

export const integrations = {
  list: () => request<Integrations>("GET", "me/tokens"),
  create: (body: NewAccessToken) => request<{ token: AccessToken; secret: string }>("POST", "me/tokens", body),
  revoke: (id: string) => request<{ token: AccessToken }>("POST", `me/tokens/${id}/revoke`, {}),
};

/** OpenAI's Secure MCP Tunnel, which connects ChatGPT to a server on one's own computer. */
export type Tunnel = { public_url: string | null } & (
  | { available: false; reason: "server" | "admin" | "elsewhere" }
  | {
      available: true;
      installed: boolean;
      installing: boolean;
      install_problem: "download" | "checksum" | "unpack" | "disk" | null;
      version: string;
      download_bytes: number;
      tunnel_id: string | null;
      /** Whether OpenAI's key is kept; the key itself is never sent back. */
      has_key: boolean;
      on: boolean;
      state: "off" | "starting" | "connected" | "retrying";
      problem: string | null;
      since: string;
    }
);

export const tunnel = {
  get: () => request<Tunnel>("GET", "chatgpt/tunnel"),
  install: () => request<Tunnel>("POST", "chatgpt/tunnel/install", {}),
  save: (body: { tunnel_id: string; api_key?: string }) => request<Tunnel>("PUT", "chatgpt/tunnel", body),
  start: () => request<Tunnel>("POST", "chatgpt/tunnel/start", {}),
  stop: () => request<Tunnel>("POST", "chatgpt/tunnel/stop", {}),
  forget: () => request<Tunnel>("DELETE", "chatgpt/tunnel"),
};

/** A client asking to sign in: checked by the server before anything is shown. */
export interface SignInRequest {
  app: string;
  sends_to: string;
  local: boolean;
  wanted: Scope[];
  scopes: Scope[];
}
export const signIn = {
  review: (asked: Record<string, string>) => request<SignInRequest>("POST", "oauth/review", asked),
  decide: (asked: Record<string, string>, approve: boolean, access?: NewAccessToken) => request<{ redirect: string }>("POST", "oauth/decision", { request: asked, approve, ...access }),
};

export type Check =
  | { ok: true; server: string; protocol: string; tools: number; person: string; allows: string[]; workspaces: string[]; ms: number }
  | { ok: false; reason: "unreachable" | "token" | "busy" | "off" | "other"; detail: string };

interface Rpc {
  result?: Record<string, unknown>;
  error?: { message?: string };
}

/** Is something answering at the endpoint? Without a token it says 401, which is the right answer. */
export async function endpointAnswers(endpoint: string): Promise<boolean> {
  try {
    const res = await fetch(endpoint, { method: "POST", credentials: "omit", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: "{}" });
    return res.status === 401;
  } catch {
    return false;
  }
}

/** The same first steps an AI client takes: introduce itself, list the tools, use one. */
export async function checkConnection(endpoint: string, token: string, protocol: string): Promise<Check> {
  const started = performance.now();
  let id = 0;
  const call = async (method: string, params: unknown): Promise<Record<string, unknown>> => {
    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: "POST",
        credentials: "omit",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      });
    } catch {
      throw { ok: false, reason: "unreachable", detail: "" } satisfies Check;
    }
    const answer = (await res.json().catch(() => ({}))) as Rpc;
    if (res.ok && answer.result) return answer.result;
    const reason = res.status === 401 ? "token" : res.status === 429 ? "busy" : res.status === 404 ? "off" : "other";
    throw { ok: false, reason, detail: answer.error?.message ?? `HTTP ${res.status}` } satisfies Check;
  };
  try {
    const hello = await call("initialize", { protocolVersion: protocol, capabilities: {}, clientInfo: { name: "Kanban Craft connection test", version: "1" } });
    const list = await call("tools/list", {});
    const used = await call("tools/call", { name: "get_connection_info", arguments: {} });
    const info = used.structuredContent as { app: string; version: string; acting_for: { name: string }; token: { allows: string[] }; workspaces: { name: string }[] };
    return {
      ok: true,
      server: `${info.app} ${info.version}`,
      protocol: String(hello.protocolVersion),
      tools: (list.tools as unknown[]).length,
      person: info.acting_for.name,
      allows: info.token.allows,
      workspaces: info.workspaces.map((w) => w.name),
      ms: Math.round(performance.now() - started),
    };
  } catch (e) {
    return e && typeof e === "object" && "reason" in e ? (e as Check) : { ok: false, reason: "other", detail: "" };
  }
}

/** The Claude Desktop extension this server offers, if it has one. */
export async function extensionFile(): Promise<{ href: string; bytes: number | null } | null> {
  const href = "downloads/kanban-craft.mcpb";
  const res = await fetch(href, { method: "HEAD", cache: "no-cache" });
  // Without the file the server answers with the app's page.
  if (!res.ok || res.headers.get("content-type")?.includes("html")) return null;
  return { href, bytes: Number(res.headers.get("content-length")) || null };
}
