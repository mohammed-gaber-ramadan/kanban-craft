// Crafty, people's own ChatGPT plans (ADR-0041) and the Claude the
// organization pays for (ADR-0042). No token, key, account name or connection
// id ever reaches this page.
import { ApiError, b, CLIENT_ID, NetworkError, request, url } from "./api";

export interface AiConnection {
  state: "connected" | "ended" | "disconnected" | "no_plan";
  /** Enough to recognise one's own address: a•••@m•••.com */
  account: string | null;
  /** The person accepted that questions can use credits they bought. */
  credits_ok: boolean;
  connected_at: string | null;
  verified_at: string | null;
}

export interface AiState {
  user_id: string;
  available: boolean;
  /** Why it can't be used here, as an error code. */
  reason: string | null;
  /** Tests: a made-up service answers instead of OpenAI. */
  stand_in: boolean;
  connection: AiConnection | null;
}

export interface Facts {
  now: string;
  weekday: string;
  time_zone: string;
  cards: number;
  open: number;
  done: number;
  overdue: number;
  due_today: number;
  due_next_7_days: number;
  blocked: number;
  unassigned: number;
  mine: { open: number; overdue: number; due_today: number; blocked: number; checklist_items: number };
  links: { related: number; duplicates: number; waiting: number };
}

export interface Source {
  ref: string;
  id: string;
  board_id: string;
  title: string;
  list: string | null;
  /** The title of its board, when that is another one. */
  board?: string;
  done: boolean;
  overdue?: boolean;
  due?: string | null;
}

/** Who answers. A person chooses it; it is never swapped behind their back. */
export type AiWay = "chatgpt_plan" | "claude_api";

export interface AgentState {
  user_id: string;
  /** What is used unless the person chooses; null: they have to choose first. */
  provider: AiWay | null;
  personal: { available: boolean; reason: string | null; stand_in: boolean; connected: boolean; credits_ok: boolean };
  /** Organization Claude, where it is switched on for this workspace. */
  organization: { model: string; kept_days: number | null; default: boolean; stand_in: boolean; left_today: number; per_day: number } | null;
  facts: Facts;
  /** They may change this board, so changes can be prepared for them. */
  can_edit: boolean;
  sent: number;
  left_out: number;
  linked_boards: number;
  /** What is sent, word for word. */
  text: string;
}

export interface Extras {
  descriptions: boolean;
  comments: boolean;
}

export interface Question extends Extras {
  request_id: string;
  signed_in_as: string;
  provider: AiWay;
  conversation?: string;
  kind: "brief" | "attention" | "question";
  text?: string;
  tz: string;
}

/** What a prepared change would do, with names as the person knows them. */
export type Args = Record<string, unknown>;

export interface Acted {
  ok: boolean;
  things?: { id: string; title: string }[];
  problems?: { title: string | null; message: string }[];
  code?: string;
  message?: string;
}

export type AgentLine =
  | { type: "data"; conversation: string; facts: Facts; sources: Source[]; sent: number; left_out: number }
  | { type: "model"; name: string }
  | { type: "text"; text: string }
  /** A change it prepared; nothing happens until the person confirms it. */
  | { type: "action"; id: string; do: string; args: Args }
  /** One it can't offer: an error code, and the name it is about. */
  | { type: "action"; id: string; problem: string; about: string }
  | { type: "next"; questions: string[] }
  | { type: "done" }
  | { type: "stopped"; code: string };

export const ai = {
  show: () => request<AiState>("GET", "me/ai"),
  /** Prepares the sign-in; the browser then goes to this address. */
  connect: (credits_ok: boolean, other_account: boolean) => request<{ url: string }>("POST", "me/ai/connect", { credits_ok, other_account }).then((r) => r.url),
  finish: (ticket: string) => request<AiState>("POST", "me/ai/connect/finish", { ticket }),
  test: () => request<{ ok: true; model: string }>("POST", "me/ai/test"),
  credits: (ok: boolean) => request<void>("PUT", "me/ai/credits", { ok }),
  disconnect: () => request<{ revoked: boolean }>("POST", "me/ai/disconnect"),
  allow: (allowed: boolean) => request<void>("PUT", "admin/personal-ai", { allowed }),
};

export interface Limits {
  /** Millionths of a US dollar in a calendar month. */
  monthly_budget: number;
  requests_per_day: number;
  user_requests_per_day: number;
  concurrent: number;
  max_input_chars: number;
  max_output_tokens: number;
}

/** What was used, by Kanban Craft's own count. `cost`: millionths of a US dollar. */
export interface UsageSum {
  key: string | null;
  name: string | null;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cost: number;
  /** Calls counted with the most they can have cost. */
  unconfirmed: number;
}

export interface Providers {
  available: boolean;
  stand_in: boolean;
  provider: "disabled" | "claude_api";
  default: boolean;
  model: string;
  /** Prices in US cents for a million tokens. */
  models: { id: string; name: string; input_price: number; output_price: number; kept_days: number | null }[];
  prices_from: string;
  /** Never the key itself: there is no request that returns it. */
  key: { configured: boolean; readable: boolean; hint: string | null; set_at: string | null; verified_at: string | null };
  limits: Limits;
  ranges: Record<keyof Limits, [number, number]>;
  /** Without a name: a workspace the administrator isn't in. */
  workspaces: { id: string; name: string | null; members: number; allowed: boolean }[];
  revision: number;
  usage: { month: UsageSum | null; today: UsageSum | null; workspaces: UsageSum[]; users: UsageSum[]; models: UsageSum[] };
  problem: { code: string; at: string } | null;
}

export interface ProviderChoice {
  provider: Providers["provider"];
  default: boolean;
  model: string;
  workspaces: string[];
  limits: Limits;
}

/** For administrators of the installation only; the server checks every request. */
export const providers = {
  show: () => request<Providers>("GET", "admin/ai-providers"),
  save: (choice: ProviderChoice, revision: number) => request<Providers>("PUT", "admin/ai-providers", { ...choice, revision }),
  setKey: (key: string) => request<Providers>("PUT", "admin/ai-providers/claude/key", { key }),
  removeKey: () => request<Providers>("DELETE", "admin/ai-providers/claude/key"),
  /** The only one of these that asks Claude something. */
  test: () => request<Providers>("POST", "admin/ai-providers/claude/test", { billable_ok: true }),
};

export const agent = {
  /** Makes one prepared change: the person's click. It works once. */
  act: (ws: string, board: string, id: string) => request<Acted>("POST", `${b(ws, board)}/agent/actions/${id}`, {}),

  look: (ws: string, board: string, tz: string, x: Extras, way?: AiWay) =>
    request<AgentState>("GET", `${b(ws, board)}/agent?${new URLSearchParams({ tz, descriptions: String(x.descriptions), comments: String(x.comments), ...(way ? { provider: way } : {}) })}`),

  /**
   * Sends one question and hands over the answer as it comes in. It is sent
   * once: whatever goes wrong, asking again is up to the person.
   */
  async ask(ws: string, board: string, q: Question, signal: AbortSignal, on: (line: AgentLine) => void): Promise<void> {
    let res: Response;
    try {
      res = await fetch(url(`${b(ws, board)}/agent/ask`), {
        method: "POST",
        credentials: "same-origin",
        headers: { Accept: "application/x-ndjson, application/json", "Content-Type": "application/json", "X-TC-Request": "1", "X-TC-Client": CLIENT_ID },
        body: JSON.stringify(q),
        signal,
      });
    } catch {
      throw new NetworkError("network");
    }
    if (!res.ok || !res.body) {
      const err = ((await res.json().catch(() => null)) as { error?: { code?: string; field?: string } } | null)?.error;
      throw err?.code ? new ApiError(res.status, err.code, err.field) : new NetworkError(`unexpected response ${res.status}`);
    }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = "";
    let ended = false;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (rest + value).split("\n");
        rest = lines.pop()!;
        for (const l of lines) {
          if (!l) continue;
          const line = JSON.parse(l) as AgentLine;
          ended ||= line.type === "done" || line.type === "stopped";
          on(line);
        }
      }
    } catch {
      throw new NetworkError("network");
    }
    if (!ended) throw new NetworkError("the answer broke off");
  },
};
