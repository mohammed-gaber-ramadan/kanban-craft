// Collects the English text of every v0.3.0 string from the web sources into
// web/src/locales/en/extra.json under "v3" (the on-demand string file).
// Strings are written in the code next to their key:
//   tt("fields.title", "Custom fields")            -> v3.fields.title
//   tt("x.cards", "{{count}} cards", { one: "{{count}} card", count }) -> also v3.x.cards_one
//   t("v3.toolbar.fields", { defaultValue: "Fields" }) -> v3.toolbar.fields
// Run: node scripts/sync-v3-strings.mjs [--check]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "web", "src");
const target = path.join(src, "locales", "en", "extra.json");
const check = process.argv.includes("--check");

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name)) files.push(p);
  }
})(src);

const str = String.raw`"((?:[^"\\]|\\.)*)"`;
const patterns = [
  new RegExp(String.raw`\btt\(\s*"([a-zA-Z0-9_.]+)",\s*` + str, "g"),
  new RegExp(String.raw`\bt\(\s*"v3\.([a-zA-Z0-9_.]+)",\s*\{\s*defaultValue:\s*` + str, "g"),
];

const found = new Map();
for (const f of files) {
  const text = fs.readFileSync(f, "utf8");
  for (const re of patterns)
    for (const m of text.matchAll(re)) {
      const value = JSON.parse(`"${m[2]}"`);
      const prev = found.get(m[1]);
      if (prev !== undefined && prev !== value) {
        console.error(`Different texts for v3.${m[1]}:\n  ${prev}\n  ${value}\n  (${path.relative(root, f)})`);
        process.exitCode = 1;
      }
      found.set(m[1], value);
    }
}

for (const f of files)
  for (const m of fs.readFileSync(f, "utf8").matchAll(new RegExp(String.raw`\btt\(\s*"([a-zA-Z0-9_.]+)",\s*` + str + String.raw`,\s*\{\s*one:\s*` + str, "g")))
    found.set(`${m[1]}_one`, JSON.parse(`"${m[3]}"`));

const extra = JSON.parse(fs.readFileSync(target, "utf8"));
const v3 = {};
for (const key of [...found.keys()].sort()) {
  const parts = key.split(".");
  let node = v3;
  for (const p of parts.slice(0, -1)) {
    if (typeof node[p] === "string") {
      console.error(`Key v3.${key} collides with a string at ${p}`);
      process.exitCode = 1;
      node[p] = {};
    }
    node = node[p] ??= {};
  }
  const leaf = parts.at(-1);
  if (typeof node[leaf] === "object") {
    console.error(`Key v3.${key} collides with a group`);
    process.exitCode = 1;
  }
  node[leaf] = found.get(key);
}

const before = JSON.stringify(extra.v3 ?? {});
extra.v3 = v3;
if (check) {
  if (before !== JSON.stringify(v3)) {
    console.error("web/src/locales/en/extra.json is out of date: run node scripts/sync-v3-strings.mjs");
    process.exitCode = 1;
  } else console.log(`v3 strings up to date (${found.size}).`);
} else {
  fs.writeFileSync(target, JSON.stringify(extra, null, 2) + "\n");
  console.log(`Wrote ${found.size} v3 strings to ${path.relative(root, target)}.`);
}
