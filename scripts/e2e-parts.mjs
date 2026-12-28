// All browser tests, in parts that run at the same time. Each part has its own
// server, port, test database (*_p2_e2e, …) and data folder, so none can see
// another. The first two run the whole desktop journey, whose workspace "Studio"
// later projects use; the others only its first test, the administrator's.
//
//   node scripts/e2e-parts.mjs
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..", "web");
const cli = createRequire(join(web, "package.json")).resolve("@playwright/test/cli");
const out = join(web, "..", "test-results");
const PARTS = [
  ["desktop", "essentials", "mobile", "quality"],
  ["desktop", "team", "collab", "productivity", "v030"],
  ["desktop", "refinements", "chatgpt", "imports"],
  ["desktop", "card-details", "export", "help"],
  ["desktop", "phase-1g", "claude-desktop", "widths"],
  ["desktop", "account", "smarter"],
];

// A project that is in no part would silently not be tested.
const all = [...readFileSync(join(web, "playwright.config.ts"), "utf8").matchAll(/^ {4,6}(?:\{ )?name: "([\w-]+)"/gm)].map((m) => m[1]);
const missing = all.filter((name) => !PARTS.flat().includes(name));
if (all.length < 12 || missing.length) {
  console.error(`Error: put these projects in a part: ${missing.join(", ") || "(none found in playwright.config.ts)"}`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
const started = Date.now();
const runs = await Promise.all(
  PARTS.map(
    (projects, i) =>
      new Promise((done) => {
        const part = i + 1;
        let text = "";
        const child = spawn(process.execPath, [cli, "test", "--no-deps", ...projects.map((p) => `--project=${p}`)], {
          cwd: web,
          env: { ...process.env, TC_E2E_PART: String(part), FORCE_COLOR: "0" },
        });
        for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (text += d));
        child.on("close", (code) => {
          writeFileSync(join(out, `e2e-part-${part}.log`), text);
          const n = (what) => Number(new RegExp(`^\\s+(\\d+) ${what}`, "m").exec(text)?.[1] ?? 0);
          const r = { part, code, passed: n("passed"), failed: n("failed"), skipped: n("skipped") + n("did not run"), text };
          console.log(`part ${part} (${projects.join(", ")}): ${r.passed} ok, ${r.failed} not ok, exit ${code}, ${Math.round((Date.now() - started) / 1000)} s`);
          done(r);
        });
      }),
  ),
);
for (const r of runs) if (r.code !== 0) console.log(`\n--- part ${r.part}\n${r.text.slice(-6000)}`);
const sum = (key) => runs.reduce((n, r) => n + r[key], 0);
// The journey runs again in other parts; each test counts once.
const again = runs.filter((r) => r.part > 1).reduce((n, r) => n + (r.text.match(/^\s+ok\s+\d+ \[desktop\]/gm)?.length ?? 0), 0);
console.log(`\n  ${sum("failed")} failed\n  ${sum("skipped")} skipped\n  ${sum("passed") - again} passed`);
process.exit(runs.every((r) => r.code === 0) ? 0 : 1);
