// All browser tests, in parts that run at the same time. Each part has its own
// server, port, test database (*_p2_e2e, …) and data folder, so none can see
// another. The first two run the whole desktop journey, whose workspace "Studio"
// later projects use; the others only its first test, the administrator's.
//
//   node scripts/e2e-parts.mjs                  everything
//   node scripts/e2e-parts.mjs agent backups    only these, after a change
import { fork, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..", "web");
const cli = createRequire(join(web, "package.json")).resolve("@playwright/test/cli");
const out = join(web, "..", "test-results");
const PARTS = [
  ["desktop", "essentials", "mobile", "quality", "assistant"],
  ["desktop", "team", "collab", "productivity", "v030"],
  ["desktop", "refinements", "chatgpt", "imports", "agent"],
  ["desktop", "card-details", "export", "help", "planning", "across"],
  ["desktop", "phase-1g", "claude-desktop", "backups", "widths"],
  ["desktop", "account", "smarter", "organization-claude"],
];

// A project that is in no part would silently not be tested.
const all = [...readFileSync(join(web, "playwright.config.ts"), "utf8").matchAll(/^ {4,6}(?:\{ )?name: "([\w-]+)"/gm)].map((m) => m[1]);
const missing = all.filter((name) => !PARTS.flat().includes(name));
if (all.length < 12 || missing.length) {
  console.error(`Error: put these projects in a part: ${missing.join(", ") || "(none found in playwright.config.ts)"}`);
  process.exit(1);
}

const only = process.argv.slice(2);
const unknown = only.filter((name) => !all.includes(name));
if (unknown.length) {
  console.error(`Error: no such project: ${unknown.join(", ")}`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
const started = Date.now();
// What axe finds: a file per part (web/e2e/axe-log.ts), put together at the end.
const axeOf = (part) => join(out, "axe", `part-${part}.json`);
for (const i of PARTS.keys()) rmSync(axeOf(i + 1), { force: true });
async function waitForServer(server, port) {
  const deadline = Date.now() + 120_000;
  while (server.exitCode === null && server.signalCode === null && Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/readyz`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch { /* The server is still starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Test server failed to become ready on port ${port}`);
}

/** A program's exit code. "close" can stay away on Windows when a grandchild held
 *  its output, and this runner would then end without its summary. */
const ended = (child) =>
  new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
    child.once("exit", (code) => setTimeout(() => resolve(code ?? 1), 3000));
  });

const chosen = PARTS.map((projects, i) => ({ part: i + 1, projects: only.length ? projects.filter((name) => name === "desktop" || only.includes(name)) : projects })).filter(({ projects }) => projects.length > 1);
if (!chosen.length) chosen.push({ part: 1, projects: ["desktop"] });
const runs = await Promise.all(
  chosen.map(async ({ part, projects }) => {
    const port = 8797 + part;
    const env = { ...process.env, TC_E2E_PART: String(part), TC_E2E_PORT: String(port), TC_E2E_MANAGED_SERVER: "1", FORCE_COLOR: "0" };
    let serverLog = "";
    let text = "";
    let code = 1;
    // Keep the native server tied to this runner by IPC. Playwright's Windows
    // process-tree shutdown depends on taskkill, which can be unavailable.
    const server = fork(join(web, "e2e", "start-server.mjs"), { cwd: web, env, silent: true });
    for (const s of [server.stdout, server.stderr]) s.on("data", (chunk) => (serverLog += chunk));
    const closed = ended(server).catch(() => 1);
    try {
      await waitForServer(server, port);
      const child = spawn(process.execPath, [cli, "test", "--no-deps", ...projects.map((p) => `--project=${p}`)], { cwd: web, env, stdio: ["ignore", "pipe", "pipe"] });
      for (const s of [child.stdout, child.stderr]) s.on("data", (chunk) => (text += chunk));
      code = await ended(child);
    } catch (error) {
      text += `\n${error.message}\n`;
    } finally {
      if (server.connected) server.disconnect();
      await closed;
    }
    if (code !== 0) text += `\n${serverLog}`;
    writeFileSync(join(out, `e2e-part-${part}.log`), text);
    const n = (what) => Number(new RegExp(`^\\s+(\\d+) ${what}`, "m").exec(text)?.[1] ?? 0);
    const result = { part, code, passed: n("passed"), failed: n("failed"), skipped: n("skipped") + n("did not run"), text };
    console.log(`part ${part} (${projects.join(", ")}): ${result.passed} ok, ${result.failed} not ok, exit ${code}, ${Math.round((Date.now() - started) / 1000)} s`);
    return result;
  }),
);
for (const r of runs) if (r.code !== 0) console.log(`\n--- part ${r.part}\n${r.text.slice(-6000)}`);
const axe = Object.assign({}, ...runs.filter((r) => existsSync(axeOf(r.part))).map((r) => JSON.parse(readFileSync(axeOf(r.part), "utf8"))));
if (Object.keys(axe).length) writeFileSync(join(out, "axe-results.json"), JSON.stringify(axe, null, 2));
const sum = (key) => runs.reduce((n, r) => n + r[key], 0);
// The journey runs again in other parts; each test counts once.
const again = runs.slice(1).reduce((n, r) => n + (r.text.match(/^\s+ok\s+\d+ \[desktop\]/gm)?.length ?? 0), 0);
console.log(`\n  ${sum("failed")} failed\n  ${sum("skipped")} skipped\n  ${sum("passed") - again} passed`);
process.exit(runs.every((r) => r.code === 0) ? 0 : 1);
