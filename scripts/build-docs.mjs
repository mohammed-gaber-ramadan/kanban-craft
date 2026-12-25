// Renders the project documents (docs/phase-0, docs/adr, docs/guides, docs/reports) into a small
// static site in dist/docs/, served by the app at /docs/.
// Uses only Node's standard library: Phase 0 forbids installing dependencies.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, existsSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// TC_DOCS_OUT writes the site somewhere else (the release package's own folder).
const distDir = process.env.TC_DOCS_OUT || join(root, "dist", "docs");

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const slug = (t) => t.toLowerCase().replace(/[`*]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ---- page list -------------------------------------------------------------------------------
const listMd = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")).sort() : []);
const phaseDir = join(root, "docs", "phase-0");
const adrDir = join(root, "docs", "adr");
const guidesDir = join(root, "docs", "guides");
const reportsDir = join(root, "docs", "reports");

const pageName = (file) => (file === "00-executive-summary.md" ? "index.html" : file.replace(/\.md$/, ".html"));
const titleOf = (md) => (md.match(/^#\s+(.+)$/m)?.[1] ?? "Untitled").replace(/[`*]/g, "");

// TC_DOCS_RELEASE=<version> builds the documents for a distributable package:
// the internal phase reports, the project history and the quality dashboard
// (which describe this installation and its owner's data) are left out.
const release = process.env.TC_DOCS_RELEASE || "";

const pages = [];
for (const f of release ? [] : listMd(reportsDir)) {
  const md = readFileSync(join(reportsDir, f), "utf8");
  pages.push({ file: f, out: f.replace(/\.md$/, ".html"), md, title: titleOf(md), group: "Reports" });
}
for (const f of listMd(guidesDir)) {
  // The developer set-up guide (test databases, toolchains) is not for a release package.
  if (release && f === "local-development.md") continue;
  const md = readFileSync(join(guidesDir, f), "utf8");
  pages.push({ file: f, out: f.replace(/\.md$/, ".html"), md, title: titleOf(md), group: "Guides" });
}
for (const f of listMd(phaseDir)) {
  if (release && f.includes("initiation")) continue;
  const md = readFileSync(join(phaseDir, f), "utf8");
  pages.push({ file: f, out: pageName(f), md, title: titleOf(md), group: f.includes("initiation") ? "History" : "Phase 0" });
}
for (const f of listMd(adrDir)) {
  const md = readFileSync(join(adrDir, f), "utf8");
  pages.push({ file: f, out: pageName(f), md, title: titleOf(md), group: "Decisions (ADRs)" });
}
const groupOrder = ["Phase 0", "Reports", "Guides", "Decisions (ADRs)", "History"];
pages.sort((a, b) => groupOrder.indexOf(a.group) - groupOrder.indexOf(b.group) || a.file.localeCompare(b.file));
const known = new Set(pages.map((p) => p.file));

// ---- markdown --------------------------------------------------------------------------------
function link(href) {
  if (/^[a-z]+:/i.test(href) || href.startsWith("#")) return href;
  const [path, hash] = href.split("#");
  const file = basename(path);
  if (file.endsWith(".md") && known.has(file)) return pageName(file) + (hash ? `#${hash}` : "");
  if (path.endsWith("adr/") || path.endsWith("adr")) return "0001-record-architecture-decisions.html";
  return href;
}

function inline(text) {
  const codes = [];
  let s = text.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(esc(c)) - 1}\u0000`);
  s = esc(s)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, h) => {
      const target = link(h.replace(/&amp;/g, "&"));
      // A release leaves some documents out: links to them become plain text.
      return release && target.split("#")[0].endsWith(".md") ? t : `<a href="${target}">${t}</a>`;
    });
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}

const LIST_RE = /^\s*([-*]|\d+\.)\s+/;
function render(md, toc) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  const splitRow = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith("```")) {
      const lang = line.slice(3).trim();
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) buf.push(lines[i++]);
      i++;
      const label = lang ? `<span class="lang">${esc(lang)}</span>` : "";
      out.push(`<pre>${label}<code>${esc(buf.join("\n"))}</code></pre>`);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      const id = slug(h[2]);
      if (level === 2 || level === 3) toc.push({ level, id, text: h[2].replace(/[`*]/g, "") });
      out.push(`<h${level} id="${id}">${inline(h[2])}</h${level}>`);
      i++;
      continue;
    }
    if (/^---+\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
    if (line.trim().startsWith("|") && i + 1 < lines.length && /^\s*\|?[\s:|-]+$/.test(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(splitRow(lines[i++]));
      out.push(
        `<div class="table"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>` +
          rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("") +
          "</tbody></table></div>"
      );
      continue;
    }
    if (line.startsWith(">")) {
      const buf = [];
      while (i < lines.length && lines[i].startsWith(">")) buf.push(lines[i++].replace(/^>\s?/, ""));
      out.push(`<blockquote>${inline(buf.join(" "))}</blockquote>`);
      continue;
    }
    if (LIST_RE.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items = [];
      while (i < lines.length && LIST_RE.test(lines[i])) {
        let item = lines[i++].replace(LIST_RE, "");
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !LIST_RE.test(lines[i])) item += " " + lines[i++].trim();
        items.push(`<li>${inline(item)}</li>`);
      }
      out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|>|\|)/.test(lines[i]) && !LIST_RE.test(lines[i])) buf.push(lines[i++]);
    if (buf.length === 0) buf.push(lines[i++]);
    out.push(`<p>${inline(buf.join(" "))}</p>`);
  }
  return out.join("\n");
}

// ---- layout ----------------------------------------------------------------------------------
const CSS = `
:root{--bg:#F6F5F1;--surface:#fff;--lane:#ECEAE3;--fg:#1B2130;--muted:#5E6678;--border:#E1DED5;--primary:#4453C7;--accent:#2E8B6E;--radius:12px}
@media (prefers-color-scheme:dark){:root{--bg:#14161C;--surface:#1C1F27;--lane:#22262F;--fg:#E7E9EE;--muted:#9BA3B4;--border:#2C313C;--primary:#7D8BF2;--accent:#4CC29C}}
*{box-sizing:border-box}
html{scroll-padding-block-start:72px}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 ui-sans-serif,system-ui,"Segoe UI",Roboto,"Noto Sans","Noto Sans Arabic",Arial,sans-serif}
a{color:var(--primary)}
.top{position:sticky;inset-block-start:0;z-index:3;background:var(--surface);border-block-end:1px solid var(--border);padding-block:10px;padding-inline:16px;display:flex;gap:12px;align-items:center}
.mark{inline-size:28px;block-size:28px;display:grid;grid-template-columns:1fr 1fr;gap:3px;padding:4px;border-radius:8px;background:var(--primary)}
.mark i{display:block;border-radius:2px;background:#fff;opacity:.9}.mark i:nth-child(2){opacity:.6}.mark i:nth-child(3){opacity:.75}.mark i:nth-child(4){opacity:.45}
.brand{font-weight:600;font-size:15px;color:var(--fg);text-decoration:none}
.status{margin-inline-start:auto;font-size:12px;color:var(--muted);background:var(--lane);border-radius:999px;padding-block:3px;padding-inline:10px}
.menu{display:none;margin-inline-start:8px;background:none;border:1px solid var(--border);border-radius:6px;color:var(--fg);font:inherit;padding-block:4px;padding-inline:10px;cursor:pointer}
.wrap{display:grid;grid-template-columns:270px minmax(0,1fr) 220px;gap:28px;max-inline-size:1440px;margin-inline:auto;padding:24px 16px}
.side,.toc{position:sticky;inset-block-start:72px;align-self:start;max-block-size:calc(100vh - 92px);overflow:auto;font-size:13.5px}
.side h4,.toc h4{margin-block:16px 6px;margin-inline:10px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.side a,.toc a{display:block;color:var(--muted);text-decoration:none;padding-block:4px;padding-inline:10px;border-radius:6px}
.side a:hover,.toc a:hover{background:var(--lane);color:var(--fg)}
.side a[aria-current]{background:var(--lane);color:var(--fg);font-weight:600;box-shadow:inset 3px 0 0 var(--primary)}
[dir=rtl] .side a[aria-current]{box-shadow:inset -3px 0 0 var(--primary)}
.toc a.l3{padding-inline-start:22px;font-size:12.5px}
article{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding-block:28px;padding-inline:36px;min-inline-size:0}
h1{font-size:27px;line-height:1.25;margin-block:0 12px}
h2{font-size:21px;margin-block:34px 10px;padding-block-start:14px;border-block-start:1px solid var(--border)}
h3{font-size:17px;margin-block:22px 8px}
code{font:12.5px/1.5 ui-monospace,Consolas,monospace;background:var(--bg);border:1px solid var(--border);border-radius:4px;padding-block:1px;padding-inline:4px}
pre{position:relative;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:14px;overflow:auto}
pre code{border:0;padding:0;background:none}
pre .lang{position:absolute;inset-block-start:6px;inset-inline-end:10px;font-size:11px;color:var(--muted)}
blockquote{margin-block:16px;margin-inline:0;padding-block:10px;padding-inline:16px;border-inline-start:4px solid var(--primary);background:var(--bg);border-radius:6px;color:var(--muted)}
.table{overflow-x:auto;margin-block:12px}
table{border-collapse:collapse;inline-size:100%;font-size:13.5px}
th,td{border:1px solid var(--border);padding-block:7px;padding-inline:10px;text-align:start;vertical-align:top}
th{background:var(--bg)}
hr{border:0;border-block-start:1px solid var(--border);margin-block:24px}
.pager{display:flex;justify-content:space-between;gap:12px;margin-block-start:32px;padding-block-start:16px;border-block-start:1px solid var(--border);font-size:14px}
@media (max-width:1180px){.wrap{grid-template-columns:250px minmax(0,1fr)}.toc{display:none}}
@media (max-width:820px){.wrap{grid-template-columns:1fr;padding:12px}.side{display:none;position:static;max-block-size:none;background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding-block-end:8px}.side.open{display:block}.menu{display:inline-block}article{padding-block:20px;padding-inline:16px}.status{display:none}}
`;

function layout(page, idx) {
  const toc = [];
  const body = render(page.md, toc);
  const groups = [...new Set(pages.map((p) => p.group))];
  const side = groups
    .map(
      (g) =>
        `<h4>${esc(g)}</h4>` +
        pages
          .filter((p) => p.group === g)
          .map((p) => `<a href="${p.out}"${p === page ? ' aria-current="page"' : ""}>${esc(p.title.replace(/^(Kanban|Trello) Craft — /, ""))}</a>`)
          .join("")
    )
    .join("");
  const tocHtml = toc.length
    ? `<h4>On this page</h4>${toc.map((t) => `<a class="l${t.level}" href="#${t.id}">${esc(t.text)}</a>`).join("")}`
    : "";
  const prev = pages[idx - 1];
  const next = pages[idx + 1];
  const pager = `<nav class="pager" aria-label="Pages">${prev ? `<a href="${prev.out}">← ${esc(prev.title)}</a>` : "<span></span>"}${next ? `<a href="${next.out}">${esc(next.title)} →</a>` : "<span></span>"}</nav>`;
  return `<!doctype html>
<html lang="en" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(page.title)} · Kanban Craft</title>
<link rel="stylesheet" href="docs.css">
</head>
<body>
<header class="top">
  <span class="mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
  <a class="brand" href="index.html">Kanban Craft · Docs</a>
  <button class="menu" type="button" aria-expanded="false" aria-controls="side">Documents</button>
  <span class="status">${release ? `Version ${esc(release)}` : "Kanban Craft v0.4.0 Alpha · Development build"}</span> <a class="status" href="../index.html">Open the app</a>
</header>
<div class="wrap">
  <nav class="side" id="side" aria-label="Documents">${release ? "" : '<h4>Quality</h4><a href="quality.html">Quality dashboard</a>'}${side}</nav>
  <main><article>${body}${pager}</article></main>
  <nav class="toc" aria-label="On this page">${tocHtml}</nav>
</div>
<script src="docs.js" defer></script>
</body>
</html>
`;
}

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });
pages.forEach((p, i) => writeFileSync(join(distDir, p.out), layout(p, i)));
// External CSS/JS so the pages work under the app's strict Content-Security-Policy.
writeFileSync(join(distDir, "docs.css"), CSS);
writeFileSync(
  join(distDir, "docs.js"),
  "const b=document.querySelector('.menu'),s=document.getElementById('side');" +
    "b.addEventListener('click',()=>{const o=s.classList.toggle('open');b.setAttribute('aria-expanded',String(o));});\n",
);
console.log(`Built ${pages.length} documentation pages into ${release ? distDir : "dist/docs/"}.`);

// Recreate the dashboard after the documentation output directory is rebuilt.
if (!release) await import("./quality-dashboard.mjs");
