// RTL readiness gate (ADR-0013): application code must use logical CSS
// (ms-/me-/ps-/pe-/start-/end-/border-s/rounded-s...) instead of physical
// left/right utilities, so Arabic can mirror the layout without refactoring.
// Allowed exceptions are marked inline with `rtl-ok` in a comment on the line.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..", "web", "src");
const PHYSICAL = /(?<![\w-])(-?(?:ml|mr|pl|pr|left|right|border-l|border-r|rounded-l|rounded-r|rounded-tl|rounded-tr|rounded-bl|rounded-br|text-left|text-right|float-left|float-right|scroll-ml|scroll-mr|scroll-pl|scroll-pr))-(?:\[|\d|px|auto|full|0|1\/2)/g;
const TEXT_ALIGN = /(?<![\w-])(?:text|float)-(?:left|right)(?![\w-])/g;
const DATA_SIDE = /data-\[side=(?:left|right)\]/; // positioning keyed to a side prop is fine

const problems = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      readFileSync(p, "utf8")
        .split(/\r?\n/)
        .forEach((line, i) => {
          if (line.includes("rtl-ok")) return;
          for (const m of line.matchAll(TEXT_ALIGN)) problems.push(`${relative(process.cwd(), p)}:${i + 1}: ${m[0]}`);
          for (const m of line.matchAll(PHYSICAL)) {
            // Classes scoped to an explicit side prop (sheet side="left") are direction-aware by design.
            const before = line.slice(Math.max(0, m.index - 24), m.index);
            if (DATA_SIDE.test(before + m[0])) continue;
            problems.push(`${relative(process.cwd(), p)}:${i + 1}: ${m[0]}`);
          }
        });
    }
  }
}
walk(root);
if (problems.length) {
  console.error(`Physical left/right utilities found (use logical ones, or mark with rtl-ok):\n${problems.join("\n")}`);
  process.exit(1);
}
console.log("Logical CSS check passed: no physical left/right utilities.");
