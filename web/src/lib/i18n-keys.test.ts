// Screens that don't import "@/lib/i18n-extra" must find every string they use
// in the always-loaded common.json, or a raw key (e.g. "access.button") shows on
// the first board load. Also checks that on-demand keys exist somewhere.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import common from "@/locales/en/common.json";
import extra from "@/locales/en/extra.json";

type Tree = { [k: string]: string | Tree };
const SRC = path.resolve(__dirname, "..");

function has(tree: Tree, key: string): boolean {
  let node: string | Tree | undefined = tree;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null) return false;
    node = node[part];
  }
  if (node !== undefined) return true;
  // Plural forms: t("x.count", { count }) resolves x.count_one / x.count_other.
  const last = key.split(".").pop()!;
  const parent = key.split(".").slice(0, -1).reduce<Tree | string | undefined>((n, p) => (typeof n === "object" ? n[p] : undefined), tree);
  return typeof parent === "object" && (`${last}_one` in parent || `${last}_other` in parent);
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.(ts|tsx)$/.test(e.name) ? [full] : [];
  });
}

const keyPattern = /\bt\(\s*"([a-zA-Z][\w]*(?:\.[\w]+)+)"/g;

describe("translation keys", () => {
  const files = sources(SRC).map((file) => ({ file, text: fs.readFileSync(file, "utf8") }));

  it("screens without on-demand strings only use always-loaded keys", () => {
    const missing: string[] = [];
    for (const { file, text } of files) {
      if (text.includes("i18n-extra")) continue;
      for (const m of text.matchAll(keyPattern)) {
        if (!has(common as Tree, m[1]!)) missing.push(`${path.relative(SRC, file)}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("every literal key exists in one of the string files", () => {
    const missing: string[] = [];
    for (const { file, text } of files) {
      for (const m of text.matchAll(keyPattern)) {
        if (!has(common as Tree, m[1]!) && !has(extra as Tree, m[1]!)) missing.push(`${path.relative(SRC, file)}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
