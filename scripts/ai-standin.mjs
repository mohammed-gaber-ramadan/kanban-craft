// A stand-in for "Sign in with ChatGPT" and its plan usage, for tests on this
// computer only. It follows what OpenAI publishes (developers.openai.com/siwc)
// as closely as the tests need: client registration by signing in, PKCE, signed
// ID tokens, rotating refresh tokens, revocation, the list of models and
// streamed answers. It is not OpenAI: a passing run is no proof that a real
// account works.
//
//   node scripts/ai-standin.mjs [port]      prints its address, then serves
//
// Tests steer it with /_set and read what reached it with /_log.
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";
import { aboutWork } from "./standin-work.mjs";

const PLAN = "chatgpt.tokens.use.direct";
const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

export class AiStandin {
  #key = generateKeyPairSync("rsa", { modulusLength: 2048 });
  #kid = `key-${randomUUID()}`;
  #codes = new Map();
  /** access token → { account, client, scopes, family, ends } */
  #access = new Map();
  /** refresh token → { account, client, scopes, family, used } */
  #refresh = new Map();
  #gone = new Set();

  constructor() {
    this.reset();
  }

  reset() {
    /** Everything that asked for something, in order. */
    this.log = [];
    this.settings = { expires_in: 3600, token: "", answer: "ok", say: "", pause: 150, models: "ok", revoke: "ok" };
    /** The same settings for one account only. */
    this.accounts = {};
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

  #setting(name, account) {
    return this.accounts[account]?.[name] ?? this.settings[name];
  }

  #idToken(claims, how) {
    const head = b64({ alg: how === "bad_alg" ? "none" : "RS256", typ: "JWT", kid: this.#kid });
    const now = Math.floor(Date.now() / 1000);
    const all = { iss: this.url, iat: now, exp: now + 600, ...claims };
    if (how === "bad_issuer") all.iss = "https://elsewhere.example";
    if (how === "bad_audience") all.aud = "oaiapp_somebody";
    if (how === "bad_nonce") all.nonce = "another";
    if (how === "expired") all.exp = now - 3600;
    const text = `${head}.${b64(all)}`;
    const key = how === "bad_signature" ? generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey : this.#key.privateKey;
    return `${text}.${sign("sha256", Buffer.from(text), key).toString("base64url")}`;
  }

  #tokens(grant) {
    const access = `at_${randomBytes(24).toString("base64url")}`;
    const refresh = `rt_${randomBytes(24).toString("base64url")}`;
    const seconds = this.#setting("expires_in", grant.account);
    this.#access.set(access, { ...grant, ends: Date.now() + seconds * 1000 });
    this.#refresh.set(refresh, { ...grant, used: false });
    return { access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: seconds, scope: grant.scopes.join(" ") };
  }

  /** What the person decides on OpenAI's page; returns where they are sent. */
  approve(authorize, { account, plan = true, deny = false, error = deny ? "access_denied" : "", client: other }) {
    const q = new URL(authorize).searchParams;
    const back = new URL(q.get("redirect_uri"));
    if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !q.get("nonce") || !q.get("state")) throw new Error("bad request");
    if (!/^urn:uuid:[0-9a-f-]{36}$/.test(q.get("ext_agent_host_id") ?? "")) throw new Error("no host id");
    if (back.hostname !== "127.0.0.1" || back.pathname !== "/auth/callback") throw new Error("bad callback");
    back.searchParams.set("state", q.get("state"));
    this.log.push({ what: "authorize", account, client: q.get("client_id"), prompt: q.get("prompt"), scope: q.get("scope") });
    if (error) {
      back.searchParams.set("error", error);
      back.searchParams.set("error_description", `${account} was refused`);
      return back.href;
    }
    const first = q.get("client_id") === "dynamic_agent_client";
    const own = `oaiapp_${createHash("sha256").update(`${q.get("ext_agent_host_id")} ${account}`).digest("hex").slice(0, 24)}`;
    const client = other ?? (first ? own : q.get("client_id"));
    const code = randomBytes(24).toString("base64url");
    const scopes = q.get("scope").split(" ").filter((s) => plan || s !== PLAN);
    this.#codes.set(code, { account, client, scopes, nonce: q.get("nonce"), challenge: q.get("code_challenge"), redirect: q.get("redirect_uri") });
    back.searchParams.set("code", code);
    back.searchParams.set("scope", scopes.join(" "));
    if (first || other) back.searchParams.set("client_id", client);
    return back.href;
  }

  async #serve(req, res) {
    const url = new URL(req.url, this.url);
    let text = "";
    for await (const chunk of req) text += chunk;
    const send = (status, body, type = "application/json") => {
      res.writeHead(status, { "Content-Type": type });
      res.end(type === "application/json" ? JSON.stringify(body) : body);
    };
    const at = `${req.method} ${url.pathname}`;

    if (at === "GET /_log") return send(200, this.log);
    if (at === "POST /_reset") return send(200, this.reset() ?? {});
    if (at === "POST /_set") {
      const { account, ...settings } = JSON.parse(text);
      if (account) this.accounts[account] = { ...this.accounts[account], ...settings };
      else Object.assign(this.settings, settings);
      return send(200, {});
    }
    if (at === "POST /_approve") {
      const { url: authorize, ...how } = JSON.parse(text);
      return send(200, { to: this.approve(authorize, how) });
    }

    if (at === "GET /.well-known/jwks.json") {
      const jwk = this.#key.publicKey.export({ format: "jwk" });
      return send(200, { keys: [{ ...jwk, kid: this.#kid, use: "sig", alg: "RS256" }] });
    }
    if (at === "GET /api/accounts/authorize") {
      const choice = url.searchParams.get("choice");
      if (choice) {
        const plain = new URL(url);
        for (const k of ["choice", "account"]) plain.searchParams.delete(k);
        const to = this.approve(plain.href, { account: url.searchParams.get("account"), plan: choice !== "no_plan", deny: choice === "deny" });
        res.writeHead(302, { Location: to });
        return res.end();
      }
      const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
      const hidden = [...url.searchParams].map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
      return send(
        200,
        `<!doctype html><html lang="en"><meta charset="utf-8"><title>Stand-in sign-in</title><h1>Stand-in for ChatGPT sign-in</h1>
         <form>${hidden}<label>Account <input name="account" value="alice@plan.example"></label>
         <button name="choice" value="allow">Allow</button> <button name="choice" value="no_plan">Allow without the plan</button>
         <button name="choice" value="deny">Cancel</button></form>`,
        "text/html",
      );
    }
    if (at === "POST /api/accounts/oauth/token") {
      const f = new URLSearchParams(text);
      this.log.push({ what: f.get("grant_type"), client: f.get("client_id"), secret: f.has("client_secret") });
      if (f.get("grant_type") === "authorization_code") {
        const c = this.#codes.get(f.get("code"));
        this.#codes.delete(f.get("code"));
        const challenge = createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url");
        if (!c || c.client !== f.get("client_id") || c.challenge !== challenge || c.redirect !== f.get("redirect_uri")) return send(400, { error: "invalid_grant" });
        const grant = { account: c.account, client: c.client, scopes: c.scopes, family: randomUUID() };
        const claims = { sub: `user_${createHash("sha256").update(c.account).digest("hex").slice(0, 16)}`, aud: c.client, nonce: c.nonce, email: c.account };
        return send(200, { ...this.#tokens(grant), id_token: this.#idToken(claims, this.#setting("token", c.account)) });
      }
      const old = this.#refresh.get(f.get("refresh_token"));
      if (!old || old.client !== f.get("client_id") || this.#gone.has(old.family)) return send(400, { error: "invalid_grant" });
      this.log.at(-1).account = old.account;
      if (this.#setting("refresh", old.account) === "down") return send(503, {});
      if (this.#setting("refresh", old.account) === "slow") await wait(1500);
      if (old.used) {
        this.#gone.add(old.family);
        return send(400, { error: { code: "refresh_token_reused" } });
      }
      old.used = true;
      return send(200, this.#tokens({ account: old.account, client: old.client, scopes: old.scopes, family: old.family }));
    }
    if (at === "POST /api/accounts/oauth/revoke") {
      const f = new URLSearchParams(text);
      const old = this.#refresh.get(f.get("token"));
      this.log.push({ what: "revoke", client: f.get("client_id"), account: old?.account });
      if (this.settings.revoke === "down") return send(503, {});
      if (old) this.#gone.add(old.family);
      return send(200, {});
    }

    const who = this.#access.get(req.headers.authorization?.replace("Bearer ", ""));
    const account = who?.account;
    if (at === "GET /v1/models" || at === "POST /v1/responses") {
      const asked = at.startsWith("POST") ? JSON.parse(text) : undefined;
      const entry = { what: asked ? "responses" : "models", account, client: who?.client };
      if (asked) entry.body = asked;
      this.log.push(entry);
      if (!who || who.ends < Date.now() || this.#gone.has(who.family)) return send(401, { error: { code: "invalid_token" } });
      if (!who.scopes.includes(PLAN)) return send(403, { error: { code: "chatpass_v2_scope_not_authorized" } });
      if (!asked) {
        if (this.#setting("models", account) === "unauthorized") return send(401, {});
        return send(200, {
          models: [
            { slug: "hidden-model", display_name: "Hidden", visibility: "hide" },
            { slug: "standin-1", display_name: "Stand-in 1", visibility: "list" },
          ],
        });
      }
      return this.#answer(req, res, send, asked, account, entry);
    }
    return send(404, { error: { code: "route_not_supported" } });
  }

  async #answer(req, res, send, asked, account, entry) {
    const mode = this.#setting("answer", account);
    if (asked.store !== false || asked.stream !== true || !Array.isArray(asked.input) || asked.tools) return send(400, { error: { code: "bad_request" } });
    if (mode === "limit") return send(429, { error: { code: "subscription_sharing_usage_limit_exceeded" } });
    if (mode === "unavailable") return send(503, { error: { code: "subscription_sharing_usage_unavailable" } });
    if (mode === "not_eligible") return send(403, { error: { code: "subscription_sharing_user_not_eligible" } });
    if (mode === "unauthorized") return send(401, { error: { code: "invalid_token" } });
    if (mode === "broken") return send(500, {});
    res.on("close", () => (entry.closed = !res.writableFinished));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const event = (type, more) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    event("response.created", { response: { id: randomUUID() } });
    const first = asked.input[0].content[0].text;
    const data = JSON.parse(first.split("\n").slice(1).join("\n"));
    const ref = data.cards[0]?.ref;
    const say = this.#setting("say", account) || aboutWork(first, asked.input.at(-1).content.at(-1).text) || `This board has ${data.counts.open} open cards and ${data.counts.overdue} overdue.\n- Look at the first card${ref ? ` [${ref}]` : ""} first.`;
    const pieces = say.match(/[\s\S]{1,12}/g);
    if (mode === "endless") {
      while (!res.destroyed) {
        event("response.output_text.delta", { delta: "and on " });
        await wait(this.#setting("pause", account));
      }
      return;
    }
    if (mode === "silent") return; // says nothing, and doesn't hang up either
    for (const [i, delta] of pieces.entries()) {
      event("response.output_text.delta", { delta });
      if (mode === "cut" && i === 1) {
        await wait(50);
        return res.destroy();
      }
      if (mode === "limit_later" && i === 1) {
        event("response.failed", { response: { error: { code: "subscription_sharing_usage_limit_exceeded" } } });
        return res.end();
      }
      if (mode === "slow") await wait(this.#setting("pause", account));
    }
    event("response.completed", { response: { usage: { input_tokens: 1, output_tokens: 1 } } });
    res.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = await new AiStandin().listen(Number(process.argv[2] ?? 0));
  console.log(s.url);
  // Goes away together with whoever started it.
  process.stdin.on("end", () => process.exit(0)).resume();
}
