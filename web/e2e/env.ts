import fs from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../..");
/** Which of several runs at the same time this is (scripts/e2e-parts.mjs). */
export const PART = Number(process.env.TC_E2E_PART ?? 1);
export const PORT = 8798 + (PART - 1);
/** A part's own test database: kanban_craft_e2e, kanban_craft_p2_e2e, … */
export const partDb = (name: string) => (PART > 1 ? name.replace(/_e2e$/, `_p${PART}_e2e`) : name);
/** Where the test server sends recovery emails; only account.spec.ts listens there. */
export const MAIL_PORT = 8825 + (PART - 1);
export const BASE_URL = `http://127.0.0.1:${PORT}`;

/** Reads the project's .env (written by scripts/setup-db.ps1) without extra dependencies. */
export function loadEnv(): Record<string, string> {
  const file = path.join(ROOT, ".env");
  const out: Record<string, string> = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i > 0) out[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^"|"$/g, "");
  }
  return out;
}

export const ADMIN = { name: "Avery Admin", email: "admin@example.test", password: "correct horse battery staple" };
export const MEMBER = { name: "Morgan Member", email: "member@example.test", password: "another long passphrase" };
