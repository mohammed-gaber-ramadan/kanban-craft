// The test database of this run, for what no page can do: moving time.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { loadEnv, partDb, ROOT } from "./env";

const env = loadEnv();
/** Only for moving time in this run's own test database. */
export const sql = (text: string) => run("-c", text);
/** A file of statements, all of them or none. */
export const sqlFile = (file: string) => run("-1", "-f", file);

function run(...what: string[]): string {
  const db = partDb(env.TC_E2E_DATABASE_URL ?? "").split("/").pop()!.split("?")[0]!;
  if (!db.endsWith("_e2e")) throw new Error(`not a test database: ${db}`);
  const bin = process.env.TC_PG_BIN ?? env.TC_PG_BIN ?? path.join(ROOT, ".tools", "pgsql", "bin");
  const r = spawnSync(path.join(bin, process.platform === "win32" ? "psql.exe" : "psql"), ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", env.TC_PG_PORT ?? "54329", "-U", "postgres", "-d", db, ...what], {
    env: { ...process.env, PGPASSWORD: env.TC_PG_SUPERUSER_PASSWORD },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}
