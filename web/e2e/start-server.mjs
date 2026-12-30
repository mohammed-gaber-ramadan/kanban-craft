// Playwright web server: resets the dedicated end-to-end database, then runs
// the native Kanban Craft server against it (migrations run on start).
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
// Several runs at the same time (scripts/e2e-parts.mjs): each has its own port,
// database and data folder.
const PART = Number(process.env.TC_E2E_PART ?? 1);
if (!Number.isInteger(PART) || PART < 1 || PART > 9) throw new Error("TC_E2E_PART must be 1 to 9");
const PORT = process.env.TC_E2E_PORT ?? String(8797 + PART);
const ofPart = (url) => (PART > 1 ? (url ?? "").replace(/_e2e(?=$|\?)/, `_p${PART}_e2e`) : url);

function loadEnv() {
  const out = {};
  const file = process.env.TC_E2E_ENV_FILE ?? path.join(ROOT, ".env");
  if (!fs.existsSync(file)) throw new Error("No .env: run scripts\\setup-db.ps1 first");
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i > 0) out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return out;
}

const env = loadEnv();
for (const name of ["TC_E2E_DATABASE_URL", "TC_E2E_DATABASE_OWNER_URL"]) env[name] = ofPart(env[name]);
const pgBin = process.env.TC_PG_BIN ?? env.TC_PG_BIN ?? path.join(ROOT, ".tools", "pgsql", "bin");
const psql = path.join(pgBin, process.platform === "win32" ? "psql.exe" : "psql");
// The test database named in .env (kanban_craft_e2e for new set-ups; older
// ones keep the name they were created with). Never the application database.
const dbName = (url) => (url ?? "").split("/").pop().split("?")[0];
const e2eDb = dbName(env.TC_E2E_DATABASE_URL);
if (!/^[A-Za-z0-9_]+$/.test(e2eDb) || !e2eDb.endsWith("_e2e") || e2eDb === dbName(env.TC_DATABASE_URL)) {
  throw new Error(`TC_E2E_DATABASE_URL must name a separate *_e2e test database (got "${e2eDb}")`);
}
// TC_E2E_LOCALE (e.g. en_US.UTF-8) runs the tests on a database with that
// collation instead of the server's own, to check that nothing depends on it.
const locale = process.env.TC_E2E_LOCALE ?? "";
if (!/^[A-Za-z0-9_.-]*$/.test(locale)) throw new Error(`TC_E2E_LOCALE is not a locale name (got "${locale}")`);
const withLocale = locale ? ` template template0 encoding 'UTF8' locale '${locale}'` : "";
// TC_E2E_KEEP=1 restarts on the database an earlier start made.
const reset = process.env.TC_E2E_KEEP === "1" ? { status: 0 } : spawnSync(
  psql,
  [
    "-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", env.TC_PG_PORT ?? "54329", "-U", "postgres", "-d", "postgres",
    "-c", `drop database if exists ${e2eDb} with (force)`,
    "-c", `create database ${e2eDb} owner tc_owner${withLocale}`,
  ],
  { env: { ...process.env, PGPASSWORD: env.TC_PG_SUPERUSER_PASSWORD }, stdio: "inherit" },
);
if (reset.status !== 0) throw new Error("could not reset the e2e database (is PostgreSQL running? scripts\\db-start.ps1)");

const targetDir = process.env.CARGO_TARGET_DIR ?? path.join(ROOT, "target");
const release = path.join(targetDir, "release", process.platform === "win32" ? "kanban-craft.exe" : "kanban-craft");
const debug = path.join(targetDir, "debug", process.platform === "win32" ? "kanban-craft.exe" : "kanban-craft");
// TC_E2E_EXE picks a specific build (e.g. a debug build while the release
// program is in use by a running instance).
const exe = process.env.TC_E2E_EXE ?? (fs.existsSync(release) ? release : debug);
if (!fs.existsSync(exe)) throw new Error("Build the server first: cargo build --release -p tc-app");

// A made-up installation folder for the Backups page: the scripts in it are
// stand-ins, so that no test ever backs up or replaces a real database.
const home = path.join(ROOT, ".data", `e2e-home-${PART}`);
fs.rmSync(home, { recursive: true, force: true });
fs.mkdirSync(path.join(home, "scripts"), { recursive: true });
fs.cpSync(path.join(ROOT, "crates", "tc-http", "tests", "common", "backup-standin"), path.join(home, "scripts"), { recursive: true });
fs.writeFileSync(path.join(home, ".env"), `TC_DATABASE_URL=${env.TC_E2E_DATABASE_URL}\n`);

const child = spawn(exe, ["serve"], {
  cwd: ROOT,
  stdio: "inherit",
  env: {
    ...process.env,
    TC_ENV: "test",
    TC_BIND: `127.0.0.1:${PORT}`,
    TC_ALLOWED_ORIGINS: `http://127.0.0.1:${PORT}`,
    TC_DATABASE_URL: env.TC_E2E_DATABASE_URL,
    TC_DATABASE_OWNER_URL: env.TC_E2E_DATABASE_OWNER_URL,
    TC_BACKUPS: "true",
    TC_BACKUP_HOME: home,
    TC_WEB_DIR: "dist",
    TC_DATA_DIR: PART > 1 ? `.data/e2e-${PART}` : ".data/e2e",
    // Never OpenAI's program or service, unless a script asks for them.
    TC_TUNNEL_PROGRAM: process.env.TC_TUNNEL_PROGRAM ?? `${process.execPath}|${path.join(import.meta.dirname, "fake-tunnel.mjs")}`,
    TC_TUNNEL_SERVICE: process.env.TC_TUNNEL_SERVICE ?? "http://127.0.0.1:9",
    // agent.spec.ts puts a stand-in there. Pictures show the real thing, unused.
    TC_PERSONAL_AI_SERVICE: process.env.TC_HELP_SHOTS || process.env.TC_README_SHOTS ? "" : `http://127.0.0.1:${8844 + PART}`,
    // organization-claude.spec.ts puts a stand-in there.
    TC_CLAUDE_SERVICE: process.env.TC_HELP_SHOTS || process.env.TC_README_SHOTS ? "" : `http://127.0.0.1:${8864 + PART}`,
    TC_COOKIE_SECURE: "false",
    TC_LOG_FORMAT: "json",
    TC_LOG: "warn,tc_http=warn",
    TC_RATE_SIGNIN_PER_MINUTE_IP: "1000",
    TC_RATE_SIGNIN_PER_MINUTE_ACCOUNT: "1000",
    TC_RATE_REGISTER_PER_HOUR_IP: "1000",
    // Recovery emails go to account.spec.ts, on this computer (env.ts: MAIL_PORT).
    // The pictures for the README and the Help Center show an installation without one.
    TC_SMTP_HOST: process.env.TC_HELP_SHOTS || process.env.TC_README_SHOTS ? "" : "127.0.0.1",
    TC_SMTP_PORT: String(8824 + PART),
    TC_SMTP_SECURITY: "none",
    TC_MAIL_FROM: "Kanban Craft <kanban@example.test>",
    TC_PUBLIC_URL: "",
  },
});
const stop = () => child.kill();
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("disconnect", stop);
process.on("exit", stop);
child.on("exit", (code) => process.exit(code ?? 0));
