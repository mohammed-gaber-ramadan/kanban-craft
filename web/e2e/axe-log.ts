// What axe found, for the reports. Several groups of tests run at the same time
// (scripts/e2e-parts.mjs), so each writes a file of its own, and whole files only:
// one group never reads or overwrites what another is writing. The runner puts
// them together in axe-results.json when all of them are done.
import fs from "node:fs";
import path from "node:path";
import type AxeBuilder from "@axe-core/playwright";
import { PART, ROOT } from "./env";

type AxeResults = Awaited<ReturnType<AxeBuilder["analyze"]>>;
const FOLDER = path.join(ROOT, "test-results", "axe");
const FILE = path.join(FOLDER, `part-${PART}.json`);

export function keepAxe(name: string, result: Pick<AxeResults, "passes" | "violations">) {
  fs.mkdirSync(FOLDER, { recursive: true });
  const all = fs.existsSync(FILE) ? (JSON.parse(fs.readFileSync(FILE, "utf8")) as Record<string, unknown>) : {};
  all[name] = {
    passes: result.passes.length,
    violations: result.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, targets: v.nodes.map((n) => n.target.join(" ")) })),
  };
  const next = `${FILE}.${process.pid}`;
  fs.writeFileSync(next, JSON.stringify(all, null, 2));
  fs.renameSync(next, FILE);
}
