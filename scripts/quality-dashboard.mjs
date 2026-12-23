// Quality Dashboard: turns the structured records written by the quality
// launchers (test-results/quality/*.json, see scripts/quality-results.ps1) into
// dist/docs/quality.html, part of the documentation website.
//
// Shows the latest run in full (overall status, PASS/FAIL/NOT TESTED counts,
// every gate with its duration, backend/frontend/end-to-end test counts,
// security and dependency audits, bundle size and performance measurements,
// revision and working-tree state, failure summaries) and earlier runs as
// history. A run is marked "unverified for the current code" when the code has
// changed since (different revision or uncommitted changes). Records only hold
// sanitised facts; everything is HTML-escaped again here.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "test-results", "quality");
const output = join(root, "dist", "docs");
const HISTORY = 25;

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function git(args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

const records = (existsSync(source) ? readdirSync(source).filter((f) => f.endsWith(".json")).sort().reverse() : []).flatMap((f) => {
  try {
    const x = JSON.parse(readFileSync(join(source, f), "utf8").replace(/^﻿/, ""));
    return Array.isArray(x.gates) ? [x] : [];
  } catch {
    return [];
  }
});

const head = git(["rev-parse", "HEAD"]);
const headDirty = git(["status", "--porcelain"]) !== "";

const counts = (r) => {
  const c = { PASS: 0, FAIL: 0, "NOT TESTED": 0 };
  for (const g of r.gates) c[g.status] = (c[g.status] ?? 0) + 1;
  return c;
};
const overall = (r) => {
  const c = counts(r);
  return c.FAIL ? "Failed" : c["NOT TESTED"] ? "Passed with gaps" : "Passed";
};
const tone = (status) => (status === "PASS" || status === "Passed" ? "ok" : status === "FAIL" || status === "Failed" ? "bad" : "warn");
const when = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? esc(iso) : esc(d.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }));
};
const short = (rev) => (rev ? esc(String(rev).slice(0, 10)) : "unknown");
const secs = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Number(s ?? 0).toFixed(1)} s`);
const totalSecs = (r) => r.total_seconds || r.gates.reduce((a, g) => a + (Number(g.seconds) || 0), 0);

/** Is this result still about the code as it is now? */
function freshness(r) {
  if (!r.revision) return { label: "Unverified: revision unknown", tone: "warn" };
  if (r.revision !== head) return { label: "Historical: the code has changed since (different revision)", tone: "warn" };
  if (r.dirty || headDirty) return { label: "Unverified: uncommitted changes were present or exist now", tone: "warn" };
  return { label: "Current: matches the committed code", tone: "ok" };
}

/** Parses "passed=N failed=N ..." details into numbers. */
function parseCounts(detail) {
  const out = {};
  for (const m of String(detail ?? "").matchAll(/(passed|failed|ignored|skipped)=(\d+)/g)) out[m[1]] = Number(m[2]);
  return out;
}

const SUITES = [
  { label: "Backend (Rust: unit, PostgreSQL integration, API)", match: /cargo test|Rust (core )?unit tests|Rust tests/i },
  { label: "Frontend (Vitest unit and component tests)", match: /Vitest/i },
  { label: "End-to-end and accessibility (Playwright)", match: /Playwright/i },
];
const SECURITY = /audit|deny|gitleaks|secret/i;

function testCounts(r) {
  const rows = SUITES.map((s) => {
    const g = r.gates.find((x) => s.match.test(x.gate));
    if (!g) return `<tr><td>${esc(s.label)}</td><td colspan="3" class="muted">Not part of this check</td></tr>`;
    if (g.status === "NOT TESTED") return `<tr><td>${esc(s.label)}</td><td colspan="3"><span class="pill warn">NOT TESTED</span> ${esc(g.detail)}</td></tr>`;
    const c = parseCounts(g.detail);
    const known = Object.keys(c).length > 0;
    return `<tr><td>${esc(s.label)}</td><td class="num">${known ? (c.passed ?? 0) : "?"}</td><td class="num ${c.failed ? "bad-text" : ""}">${known ? (c.failed ?? 0) : "?"}</td><td class="num">${known ? (c.ignored ?? c.skipped ?? 0) : "?"}</td></tr>`;
  });
  return `<table><thead><tr><th>Suite</th><th class="num">Passed</th><th class="num">Failed</th><th class="num">Skipped / ignored</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

function security(r) {
  const gates = r.gates.filter((g) => SECURITY.test(g.gate));
  if (!gates.length) return `<p class="muted">No security or dependency audits in this check (they run in the Full Quality Check).</p>`;
  return `<table><thead><tr><th>Audit</th><th>Status</th><th>Result</th></tr></thead><tbody>${gates
    .map((g) => `<tr><td>${esc(g.gate)}</td><td><span class="pill ${tone(g.status)}">${esc(g.status)}</span></td><td>${esc(g.detail)}</td></tr>`)
    .join("")}</tbody></table>`;
}

function measurements(r) {
  const m = r.measurements ?? {};
  const row = (label, value, target) =>
    `<tr><td>${esc(label)}</td><td class="num">${value === undefined || value === null ? '<span class="muted">not measured in this run</span>' : esc(value)}</td><td class="muted">${esc(target)}</td></tr>`;
  const bundle =
    m.initial_board_js_gzip_kb === undefined
      ? undefined
      : `${m.initial_board_js_gzip_kb} KB gzip ${m.initial_board_within_budget ? "(within budget)" : "(OVER BUDGET)"}`;
  return `<table><thead><tr><th>Measurement</th><th class="num">Result</th><th>Target</th></tr></thead><tbody>
${row("Initial board JavaScript", bundle, `≤ ${m.initial_board_budget_gzip_kb ?? 170} KB gzip (enforced)`)}
${row("Initial board CSS", m.initial_board_css_gzip_kb === undefined ? undefined : `${m.initial_board_css_gzip_kb} KB gzip`, "reported")}
${row("Server start to ready", m.startup_to_ready_ms === undefined ? undefined : `${m.startup_to_ready_ms} ms`, "proposed ≤ 2,000 ms")}
${row("Restart to ready", m.restart_to_ready_ms === undefined ? undefined : `${m.restart_to_ready_ms} ms`, "proposed ≤ 2,000 ms")}
${row("Idle server memory (working set)", m.idle_working_set_mb === undefined ? undefined : `${m.idle_working_set_mb} MB`, "proposed ≤ 100 MB")}
${row("Data kept after restart", m.persistence_after_restart, "PASS")}
</tbody></table><p class="muted small">Targets marked "proposed" are Phase 0 goals still to be confirmed by formal benchmarks; single local measurements are indicative only.</p>`;
}

function gatesTable(r) {
  return `<table><thead><tr><th>#</th><th>Gate</th><th>Status</th><th class="num">Duration</th><th>Result</th></tr></thead><tbody>${r.gates
    .map(
      (g, i) =>
        `<tr><td class="num">${i + 1}</td><td>${esc(g.gate)}</td><td><span class="pill ${tone(g.status)}">${esc(g.status)}</span></td><td class="num">${secs(Number(g.seconds) || 0)}</td><td>${esc(g.detail)}</td></tr>`,
    )
    .join("")}</tbody></table>`;
}

function failures(r) {
  const failed = r.gates.filter((g) => g.status === "FAIL" || (g.status === "NOT TESTED" && g.failure));
  if (!failed.length) return `<p class="ok-text">No failures.</p>`;
  return `<ul class="failures">${failed
    .map((g) => `<li><strong>${esc(g.gate)}</strong>: ${g.failure ? esc(g.failure) : "see the console output of the run"}</li>`)
    .join("")}</ul>`;
}

function latest(r) {
  const c = counts(r);
  const status = overall(r);
  const f = freshness(r);
  return `<section class="latest" aria-labelledby="latest-h">
<h2 id="latest-h">Latest run: ${esc(r.kind)} check</h2>
<div class="cards">
  <div class="card ${tone(status)}"><span class="k">Overall</span><span class="v">${esc(status)}</span></div>
  <div class="card ok"><span class="k">Passed</span><span class="v">${c.PASS}</span></div>
  <div class="card ${c.FAIL ? "bad" : "neutral"}"><span class="k">Failed</span><span class="v">${c.FAIL}</span></div>
  <div class="card ${c["NOT TESTED"] ? "warn" : "neutral"}"><span class="k">Not tested</span><span class="v">${c["NOT TESTED"]}</span></div>
  <div class="card neutral"><span class="k">Duration</span><span class="v">${secs(totalSecs(r))}</span></div>
</div>
<dl class="facts">
  <div><dt>Finished</dt><dd>${when(r.ran_at)}</dd></div>
  <div><dt>Tested revision</dt><dd><code>${short(r.revision)}</code></dd></div>
  <div><dt>Working tree</dt><dd>${r.dirty ? "uncommitted changes present" : "clean"}</dd></div>
  <div><dt>Applies to the current code?</dt><dd><span class="pill ${f.tone}">${esc(f.label)}</span></dd></div>
</dl>
<h3>Test counts</h3>${testCounts(r)}
<h3>Quality gates</h3>${gatesTable(r)}
<h3>Failures</h3>${failures(r)}
<h3>Security and dependency audits</h3>${security(r)}
<h3>Bundle size and performance</h3>${measurements(r)}
</section>`;
}

function history(list) {
  if (!list.length) return "";
  return `<section aria-labelledby="hist-h"><h2 id="hist-h">History</h2>
<p class="muted">Earlier runs, newest first (last ${HISTORY}). They describe the code as it was then.</p>
<table><thead><tr><th>Finished</th><th>Check</th><th>Result</th><th class="num">Passed</th><th class="num">Failed</th><th class="num">Not tested</th><th class="num">Duration</th><th>Revision</th></tr></thead><tbody>${list
    .map((r) => {
      const c = counts(r);
      const s = overall(r);
      return `<tr><td>${when(r.ran_at)}</td><td>${esc(r.kind)}</td><td><span class="pill ${tone(s)}">${esc(s)}</span></td><td class="num">${c.PASS}</td><td class="num">${c.FAIL}</td><td class="num">${c["NOT TESTED"]}</td><td class="num">${secs(totalSecs(r))}</td><td><code>${short(r.revision)}</code>${r.dirty ? " *" : ""}</td></tr>`;
    })
    .join("")}</tbody></table><p class="muted small">* uncommitted changes were present when the run started.</p></section>`;
}

function lastOf(kind) {
  const r = records.find((x) => x.kind === kind);
  return r
    ? `<li><strong>${esc(kind)} check</strong>: <span class="pill ${tone(overall(r))}">${esc(overall(r))}</span> on ${when(r.ran_at)}</li>`
    : `<li><strong>${esc(kind)} check</strong>: never run</li>`;
}

const style = `<style>
.q .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(9rem,1fr));gap:.75rem;margin:1rem 0}
.q .card{border:1px solid #d9dce5;border-radius:.75rem;padding:.75rem 1rem;display:grid;gap:.25rem;background:#fff}
.q .card .k{font-size:.8rem;color:#5b6275}.q .card .v{font-size:1.35rem;font-weight:600}
.q .card.ok{border-color:#9bd3ae;background:#f1faf4}.q .card.bad{border-color:#eaa3a3;background:#fdf2f2}.q .card.warn{border-color:#ecd08a;background:#fffaee}
.q .pill{display:inline-block;border-radius:999px;padding:.05rem .55rem;font-size:.78rem;font-weight:600;white-space:nowrap}
.q .pill.ok{background:#dcf3e4;color:#1d6b3a}.q .pill.bad{background:#fbe0e0;color:#9b1c1c}.q .pill.warn{background:#fdf0cf;color:#7a5300}
.q table{width:100%;border-collapse:collapse;margin:.5rem 0 1rem;font-size:.9rem}.q th,.q td{text-align:start;padding:.4rem .5rem;border-bottom:1px solid #e6e8ef;vertical-align:top}
.q .num{text-align:end;font-variant-numeric:tabular-nums}.q .muted{color:#5b6275}.q .small{font-size:.8rem}.q .bad-text{color:#9b1c1c;font-weight:600}.q .ok-text{color:#1d6b3a}
.q .facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(12rem,1fr));gap:.5rem 1rem;margin:0 0 1rem}.q .facts dt{font-size:.8rem;color:#5b6275}.q .facts dd{margin:0}
.q .facts .pill{white-space:normal}.q .failures li{margin:.25rem 0}.q .overflow{overflow-x:auto}
@media (prefers-color-scheme:dark){.q .card{background:#1c1f27;border-color:#2c313c}.q .card.ok{background:#14261b}.q .card.bad{background:#2b1717}.q .card.warn{background:#2a2412}
.q .card .k,.q .muted,.q .facts dt{color:#9ba3b4}.q th,.q td{border-color:#2c313c}}
</style>`;

const body = records.length
  ? `${latest(records[0])}${history(records.slice(1, HISTORY + 1))}`
  : `<p>No quality checks have been recorded yet. Double-click <strong>Quick Check</strong> or <strong>Full Quality Check</strong> in the project folder; this page updates when they finish.</p>`;

mkdirSync(output, { recursive: true });
writeFileSync(
  join(output, "quality.html"),
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Quality Dashboard · Kanban Craft</title><link rel="stylesheet" href="docs.css">${style}</head>
<body><main class="q"><article class="overflow">
<p><a href="index.html">← Documentation</a></p>
<h1>Quality Dashboard</h1>
<p>Results of the one-click quality launchers, generated from the actual test results of each run. <strong>Quick Check</strong> covers formatting, linting and the database-independent unit tests; <strong>Full Quality Check</strong> runs every quality gate.</p>
<ul>${lastOf("Full")}${lastOf("Quick")}</ul>
${body}
<p class="muted small">Page generated ${when(new Date().toISOString())} for revision <code>${short(head)}</code>${headDirty ? " with uncommitted changes" : ""}. Records never contain passwords, tokens, connection strings or raw logs.</p>
</article></main></body></html>`,
);
console.log(`Quality dashboard: ${records.length} recorded run(s) -> dist/docs/quality.html`);
