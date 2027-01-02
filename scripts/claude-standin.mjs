// A stand-in for Anthropic's Messages API, for tests on this computer only. It
// follows what platform.claude.com/docs/en/api/messages said on 2026-12-29 as
// closely as the tests need: the headers, the fields that may be sent, streamed
// events, token counts and the documented errors. It is not Anthropic: a passing
// run is no proof that a real key works, and its token counts are made up.
//
//   node scripts/claude-standin.mjs [port]      prints its address, then serves
//
// Tests steer it with /_set and read what reached it with /_log. Of a key it
// writes down only the last four characters.
import { randomUUID } from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";
import { aboutWork } from "./standin-work.mjs";

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const FIELDS = ["model", "max_tokens", "system", "messages", "output_config", "stream"];
const MODELS = ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"];

/** Answers that aren't one: status, type, message, and the code some of them have. */
const ERRORS = {
  key: [401, "authentication_error", "invalid x-api-key"],
  billing: [402, "billing_error", "There is an issue with your billing."],
  credits: [400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API."],
  spend: [400, "invalid_request_error", "You have reached your specified workspace API usage limits."],
  permission: [403, "permission_error", "Your API key does not have permission to use the specified resource."],
  model: [404, "not_found_error", "model: not found"],
  too_large: [413, "request_too_large", "Request exceeds the maximum allowed number of bytes."],
  rate: [429, "rate_limit_error", "This request would exceed your organization's rate limit."],
  server: [500, "api_error", "Internal server error"],
  overloaded: [529, "overloaded_error", "Overloaded"],
};

export class ClaudeStandin {
  constructor() {
    this.reset();
  }

  reset() {
    /** Every request for an answer, in order. */
    this.log = [];
    this.settings = { answer: "ok", say: "", pause: 150, geo: "global", key: "" };
  }

  async listen(port = 0) {
    this.server = http.createServer((req, res) =>
      this.#serve(req, res).catch((e) => {
        console.error(e);
        res.destroy();
      }),
    );
    await new Promise((ok) => this.server.listen(port, "127.0.0.1", ok));
    this.url = `http://127.0.0.1:${this.server.address().port}`;
    return this;
  }

  close() {
    this.server.closeAllConnections();
    this.server.close();
  }

  async #serve(req, res) {
    let text = "";
    for await (const piece of req) text += piece;
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const fail = ([status, type, message]) => send(status, { type: "error", error: { type, message }, request_id: `req_${randomUUID()}` });

    if (req.url === "/_log") return send(200, this.log);
    if (req.url === "/_set") {
      Object.assign(this.settings, JSON.parse(text));
      return send(200, {});
    }
    if (req.url === "/_reset") {
      this.reset();
      return send(200, {});
    }
    if (req.method !== "POST" || req.url !== "/v1/messages") return fail([404, "not_found_error", "Not found"]);

    const key = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    const asked = JSON.parse(text);
    const entry = { what: "messages", key: key.slice(-4), headers: Object.keys(req.headers).sort(), body: asked };
    this.log.push(entry);
    res.on("close", () => (entry.closed = !res.writableFinished));

    if (!key.startsWith("sk-ant-") || (this.settings.key && !key.endsWith(this.settings.key))) return fail(ERRORS.key);
    const wrong = this.#wrong(req, asked);
    if (wrong) return fail([400, "invalid_request_error", wrong]);
    if (ERRORS[this.settings.answer]) return fail(ERRORS[this.settings.answer]);
    await this.#answer(res, asked);
  }

  /** What Anthropic would turn away, or what this app must never send. */
  #wrong(req, a) {
    if (req.headers["anthropic-version"] !== "2026-10-21") return "anthropic-version";
    const extra = Object.keys(a).find((k) => !FIELDS.includes(k));
    if (extra) return `${extra}: Extra inputs are not permitted`;
    if (!MODELS.includes(a.model)) return "model";
    if (!Number.isInteger(a.max_tokens) || a.max_tokens < 1) return "max_tokens";
    if (a.stream !== true) return "stream";
    const roles = a.messages.map((m) => m.role);
    if (roles.some((r, i) => r !== (i % 2 ? "assistant" : "user")) || roles.at(-1) !== "user") return "messages: roles must alternate";
    if (a.messages.some((m) => m.content.some((c) => c.type !== "text" || !c.text))) return "messages: text must be non-empty";
    return "";
  }

  async #answer(res, asked) {
    const mode = this.settings.answer;
    const geo = { inference_geo: this.settings.geo };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const event = (type, more) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    const said = asked.system + asked.messages.flatMap((m) => m.content.map((c) => c.text)).join("");
    const input = Math.ceil(said.length / 2.5);
    event("message_start", {
      message: { id: `msg_${randomUUID()}`, type: "message", role: "assistant", content: [], model: asked.model, stop_reason: null, usage: { input_tokens: input, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1, ...geo } },
    });
    event("ping", {});
    // It thinks first; that is no part of the answer but counts as output.
    event("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "", signature: "" } });
    event("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "never shown" } });
    event("content_block_stop", { index: 0 });
    event("content_block_start", { index: 1, content_block: { type: "text", text: "" } });
    const piece = (text) => event("content_block_delta", { index: 1, delta: { type: "text_delta", text } });

    if (mode === "silent") return; // says nothing, and doesn't hang up either
    if (mode === "endless") {
      while (!res.destroyed) {
        piece("and on ");
        await wait(this.settings.pause);
      }
      return;
    }
    const pieces = this.#text(asked).match(/[\s\S]{1,12}/g);
    for (const [i, text] of pieces.entries()) {
      piece(text);
      if (mode === "cut" && i === 1) {
        await wait(50);
        return res.destroy();
      }
      if (mode === "overloaded_later" && i === 1) {
        event("error", { error: { type: "overloaded_error", message: "Overloaded" } });
        return res.end();
      }
      if (mode === "slow") await wait(this.settings.pause);
    }
    event("content_block_stop", { index: 1 });
    const stop_reason = { refusal: "refusal", too_long: "max_tokens" }[mode] ?? "end_turn";
    event("message_delta", { delta: { stop_reason, stop_sequence: null }, usage: { input_tokens: input, output_tokens: 40 + pieces.length * 4 } });
    event("message_stop", {});
    res.end();
  }

  #text(asked) {
    if (this.settings.say) return this.settings.say;
    const first = asked.messages[0].content[0].text;
    if (!first.startsWith("Board data (JSON):\n")) return aboutWork(first, asked.messages.at(-1).content.at(-1).text) || "OK";
    const data = JSON.parse(first.split("\n").slice(1).join("\n"));
    const ref = data.cards[0]?.ref;
    return `Claude sees ${data.counts.open} open cards and ${data.counts.overdue} overdue.\n- Look at the first card${ref ? ` [${ref}]` : ""} first.`;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = await new ClaudeStandin().listen(Number(process.argv[2] ?? 0));
  console.log(s.url);
  // Goes away together with whoever started it.
  process.stdin.on("end", () => process.exit(0)).resume();
}
