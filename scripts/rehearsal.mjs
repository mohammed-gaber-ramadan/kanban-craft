// What the rehearsals share: throwaway installations of Kanban Craft, each with its
// own folder, database server and ports, and made-up people who use them through the
// app's own interface. Used by rehearse-restore.mjs and rehearse-release-upgrade.mjs.
//
// Nothing here opens the database, the files or the settings of this project's own
// installation (only TC_PG_BIN, the place of the PostgreSQL programs, is read).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const exe = join(process.env.CARGO_TARGET_DIR ?? process.env.TC_TARGET_DIR ?? join(root, "target"), "release", "kanban-craft.exe");
const settings = existsSync(join(root, ".env")) ? readFileSync(join(root, ".env"), "utf8") : "";
export const pgBin = process.env.TC_PG_BIN || /^TC_PG_BIN=(.+)$/m.exec(settings)?.[1]?.trim() || join(root, ".tools", "pgsql", "bin");
for (const p of [exe, join(pgBin, "initdb.exe")]) if (!existsSync(p)) throw new Error(`Missing: ${p}`);

const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
export const work = join(root, "test-results", "restore", `${stamp}-${process.pid}`);
mkdirSync(work, { recursive: true });
const started = Date.now();
let passed = 0;
export const pass = (what) => {
  passed++;
  console.log(`PASS  ${String(Math.round((Date.now() - started) / 1000)).padStart(3)} s  ${what}`);
};
export function check(ok, what, detail = "") {
  if (!ok) throw new Error(`${what}${detail ? `\n${detail}` : ""}`);
  pass(what);
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sha = (data) => createHash("sha256").update(data).digest("hex");

// ------------------------------------------------------------ installations

const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("TC_") && k !== "PSModulePath" && k !== "CARGO_TARGET_DIR"));

export function run(program, args, { cwd, env, onOutput } = {}) {
  let child;
  const result = new Promise((done, fail) => {
    child = spawn(program, args, { cwd, env: { ...clean, TC_PG_BIN: pgBin, TC_LAUNCHER_NO_BROWSER: "1", ...env }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let text = "";
    for (const s of [child.stdout, child.stderr])
      s.on("data", (d) => {
        text += d;
        onOutput?.(text);
      });
    child.on("error", fail);
    child.on("exit", (code) => setTimeout(() => done({ code, text }), 100));
  });
  result.child = child;
  return result;
}

export class Installation {
  constructor(name, pgPort, port) {
    Object.assign(this, { name, pgPort, port, dir: join(work, name), base: `http://127.0.0.1:${port}` });
  }
  script(file, args = [], options = {}) {
    const p = run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(this.dir, "scripts", file), ...args], { cwd: this.dir, ...options });
    const noted = p.then((r) => {
      appendFileSync(join(work, "commands.log"), `\n===== ${this.name}: ${file} ${args.join(" ")} -> ${r.code}\n${r.text}`);
      return r;
    });
    noted.child = p.child;
    return noted;
  }
  async must(file, args) {
    const r = await this.script(file, args);
    if (r.code !== 0) throw new Error(`${this.name}: ${file} ${(args ?? []).join(" ")} failed (${r.code})\n${r.text.slice(-3000)}`);
    return r.text;
  }
  /** The settings a new installation starts with: other ports, and room for many sign-ins. */
  template(text) {
    writeFileSync(
      join(this.dir, ".env.example"),
      text
        .replace(/^TC_BIND=.*$/m, `TC_BIND=127.0.0.1:${this.port}`)
        .replace(/^TC_ALLOWED_ORIGINS=.*$/m, `TC_ALLOWED_ORIGINS=${this.base}`)
        .replace(/^TC_RATE_SIGNIN_PER_MINUTE_IP=.*$/m, "TC_RATE_SIGNIN_PER_MINUTE_IP=500")
        .replace(/^TC_RATE_SIGNIN_PER_MINUTE_ACCOUNT=.*$/m, "TC_RATE_SIGNIN_PER_MINUTE_ACCOUNT=100")
        .replace(/^TC_RATE_REGISTER_PER_HOUR_IP=.*$/m, "TC_RATE_REGISTER_PER_HOUR_IP=100"),
    );
  }
  /** A copy of a published package, which is only read. */
  async createFrom(folder) {
    cpSync(folder, this.dir, { recursive: true, filter: (f) => !/[\\/](\.data|\.env|\.tools)$/.test(f) });
    this.template(readFileSync(join(folder, ".env.example"), "utf8"));
    await this.setUp();
  }
  /** The folder of this version as a ready-made release, without any data. */
  async create() {
    this.programs();
    await this.setUp();
  }
  programs() {
    for (const d of ["scripts", "bin", "dist"]) mkdirSync(join(this.dir, d), { recursive: true });
    for (const s of ["common", "launch", "shutdown", "send-ctrl-c", "setup-db", "backup-db", "restore-db", "restore-from-app", "admin"]) copyFileSync(join(root, "scripts", `${s}.ps1`), join(this.dir, "scripts", `${s}.ps1`));
    copyFileSync(exe, join(this.dir, "bin", "kanban-craft.exe"));
    writeFileSync(join(this.dir, "dist", "index.html"), "<!doctype html><title>Kanban Craft</title>");
    const migrations = readdirSync(join(root, "migrations")).filter((f) => f.endsWith(".sql")).length;
    writeFileSync(join(this.dir, "release.json"), JSON.stringify({ name: "Kanban Craft", migrations }));
    this.template(readFileSync(join(root, ".env.example"), "utf8").split("# --- Tests")[0]);
  }
  async setUp() {
    const r = await this.script("setup-db.ps1", [], { env: { TC_PG_PORT: String(this.pgPort) } });
    if (r.code !== 0) throw new Error(`${this.name}: setup-db.ps1 failed\n${r.text}`);
    this.readEnv();
  }
  readEnv() {
    this.env = Object.fromEntries([...readFileSync(join(this.dir, ".env"), "utf8").matchAll(/^(TC_\w+)=(.*)$/gm)].map((m) => [m[1], m[2].trim()]));
    this.db = this.env.TC_DATABASE_URL.split("/").pop();
  }
  async start() {
    // Only one installation of a computer starts at a time.
    for (let i = 0; i < 20; i++) {
      if (!/already being started/.test(await this.must("launch.ps1"))) return;
      await sleep(1000);
    }
    throw new Error(`${this.name}: another installation was being started all the time`);
  }
  async stopApp() {
    const r = await run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ". .\\scripts\\common.ps1; Import-TcEnv; Stop-TcServer"], { cwd: this.dir });
    if (r.code !== 0) throw new Error(r.text);
  }
  async stopDatabase() {
    const r = await run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ". .\\scripts\\common.ps1; Import-TcEnv; Stop-TcPg"], { cwd: this.dir });
    if (r.code !== 0) throw new Error(r.text);
  }
  async tool(tool, args) {
    const r = await run(join(pgBin, `${tool}.exe`), ["-h", "127.0.0.1", "-p", String(this.pgPort), "-U", "postgres", ...args], { env: { PGPASSWORD: this.env.TC_PG_SUPERUSER_PASSWORD, PGTZ: "UTC" } });
    if (r.code !== 0) throw new Error(`${tool} ${args.join(" ")}\n${r.text}`);
    return r.text.trim();
  }
  sql = (text, db = this.db) => this.tool("psql", ["-X", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1", "-d", db, "-c", text]);
  databases = () => this.sql("select string_agg(datname, ' ' order by datname) from pg_database");
  async ready() {
    try {
      return (await fetch(`${this.base}/readyz`, { signal: AbortSignal.timeout(2000) })).ok;
    } catch {
      return false;
    }
  }
  /** A fingerprint of every row of every table. */
  async fingerprint() {
    const tables = (await this.sql("select relname from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace order by 1")).split(/\r?\n/);
    const one = (t) => `select '${t}|' || count(*) || ' ' || coalesce(md5(string_agg(h, '' order by h)), '-') from (select md5(x::text) as h from public."${t}" x) y`;
    const text = await this.sql(tables.map(one).join(" union all "));
    return Object.fromEntries(text.split(/\r?\n/).map((l) => l.split("|")));
  }
  files() {
    const dir = join(this.dir, ".data", "app", "attachments");
    const out = {};
    if (existsSync(dir))
      for (const ws of readdirSync(dir)) for (const f of readdirSync(join(dir, ws))) out[`${ws}/${f}`] = sha(readFileSync(join(dir, ws, f)));
    return out;
  }
  async dispose() {
    if (existsSync(join(this.dir, ".env"))) await this.script("shutdown.ps1");
  }
}

// ------------------------------------------------------------ people

export class Person {
  constructor(at, name, email, password) {
    Object.assign(this, { at, name, email, password, cookie: "" });
  }
  async raw(method, path, body, type = "application/json") {
    const data = body instanceof Uint8Array ? body : body === undefined ? undefined : JSON.stringify(body);
    const r = await fetch(`${this.at.base}/api/${path}`, { method, body: data, headers: { "X-TC-Request": "1", ...(data ? { "Content-Type": type } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}) } });
    const set = r.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    return r;
  }
  async call(method, path, body, type) {
    const r = await this.raw(method, path, body, type);
    const text = await r.text();
    if (!r.ok) throw new Error(`${this.name}: ${method} ${path} -> ${r.status} ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : null;
  }
  get = (path) => this.call("GET", path);
  async register(token) {
    const r = await this.call("POST", "auth/register", { email: this.email, display_name: this.name, password: this.password, ...(token ? { invite_token: token } : {}) });
    this.id = r.user.id;
    return this;
  }
  async signIn(at = this.at, password = this.password) {
    const p = Object.assign(new Person(at, this.name, this.email, password), { id: this.id });
    const r = await p.raw("POST", "auth/sign-in", { email: p.email, password });
    p.status = r.status;
    return p;
  }
}

export const PASS = "a rehearsal passphrase";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
/**
 * Several people, workspaces and kinds of content, all made up. `old`: only what
 * version 0.4.0 already had.
 */
export async function fill(A, { old = false } = {}) {
  const ada = await new Person(A, "Ada Archer", "ada@example.test", PASS).register();
  const make = async (who, path, body, key) => (await who.call("POST", path, body))[key].id;
  const ws = await make(ada, "workspaces", { name: "Harbour Studio" }, "workspace");
  const second = await make(ada, "workspaces", { name: "Allotment Club" }, "workspace");
  const invite = async (name, role, to = ws) => {
    const { token } = await ada.call("POST", `workspaces/${to}/invitations`, { role });
    return new Person(A, name, `${name.split(" ")[0].toLowerCase()}@example.test`, PASS).register(token);
  };
  const ben = await invite("Ben Baker", "admin");
  const cleo = await invite("Cleo Carter", "member");
  const dan = await invite("Dan Dyer", "member");
  const eve = await invite("Eve Ellis", "member");
  const own = await make(eve, "workspaces", { name: "Eve alone" }, "workspace");
  const ownBoard = await make(eve, `workspaces/${own}/boards`, { title: "Private notes" }, "board");
  await make(eve, `workspaces/${own}/boards/${ownBoard}/lists`, { title: "Notes" }, "list");

  const W = `workspaces/${ws}`;
  const board = await make(ada, `${W}/boards`, { title: "Boat relaunch", description: "Paint, rig and launch" }, "board");
  const secret = await make(ada, `${W}/boards`, { title: "Budget", visibility: "private" }, "board");
  const gone = await make(ada, `${W}/boards`, { title: "Last year" }, "board");
  await ada.call("POST", `${W}/boards/${gone}/archive`, {});
  await make(ada, `workspaces/${second}/boards`, { title: "Beds" }, "board");
  const b = `${W}/boards/${board}`;
  const lists = {};
  for (const title of ["Ideas", "Doing", "Done", "Old"]) lists[title] = await make(ada, `${b}/lists`, { title }, "list");
  const labels = {};
  for (const [name, color] of [["Paint", "blue"], ["Urgent", "red"]]) labels[name] = await make(ada, `${b}/labels`, { name, color }, "label");
  const cards = {};
  for (const [list, title] of [["Doing", "Paint the hull"], ["Doing", "Order sails – größe 7"], ["Ideas", "Name the boat"], ["Done", "Rent the slipway"], ["Ideas", "Forgotten idea"], ["Old", "From another time"]])
    cards[title] = await make(ada, `${b}/lists/${lists[list]}/cards`, { title }, "card");
  const hull = `${b}/cards/${cards["Paint the hull"]}`;
  await ada.call("PATCH", hull, { description: "Two coats.\n\n- blue\n- white", expected_version: 1 });
  for (const l of Object.values(labels)) await ada.call("PUT", `${hull}/labels/${l}`);
  for (const p of [ben, dan]) await ada.call("PUT", `${hull}/assignees/${p.id}`);
  await ada.call("PUT", `${hull}/dates`, { start_at: "2027-03-01T22:00:00Z", due_at: "2027-04-02T15:30:00Z", due_complete: false, reminder_minutes: 1440 });
  await ada.call("PUT", `${b}/cards/${cards["Order sails – größe 7"]}/dates`, { start_at: "2027-03-05T07:15:00Z", start_has_time: true, due_at: null, due_complete: false, reminder_minutes: null });
  await ada.call("PUT", `${hull}/priority`, { priority: 3 });
  const steps = (await ada.call("POST", `${hull}/checklists`, { title: "Steps" })).id;
  for (const text of ["Sand", "Prime", "Paint"]) {
    const item = (await ada.call("POST", `${hull}/checklists/${steps}/items`, { text })).id;
    if (text === "Sand") await ada.call("PATCH", `${hull}/checklist-items/${item}`, { done: true });
  }
  const stage = (await ada.call("POST", `${b}/fields`, { name: "Stage", kind: "dropdown", show_on_card: true, options: [{ id: "draft", label: "Draft", color: "sky" }, { id: "final", label: "Final", color: "green" }] })).field.id;
  const cost = (await ada.call("POST", `${b}/fields`, { name: "Cost", kind: "number", show_on_card: true })).field.id;
  await ada.call("PUT", `${hull}/fields/${stage}`, { value: "final" });
  await ada.call("PUT", `${hull}/fields/${cost}`, { value: 420 });
  for (const [who, body] of [[ben, "The blue has arrived."], [dan, "I can sand on Friday."], [eve, "Mind the wet slipway!"]]) await who.call("POST", `${hull}/comments`, { body });
  const files = {};
  const big = Buffer.alloc(300_000, 0);
  for (let i = 0; i < big.length; i++) big[i] = (i * 7919) & 255;
  for (const [name, type, data] of [["hull.png", "image/png", PNG], ["quote – maler.txt", "text/plain", Buffer.from("Maler: 420 €\n")], ["survey.bin", "application/octet-stream", big]])
    files[name] = { id: (await ada.call("POST", `${hull}/attachments/upload?name=${encodeURIComponent(name)}`, data, type)).id, sha: sha(data) };
  await ada.call("POST", `${hull}/attachments`, { url: "https://example.test/paint", name: "Paint chart" });
  await ada.call("POST", `${b}/cards/${cards["Forgotten idea"]}/archive`, {});
  await ada.call("POST", `${b}/lists/${lists.Old}/archive`, {});

  let link = null;
  if (!old) {
    await ben.call("PUT", "me/profile", { display_name: "Ben B. Baker", avatar_color: "green", avatar_initials: "BB", format_locale: "de-DE", time_zone: "Australia/Lord_Howe" });
    await ada.call("PUT", `${W}/retention`, { archived_days: 3650, activity_days: 3000, confirmed: true });
    await ada.call("PUT", "admin/installation", { security_log_days: 400 });
  }
  const token = (await ada.call("POST", "me/tokens", { name: "Rehearsal client", scopes: ["write"], workspace_ids: null, expires_in_days: 30 })).secret;
  if (!old) {
    // Somebody who left before the backup.
    await dan.call("POST", "me/deletion", { password: PASS, acknowledged: true, delete_workspaces: [] });
    link = /reset-password\/([\w-]+)/.exec(await A.must("admin.ps1", ["reset-link", "--email", ben.email]))[1];
  }
  return { ada, ben, cleo, dan, eve, ws, second, own, board, secret, cards, hull, b, files, token, link, lists };
}

/** Everything the app shows one person, without what belongs to a moment. */
export async function view(p, { old = false } = {}) {
  const out = { me: await p.get("me"), ...(old ? {} : { profile: await p.get("me/profile") }), workspaces: await p.get("workspaces") };
  for (const w of out.workspaces.workspaces) {
    const at = `workspaces/${w.id}`;
    const o = (out[w.name] = { detail: await p.get(at), members: await p.get(`${at}/members`), boards: await p.get(`${at}/boards`) });
    if (!old) {
      const retention = await p.raw("GET", `${at}/retention`);
      o.retention = retention.ok ? await retention.json() : retention.status;
    }
    for (const x of o.boards.boards) {
      const bd = `${at}/boards/${x.id}`;
      const full = { board: await p.get(bd), archived: await p.get(`${bd}/archived`), fields: await p.get(`${bd}/fields`), activity: await p.get(`${bd}/activity`), cards: {} };
      for (const c of full.board.board.cards) {
        const card = await p.get(`${bd}/cards/${c.id}`);
        const files = {};
        for (const a of card.extras.attachments) if (a.kind === "file") files[a.name] = sha(Buffer.from(await (await p.raw("GET", `${bd}/cards/${c.id}/attachments/${a.id}/file`)).arrayBuffer()));
        full.cards[c.title] = { card, more: await p.get(`${bd}/cards/${c.id}/more`), files };
      }
      o[x.title] = full;
    }
  }
  return out;
}
/** Where two answers differ, for the message. */
export function difference(a, b, path = "") {
  if (isDeepStrictEqual(a, b)) return "";
  if (a && b && typeof a === "object" && typeof b === "object") for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!isDeepStrictEqual(a[k], b[k])) return difference(a[k], b[k], `${path}/${k}`);
  return `${path}: ${JSON.stringify(a)?.slice(0, 200)} / ${JSON.stringify(b)?.slice(0, 200)}`;
}

/** Runs a rehearsal, then closes and removes what it made. The log stays. */
export async function rehearse(name, installations, main, extra = []) {
  let failure = null;
  try {
    await main();
  } catch (e) {
    failure = e;
  }
  await Promise.allSettled(installations.map((i) => i.dispose()));
  if (failure) {
    console.error(`\nFAIL  ${failure.message}\nFiles: ${work}`);
    process.exit(1);
  }
  if (!process.argv.includes("--keep")) for (const d of [...installations.map((i) => i.dir), ...extra]) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  console.log(`\n${name}: ${passed} checks passed in ${Math.round((Date.now() - started) / 1000)} seconds.`);
}
