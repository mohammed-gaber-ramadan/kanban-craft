import fs from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../..");
export const PORT = 8798;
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
