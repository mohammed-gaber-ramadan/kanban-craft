// Response times of the MCP endpoint, over HTTP like a real client, on a board
// with 500 cards. Starts the server on the end-to-end test database, which is
// reset; never touches the application database.
//
//   node scripts/measure-mcp.mjs [server program]
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const BASE = "http://127.0.0.1:8798";
const exe = path.resolve(process.argv[2] ?? path.join(ROOT, "target", "release", "kanban-craft.exe"));
const server = spawn(process.execPath, ["e2e/start-server.mjs"], { cwd: path.join(ROOT, "web"), env: { ...process.env, TC_E2E_EXE: exe }, stdio: "ignore" });
const stop = () => (process.platform === "win32" ? spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" }) : server.kill());
process.on("exit", stop);
for (let i = 0; ; i++) {
  if (await fetch(`${BASE}/readyz`).then((r) => r.ok, () => false)) break;
  if (i > 200) throw new Error("the server did not start");
  await new Promise((r) => setTimeout(r, 300));
}

let cookie = "";
async function api(method, url, body) {
  const r = await fetch(`${BASE}/api/${url}`, { method, headers: { "X-TC-Request": "1", "Content-Type": "application/json", cookie }, body: JSON.stringify(body) });
  if (r.headers.getSetCookie().length) cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  if (!r.ok) throw new Error(`${url}: ${r.status} ${await r.text()}`);
  return r.json();
}
await api("POST", "auth/register", { email: "speed@example.test", display_name: "Speed", password: "correct horse battery staple" });
await api("POST", "workspaces", { name: "Speed" });
const newToken = async () => (await api("POST", "me/tokens", { name: "Speed", scopes: ["write", "boards"], workspace_ids: null, expires_in_days: 1 })).secret;
let secret = await newToken();
let calls = 0;
async function rpc(method, params) {
  // Stays within the limit of 300 calls a minute for each token.
  if (++calls % 250 === 0) secret = await newToken();
  const t = performance.now();
  const r = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${secret}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await r.text();
  const ms = performance.now() - t;
  const v = JSON.parse(text);
  if (!r.ok || v.error || v.result?.isError) throw new Error(`${params?.name ?? method}: ${text.slice(0, 400)}`);
  return { ms, bytes: text.length, value: v.result.structuredContent };
}
const tool = (name, args = {}) => rpc("tools/call", { name, arguments: args });
async function measure(label, times, work) {
  const runs = [];
  let bytes = 0;
  for (let i = 0; i < times; i++) {
    const r = await work(i);
    runs.push(r.ms);
    bytes = r.bytes;
  }
  runs.sort((a, b) => a - b);
  const at = (p) => runs[Math.round((runs.length - 1) * p)].toFixed(1).padStart(8);
  console.log(`${label.padEnd(46)}${String(times).padStart(5)}${at(0.5)}${at(0.95)}${(bytes / 1024).toFixed(1).padStart(9)}`);
}

const lists = Array.from({ length: 10 }, (_, i) => `List ${i + 1}`);
const made = (await tool("create_board", { title: "Speed", lists })).value;
const board = made.id ?? made.board?.id ?? "Speed";
console.log(`${"".padEnd(46)}${"calls".padStart(5)}${"p50 ms".padStart(8)}${"p95 ms".padStart(8)}${"KB".padStart(9)}`);
const plain = (n, from) => Array.from({ length: n }, (_, i) => ({ title: `Card ${from + i}`, priority: "medium", due: "2030-01-15T17:00:00Z" }));
await measure("create_cards, 50 cards", 10, (i) => tool("create_cards", { board, list: lists[i], cards: plain(50, i * 50) }));
const found = (await tool("search_cards", { board, limit: 100 })).value.cards.map((c) => c.id);
const some = found.slice(0, 50);
await measure("tools/list", 50, () => rpc("tools/list", {}));
await measure("get_connection_info", 50, () => tool("get_connection_info"));
await measure("list_boards", 50, () => tool("list_boards"));
await measure("get_board, 500 cards (250 shown)", 50, () => tool("get_board", { board }));
await measure("get_board_summary, 500 cards", 50, () => tool("get_board_summary", { board }));
await measure("search_cards, by text", 50, (i) => tool("search_cards", { query: `Card ${i}` }));
await measure("get_card", 50, (i) => tool("get_card", { card: found[i] }));
await measure("list_deadlines", 50, () => tool("list_deadlines", { board, days: 365 }));
await measure("create_card", 50, (i) => tool("create_card", { board, title: `Single ${i}` }));
await measure("update_card, priority", 50, (i) => tool("update_card", { card: found[i], priority: i % 2 ? "high" : "low" }));
await measure("add_comment", 50, (i) => tool("add_comment", { card: found[i], text: "Done." }));
await measure("update_cards, 50 cards", 10, (i) => tool("update_cards", { cards: some.map((card) => ({ card, priority: i % 2 ? "high" : "low" })) }));
await measure("move_cards, 50 cards", 10, (i) => tool("move_cards", { cards: some, to_list: lists[i], board }));
const full = (i) => ({
  title: `Full ${i}`,
  description: "Text",
  members: ["me"],
  due: "2030-01-15T17:00:00Z",
  checklists: [{ title: "Acceptance", items: [1, 2, 3, 4, 5].map((n) => ({ text: `Item ${n}` })) }],
});
await measure("create_cards, 50 with 5 checklist items each", 5, () => tool("create_cards", { board, cards: Array.from({ length: 50 }, (_, i) => full(i)) }));
if (process.platform === "win32") {
  const ask = "Get-Process kanban-craft | Where-Object { $_.Path -eq $env:TC_EXE } | Sort-Object StartTime | Select-Object -Last 1 | ForEach-Object { [math]::Round($_.WorkingSet64 / 1MB, 1) }";
  const r = spawnSync("powershell", ["-NoProfile", "-Command", ask], { encoding: "utf8", env: { ...process.env, TC_EXE: exe } });
  console.log(`Server memory afterwards: ${r.stdout.trim()} MB`);
}
stop();
process.exit(0);
