// Checks the ChatGPT connection as far as that is possible without an OpenAI
// account: a disposable server and database (*_e2e), the page's own controls,
// OpenAI's real `tunnel-client`, and a stand-in for OpenAI's service that signs
// in and calls tools like the documentation says ChatGPT does.
//
//   node scripts/verify-chatgpt-tunnel.mjs [path to a tunnel-client.exe]
//
// Without a path, OpenAI's program is downloaded and checked by the server, the
// way the page does it. Nothing is sent to OpenAI's service.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, Standin } from "./chatgpt-standin.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PART = 8; // its own port, database and data folder
const BASE = `http://127.0.0.1:${8797 + PART}`;
const DATA = join(ROOT, ".data", `e2e-${PART}`);
const TUNNEL = "tunnel_0123456789abcdef0123456789abcdef";
const KEY = "sk-proj-stand-in-key";
const program = process.argv[2];

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
let bad = 0;
function check(what, ok, detail = "") {
  if (!ok) bad += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}${ok ? "" : `  ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 800)}`}`);
}
async function until(what, test, seconds = 25) {
  let last;
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(250)) {
    last = await test().catch((e) => e.message);
    if (last === true) return check(what, true);
  }
  check(what, false, last);
}

const service = await new Standin().listen();
service.keys.add(KEY);
rmSync(join(DATA, "chatgpt", "tunnel.json"), { force: true });
let server;
function startServer(keepData) {
  server = spawn(process.execPath, ["e2e/start-server.mjs"], {
    cwd: join(ROOT, "web"),
    env: {
      ...process.env,
      TC_E2E_PART: String(PART),
      TC_E2E_KEEP: keepData ? "1" : "",
      TC_TUNNEL_SERVICE: service.url,
      TC_TUNNEL_PROGRAM: program ?? "",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
}
const kill = () => spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
process.on("exit", kill);
const answering = async () => {
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${BASE}/readyz`)).ok) return;
    } catch {}
    await sleep(300);
  }
  throw new Error("the server did not start");
};
startServer();
await answering();

let cookie = "";
async function api(method, path, body) {
  const r = await fetch(`${BASE}/api/${path}`, {
    method,
    headers: { "X-TC-Request": "1", "Content-Type": "application/json", cookie },
    body: body && JSON.stringify(body),
  });
  const set = r.headers.getSetCookie();
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const tunnel = (method = "GET", path = "", body) => api(method, `chatgpt/tunnel${path}`, body);
const state = async () => (await tunnel()).body;

await api("POST", "auth/register", { email: "demo@example.test", display_name: "Demo Person", password: "correct horse battery staple" });
const ws = (await api("POST", "workspaces", { name: "Demo workspace" })).body.workspace.id;
const secretWs = (await api("POST", "workspaces", { name: "Not shared" })).body.workspace.id;

console.log("\n-- the page's controls");
if (!program) {
  await tunnel("POST", "/install");
  await until("OpenAI's program is downloaded and its checksum is right", async () => (await state()).installed || (await state()), 300);
}
check("a wrong key is saved", (await tunnel("PUT", "", { tunnel_id: TUNNEL, api_key: "sk-wrong" })).status === 200);
check("the tunnel starts", (await tunnel("POST", "/start")).status === 200);
await until("the page says the key was refused", async () => (await state()).problem === "key_refused" || (await state()));
await tunnel("PUT", "", { tunnel_id: TUNNEL, api_key: KEY });
await until("with the right key it connects", async () => (await state()).state === "connected" || (await state()));
const files = readdirSync(join(DATA, "chatgpt")).filter((f) => /\.(json|log|dat|url|pid)$/.test(f));
check("no file holds the key", files.every((f) => !readFileSync(join(DATA, "chatgpt", f), "utf8").includes(KEY)));

console.log("\n-- signing in, as ChatGPT does");
const chatgpt = new Client(service);
const { refused, resource, meta } = await chatgpt.discover();
check("without a sign-in nothing opens", refused.resp_code === 401, refused);
check("the sign-in is found through the tunnel", meta?.code_challenge_methods_supported?.[0] === "S256", meta);
check("the approval page opens in the person's own browser", meta?.authorization_endpoint === `${BASE}/oauth/authorize`, meta);
const registered = await chatgpt.register();
check("ChatGPT registers itself", registered.status === 201, registered);

async function approve(scopes, workspaces = [ws]) {
  const address = new URL(chatgpt.address(meta, resource));
  const to = (await fetch(address, { redirect: "manual" })).headers.get("location") ?? "";
  check("the browser is taken to the approval page", to.startsWith("/#/authorize?"), to);
  const request = Object.fromEntries(new URLSearchParams(to.split("?")[1]));
  const said = await api("POST", "oauth/decision", { request, approve: true, name: "ChatGPT", scopes, workspace_ids: workspaces, expires_in_days: 30 });
  const back = new URL(said.body?.redirect ?? "http://none");
  check("approval goes back to ChatGPT only", back.host === "chatgpt.com" && back.searchParams.get("state") === "standin-state", said);
  return chatgpt.exchange(back.searchParams.get("code"), resource);
}
const first = await approve(["write"]);
check("the approval is exchanged through the tunnel", first.status === 200 && first.body.token_type === "Bearer", first);

console.log("\n-- working with boards through the tunnel");
const value = (a) => a.resp_json?.result?.structuredContent;
const use = async (tool, args) => {
  const a = await chatgpt.call(tool, args);
  check(tool, a.resp_json?.result?.isError === false, a.resp_json);
  return value(a) ?? {};
};
const listed = (await chatgpt.list()).resp_json?.result?.tools ?? [];
check(`ChatGPT sees all ${listed.length} tools, each marked`, listed.length >= 51 && listed.every((t) => t.annotations && t._meta?.securitySchemes));
const spaces = await use("list_workspaces");
check("only the approved workspace", spaces.workspaces?.length === 1 && spaces.workspaces[0].name === "Demo workspace", spaces);
const board = (await api("POST", `workspaces/${ws}/boards`, { title: "Website" })).body.board;
const base = `workspaces/${ws}/boards/${board.id}`;
for (const title of ["Backlog", "Done"]) await api("POST", `${base}/lists`, { title });
await use("get_board", { board: "Website" });
await use("create_card", { board: "Website", list: "Backlog", title: "Contact form", description: "Name, address, message." });
const card = { board: "Website", card: "Contact form" };
await use("update_card", { ...card, due: "2030-06-14T17:00:00+03:00", add_members: ["me"] });
await use("add_checklist", { ...card, title: "Before launch", items: [{ text: "Try it on a phone" }, { text: "Check the spelling" }] });
await use("update_checklist_items", { ...card, items: [{ item: "Try it on a phone", done: true }] });
await use("add_comment", { ...card, text: "From the stand-in for ChatGPT." });
await use("move_cards", { board: "Website", cards: ["Contact form"], to_list: "Done" });
const read = JSON.stringify(await use("get_card", card));
check("the card says what was asked", ["Done", "Before launch", "Demo Person", "stand-in for ChatGPT", "2030-06-14"].every((x) => read.includes(x)), read);

console.log("\n-- limits");
const more = await chatgpt.call("create_board", { workspace: "Demo workspace", name: "Not allowed" });
check("a missing permission is refused, with an offer to connect again", value(more)?.error?.code === "missing_scope" && more.resp_json.result._meta?.["mcp/www_authenticate"]?.[0]?.includes("insufficient_scope"), more.resp_json);
const hidden = await chatgpt.call("list_boards", { workspace: secretWs });
check("another workspace stays hidden", value(hidden)?.error?.code === "not_found", hidden.resp_json);
const real = chatgpt.secrets;
chatgpt.secrets = { access_token: "kc_oat_guess" };
check("a made-up secret is refused", (await chatgpt.list()).resp_code === 401);
chatgpt.secrets = real;
const renewed = await chatgpt.renew();
check("the connection renews itself", renewed.status === 200 && (await chatgpt.list()).resp_code === 200, renewed);

console.log("\n-- losing and finding the connection");
service.offline = true;
await until("a lost connection is shown", async () => (await state()).problem === "offline" || (await state()));
service.offline = false;
await until("it comes back by itself", async () => (await state()).state === "connected" || (await state()), 45);
check("and tools work again", (await chatgpt.list()).resp_code === 200);
if (!program) {
  spawnSync("taskkill", ["/IM", "tunnel-client.exe", "/FI", `PID eq ${readFileSync(join(DATA, "chatgpt", "client.pid"), "utf8").trim()}`, "/F"], { stdio: "ignore" });
  await until("a program that ends is started again", async () => (await state()).state === "connected" && (await chatgpt.list()).resp_code === 200, 45);
}
await tunnel("POST", "/stop");
const polls = service.polls;
await sleep(2500);
check("Stop really stops it", (await state()).state === "off" && service.polls === polls && !existsSync(join(DATA, "chatgpt", "client.pid")), await state());
await tunnel("POST", "/start");
await until("Start connects again, without signing in again", async () => (await state()).state === "connected" && (await chatgpt.list()).resp_code === 200);

console.log("\n-- restarting Kanban Craft");
kill();
await sleep(1000);
startServer(true);
await answering();
await until("a tunnel that was on comes back with it", async () => (await state()).state === "connected" && (await chatgpt.list()).resp_code === 200);

console.log("\n-- disconnecting");
const mine = (await api("GET", "me/tokens")).body.tokens.find((t) => t.app === "ChatGPT" && !t.revoked_at);
await api("POST", `me/tokens/${mine.id}/revoke`, {});
check("a revoked connection is refused at once", (await chatgpt.list()).resp_code === 401);
check("and can't renew itself", (await chatgpt.renew()).body?.error === "invalid_grant");
await tunnel("DELETE");
const end = await state();
check("removing the tunnel forgets its id and key", !end.tunnel_id && !end.has_key && end.state === "off", end);

service.close();
console.log(bad ? `\n${bad} check(s) failed.` : "\nEvery check passed. This was a stand-in: only a real conversation shows that ChatGPT itself connects.");
process.exit(bad ? 1 : 0);
