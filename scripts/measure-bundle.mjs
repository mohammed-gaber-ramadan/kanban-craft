// Measures the compressed download size of what the browser actually needs,
// from Vite's build manifest (dist/.vite/manifest.json):
//
//  - initial board experience: the entry chunk, the board route chunk and every
//    chunk they import statically, plus their CSS (everything needed to see the
//    board and drag cards and lists);
//  - card details: what opening a card adds on top of that;
//  - every chunk individually.
//
// gzip uses zlib's default level (the same figure Vite prints); Brotli at
// quality 11 is shown for reference. Writes bench/results/bundle.json.
//
//   node scripts/measure-bundle.mjs [label] [--check]
//
// With --check it exits with status 1 when the initial board JavaScript is over
// the approved budget (a quality gate, scripts/ci.ps1). The budget is fixed here
// and changes only with Product Owner approval.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const manifest = JSON.parse(readFileSync(join(dist, ".vite", "manifest.json"), "utf8"));
const APPROVED_BUDGET_KB = 170;
// --budget=N exists only to prove the gate fails (a lower figure); CI never passes it.
const budgetArg = process.argv.find((a) => a.startsWith("--budget="));
const BUDGET_KB = budgetArg ? Number(budgetArg.slice("--budget=".length)) : APPROVED_BUDGET_KB;

const size = (file) => {
  const buf = readFileSync(join(dist, file));
  return {
    raw: buf.length,
    gzip: gzipSync(buf).length,
    brotli: brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
  };
};

/** Files needed by a manifest entry and its static imports (not dynamic ones). */
function closure(key, seen = new Set()) {
  const entry = manifest[key];
  if (!entry || seen.has(key)) return seen;
  seen.add(key);
  for (const imp of entry.imports ?? []) closure(imp, seen);
  return seen;
}

function files(keys) {
  const out = new Set();
  for (const k of keys) {
    const e = manifest[k];
    out.add(e.file);
    for (const css of e.css ?? []) out.add(css);
  }
  return [...out];
}

const findKey = (suffix) => Object.keys(manifest).find((k) => k.endsWith(suffix));
const entryKey = Object.keys(manifest).find((k) => manifest[k].isEntry);
const boardKey = findKey("features/board/BoardPage.tsx");
const cardKey = findKey("features/card/CardDetailsPanel.tsx");

const total = (list) =>
  list.reduce((acc, f) => {
    const s = size(f);
    return { raw: acc.raw + s.raw, gzip: acc.gzip + s.gzip, brotli: acc.brotli + s.brotli };
  }, { raw: 0, gzip: 0, brotli: 0 });
const kb = (n) => Math.round((n / 1024) * 100) / 100;
const fmt = (t) => ({ raw_kb: kb(t.raw), gzip_kb: kb(t.gzip), brotli_kb: kb(t.brotli) });

const initialKeys = new Set([...closure(entryKey), ...closure(boardKey)]);
const initialFiles = files(initialKeys);
const initialJs = initialFiles.filter((f) => f.endsWith(".js"));
const initialCss = initialFiles.filter((f) => f.endsWith(".css"));
const cardKeys = [...closure(cardKey)].filter((k) => !initialKeys.has(k));
const cardFiles = files(cardKeys);

const args = process.argv.slice(2);
const check = args.includes("--check");
const result = {
  label: args.find((a) => !a.startsWith("--")) ?? "current",
  measured_at: new Date().toISOString(),
  method: "Vite manifest closure; gzip = zlib default level (as printed by Vite); brotli quality 11",
  budget_gzip_kb: BUDGET_KB,
  initial_board: {
    js: fmt(total(initialJs)),
    css: fmt(total(initialCss)),
    files: initialFiles,
  },
  card_details_additional: { ...fmt(total(cardFiles)), files: cardFiles },
  chunks: Object.fromEntries(
    Object.values(manifest)
      .filter((e) => e.file.endsWith(".js"))
      .map((e) => [e.file, fmt(size(e.file))]),
  ),
};
result.initial_board.js_within_budget = result.initial_board.js.gzip_kb <= BUDGET_KB;

mkdirSync(join(root, "bench", "results"), { recursive: true });
writeFileSync(join(root, "bench", "results", "bundle.json"), JSON.stringify(result, null, 2));
console.log(`Initial board JS: ${result.initial_board.js.gzip_kb} KB gzip (${result.initial_board.js.brotli_kb} KB brotli), budget ${BUDGET_KB} KB → ${result.initial_board.js_within_budget ? "WITHIN" : "OVER"}`);
console.log(`Initial board CSS: ${result.initial_board.css.gzip_kb} KB gzip`);
console.log(`Card details adds: ${result.card_details_additional.gzip_kb} KB gzip (${cardFiles.join(", ")})`);
if (check && !result.initial_board.js_within_budget) {
  console.error(`FAIL: initial board JavaScript is ${result.initial_board.js.gzip_kb} KB gzip, over the ${BUDGET_KB} KB budget (approved: ${APPROVED_BUDGET_KB} KB).`);
  process.exit(1);
}
