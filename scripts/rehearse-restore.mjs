// Proves that a backup can be loaded, not only made.
//
// Builds two throwaway installations, each with its own folder, database server and
// ports, fills the first with made-up people and work, backs it up with
// scripts/backup-db.ps1 and loads the backup with scripts/restore-db.ps1:
// into the second (a "new computer") and over the first. Then it compares what
// everybody sees, value by value and file by file, and signs in, opens, edits and
// uploads. Broken, incomplete, foreign, newer and interrupted cases must fail
// without changing anything.
//
// It never opens the database, the files or the settings of this project's own
// installation; it only runs its programs from copies.
//
//   node scripts/rehearse-restore.mjs [--keep]
//
// Needs the release build (TC_TARGET_DIR or target), PostgreSQL 16+ and Windows.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { check, difference, fill, Installation, PASS, pass, Person, pgBin, rehearse, run, sha, sleep, view, work } from "./rehearsal.mjs";

const A = new Installation("first-computer", 15461, 8791);
const B = new Installation("new-computer", 15462, 8792);
let seed;
const mcp = (at, secret) =>
  fetch(`${at.base}/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "rehearsal", version: "1" } } }),
  }).then((r) => r.status);

const claudeIsCleared = async (at) => (await at.sql(`select not enabled and not is_default
  and credential is null and key_hint is null and key_set_at is null and verified_at is null
  from ai_system_provider where provider = 'claude_api'`)) === "t";

// ------------------------------------------------------------ the rehearsal

async function main() {
  await Promise.all([A.create(), B.create()]);
  await Promise.all([A.start()]);
  seed = await fill(A);
  const people = ["ada", "ben", "cleo", "eve"];
  const before = {};
  for (const who of people) before[who] = await view(seed[who]);
  // Seed a disposable credential reference without creating a key or calling any provider.
  await A.sql(`update ai_system_provider set enabled = true, is_default = true,
    credential = '00000000-0000-0000-0000-000000000001', key_hint = 'TEST',
    key_set_at = now(), verified_at = now() where provider = 'claude_api'`);
  check(!(await claudeIsCleared(A)), "The source database has an enabled Organization Claude configuration");
  const text = await A.must("backup-db.ps1", ["-Label", "rehearsal"]);
  const made = await A.fingerprint();
  const files = A.files();
  check(/Backup verified/.test(text) && Object.keys(files).length === 3, `Backup made while the app runs: ${Object.keys(made).length} tables, ${Object.values(made).reduce((n, v) => n + parseInt(v), 0)} rows, 3 uploaded files`);
  const folder = join(A.dir, ".data", "backups");
  const name = readdirSync(folder).find((f) => f.endsWith(".dump")).slice(0, -5);
  const dump = join(folder, `${name}.dump`);
  const note = JSON.parse(readFileSync(join(folder, `${name}.json`), "utf8"));
  check(note.attachments.count === 3 && note.dump.sha256 === sha(readFileSync(dump)) && note.verified === true, "The note beside it names the files, their checksums and the version");

  // After the backup: things that must be gone, back, or stay gone.
  const { ada, ben, cleo, eve } = seed;
  await eve.call("POST", "me/deletion", { password: PASS, acknowledged: true, delete_workspaces: [seed.own] });
  await ben.call("POST", "me/password", { current_password: PASS, new_password: "a newer passphrase", revoke_integrations: false });
  await ada.call("POST", `${seed.b}/lists/${seed.lists.Doing}/cards`, { title: "Added after the backup" });
  await ada.call("DELETE", `${seed.hull}/attachments/${seed.files["survey.bin"].id}`);
  await sleep(300);

  // --- a new computer, at the same time as the broken backups on the first
  const elsewhere = (async () => {
    const there = join(B.dir, "from-the-other-computer");
    cpSync(folder, there, { recursive: true });
    const copy = join(there, `${name}.dump`);
    const r = await B.script("restore-db.ps1", ["-Backup", copy, "-InPlace", "-ConfirmDatabase", B.db, "-EndIntegrations"]);
    check(r.code === 0, "New computer: the backup loads into a fresh installation with other passwords", r.text.slice(-3000));
    const loaded = await B.fingerprint();
    // Restore ends sessions and integrations, resets the system provider, and records the restore.
    const meant = ["sessions", "password_resets", "oauth_codes", "access_tokens", "security_events", "ai_system_provider"];
    const differs = Object.keys(made).filter((t) => made[t] !== loaded[t] && !meant.includes(t));
    check(differs.length === 0 && Object.keys(loaded).length === Object.keys(made).length, `New computer: every value in ${Object.keys(made).length - meant.length} tables outside restore-managed state is the same`, differs.join(", "));
    check(await claudeIsCleared(B), "New computer: Organization Claude is disabled and its credential reference is cleared");
    check(isDeepStrictEqual(B.files(), files), "New computer: every uploaded file is there with the same checksum");
    check(!(await B.databases()).includes("_before_restore_"), "New computer: the empty database from its setup is not kept");
    await B.start();
    for (const who of people) {
      const p = await seed[who].signIn(B);
      check(p.status === 200, `New computer: ${p.name} signs in with the password from the backup`);
      const now = await view(p);
      check(isDeepStrictEqual(now, before[who]), `New computer: ${p.name} sees the same workspaces, boards, cards, members, fields, comments, files, history and settings`, difference(before[who], now));
    }
    const a = await ada.signIn(B);
    const c = await cleo.signIn(B);
    check((await c.raw("GET", `workspaces/${seed.ws}/boards/${seed.secret}`)).status === 404 && (await c.raw("GET", `workspaces/${seed.second}`)).status === 404 && (await c.raw("GET", `workspaces/${seed.ws}/retention`)).status >= 400, "New computer: a member still can't open the private board, another workspace or the retention settings");
    check((await seed.dan.signIn(B)).status === 401, "New computer: an account deleted before the backup stays deleted");
    const oldCookie = Object.assign(new Person(B, "Old browser", "", ""), { cookie: ada.cookie });
    check((await oldCookie.raw("GET", "me")).status === 401, "New computer: sessions in the backup don't work");
    const link = await a.call("POST", "auth/password-reset/check", { token: seed.link });
    check(link.state !== "valid", `New computer: a recovery link in the backup doesn't work (${link.state})`);
    check((await mcp(B, seed.token)) === 401, "New computer: with -EndIntegrations, access tokens in the backup don't work");
    const card = await a.call("POST", `${seed.b}/lists/${seed.lists.Doing}/cards`, { title: "Written after the restore" });
    await a.call("PATCH", `${seed.b}/cards/${card.card.id}`, { description: "It works.", expected_version: card.card.version });
    const up = await a.call("POST", `${seed.b}/cards/${card.card.id}/attachments/upload?name=new.txt`, Buffer.from("new"), "text/plain");
    const back = await a.raw("GET", `${seed.b}/cards/${card.card.id}/attachments/${up.id}/file`);
    check((await back.text()) === "new", "New computer: creating and editing a card and uploading a file work");
    const log = await a.get("admin/security-events");
    check(JSON.stringify(log).includes("backup_restored"), "New computer: the security activity log shows that a backup was restored");

    // A crash in the middle of the exchange: files already moved, databases not yet.
    await B.stopApp();
    const data = join(B.dir, ".data", "app");
    const filesNow = B.files();
    renameSync(join(data, "attachments"), join(data, "attachments-before-restore-x"));
    mkdirSync(join(data, "attachments"));
    mkdirSync(join(data, "restoring-x"));
    writeFileSync(join(B.dir, ".data", "restore-journal.json"), JSON.stringify({ old_database: `${B.db}_before_restore_x`, files: join(data, "attachments"), new_files: join(data, "restoring-x", "attachments"), old_files: join(data, "attachments-before-restore-x"), had_files: true }));
    await B.start();
    check(isDeepStrictEqual(B.files(), filesNow) && !existsSync(join(B.dir, ".data", "restore-journal.json")), "New computer: after a crash in the middle of the exchange, starting the app goes back to the data from before");
  })();
  elsewhere.catch(() => {});

  const unchanged = async (state, what) => {
    check((await A.databases()) === state.databases && isDeepStrictEqual(await A.fingerprint(), state.rows) && isDeepStrictEqual(A.files(), state.files) && (await A.ready()), `${what}: nothing changed and the app kept running`);
  };
  const bad = join(work, "bad");
  /** A copy of the backup with something wrong. */
  const copyAs = (dir, edit) => {
    const to = join(bad, dir);
    cpSync(folder, to, { recursive: true });
    edit(to);
    return join(to, `${name}.dump`);
  };
  const damaged = copyAs("damaged", (d) => {
    const f = join(d, `${name}.dump`);
    const data = readFileSync(f);
    data[Math.floor(data.length / 2)] ^= 255;
    writeFileSync(f, data);
  });
  const cut = copyAs("cut", (d) => {
    const f = join(d, `${name}.dump`);
    writeFileSync(f, readFileSync(f).subarray(0, Math.floor(note.dump.bytes * 0.7)));
    renameSync(join(d, `${name}.json`), join(d, "note-lost.json"));
  });
  // Readable from outside, broken inside: only loading it can show that.
  let hollow;
  const whole = readFileSync(dump);
  for (let i = 1; i < 60 && !hollow; i++) {
    const data = Buffer.from(whole);
    data[Math.floor((data.length * i) / 60)] ^= 255;
    const f = join(bad, "hollow.dump");
    writeFileSync(f, data);
    const [list, all] = await Promise.all([run(join(pgBin, "pg_restore.exe"), ["--list", f]), run(join(pgBin, "pg_restore.exe"), ["-f", join(bad, "hollow.sql"), f])]);
    if (list.code === 0 && /uncompress|decompress/.test(all.text)) hollow = f;
  }
  if (!hollow) throw new Error("no byte breaks the data of this backup only");
  const noFiles = copyAs("no-files", (d) => renameSync(join(d, `${name}.attachments.zip`), join(d, "elsewhere.zip")));
  const badFiles = copyAs("bad-files", (d) => writeFileSync(join(d, `${name}.attachments.zip`), "not a zip"));
  const newer = copyAs("newer", (d) => writeFileSync(join(d, `${name}.json`), JSON.stringify({ ...note, migrations: note.migrations + 1 })));
  const notOne = join(bad, "notes.dump");
  writeFileSync(notOne, "These are my notes.");
  const foreign = join(bad, "foreign.dump");
  await A.sql("create database other_program", "postgres");
  await A.sql("create table recipes (id int)", "other_program");
  await A.tool("pg_dump", ["-d", "other_program", "-Fc", "-f", foreign]);

  const now = async () => ({ databases: await A.databases(), rows: await A.fingerprint(), files: A.files() });
  let state = await now();
  const looks = await Promise.all(
    [
      [dump, 0, /complete and readable/],
      [damaged, 1, /damaged or was changed/],
      [cut, 1, /not a readable database backup/],
      [noFiles, 1, /3 uploaded file\(s\), but .* is not beside it/],
      [badFiles, 1, /attachments\.zip is damaged/],
      [newer, 1, /newer version of Kanban Craft/],
      [notOne, 1, /not a readable database backup/],
      [foreign, 1, /not of Kanban Craft/],
      [join(bad, "nothing.dump"), 1, /There is no file/],
    ].map(async ([f, code, words]) => ({ f, code, words, r: await A.script("restore-db.ps1", ["-Backup", f, "-CheckOnly"]) })),
  );
  for (const { f, code, words, r } of looks) check(r.code === code && words.test(r.text.replace(/\s+/g, " ")), `Checking files: ${f.slice(work.length + 1).replace(name, "<backup>")} ${code ? "is refused, saying why" : "is fine"}`, r.text);

  const refuse = async (what, args, code, words) => {
    const r = await A.script("restore-db.ps1", args);
    check(r.code === code && words.test(r.text.replace(/\s+/g, " ")), what, `exit ${r.code}\n${r.text.slice(-2500)}`);
  };
  const sure = ["-InPlace", "-ConfirmDatabase", A.db];
  await refuse("Replacing data without a confirmation is refused", ["-Backup", dump, "-InPlace"], 2, /Nothing was changed/);
  await refuse("Replacing data with the wrong name typed is refused", ["-Backup", dump, "-InPlace", "-ConfirmDatabase", "something"], 2, /Nothing was changed/);
  await refuse("A backup with broken data and no checksums fails while loading", ["-Backup", hollow, ...sure], 1, /could not be loaded completely.*Your data is as it was before/);
  await refuse("Missing uploaded files stop it", ["-Backup", noFiles, ...sure], 1, /-AllowMissingFiles/);
  await unchanged(state, "After four refused or failed restores");

  // Stopped in the middle, as by a power cut.
  const half = A.script("restore-db.ps1", ["-Backup", dump, ...sure]);
  let loading = false;
  for (let i = 0; i < 400 && half.child.exitCode === null; i++) {
    loading = (await A.databases()).includes("_restoring_");
    if (loading) break;
    await sleep(25);
  }
  // Stop the restore controller directly. Any pg_restore child can only finish
  // writing to the temporary database. The controller owns the live exchange.
  const stopped = half.child.kill();
  const interrupted = await half;
  if (!loading || !stopped || interrupted.code === 0) {
    throw new Error(`Could not interrupt the restore while loading (exit ${interrupted.code})`);
  }
  const left = await A.databases();
  check(left.includes("_restoring_") && isDeepStrictEqual(await A.fingerprint(), state.rows) && (await A.ready()), "Killed while loading: the data is as it was, the app keeps running, only the half copy is left");

  await refuse("Rehearsal: the backup loads beside the data and is checked", ["-Backup", dump], 0, /3 expected, 3 fine.*Rehearsal passed/);
  await unchanged(state, "After the rehearsal, which also removed the half copy");
  await refuse("Without the uploaded files, on request, it goes on and says so", ["-Backup", noFiles, "-AllowMissingFiles"], 0, /3 missing.*Rehearsal passed/);

  // --- over the present data
  const r = await A.script("restore-db.ps1", ["-Backup", dump, ...sure]);
  check(r.code === 0 && !(await A.ready()), "In place: the app was stopped and the backup loaded", r.text.slice(-3000));
  check(readdirSync(folder).some((f) => f.endsWith("-before-restore.dump")), "In place: the present data was backed up first");
  check(isDeepStrictEqual(A.files(), files), "In place: the uploaded files are those of the backup, also one deleted since");
  check(await claudeIsCleared(A), "In place: Organization Claude is disabled even when other integrations stay connected");
  await A.start();
  const adaNow = await ada.signIn(A);
  const benNow = await ben.signIn(A, PASS);
  check(adaNow.status === 200 && benNow.status === 200 && (await ben.signIn(A, "a newer passphrase")).status === 401, "In place: passwords are those of the time of the backup");
  check((await ada.raw("GET", "me")).status === 401 && (await cleo.raw("GET", "me")).status === 401, "In place: everybody who was signed in is signed out");
  check((await eve.signIn(A)).status === 401 && /Deleted again: 1 account/.test(r.text), "In place: an account deleted after the backup is deleted again");
  check((await A.sql(`select count(*) from workspaces where id = '${seed.own}'`)) === "0", "In place: and so is the workspace that went with it");
  const hull = await adaNow.get(seed.hull);
  check(JSON.stringify(hull).includes("Mind the wet slipway!") && !JSON.stringify(hull).includes("Eve Ellis"), "In place: what that person wrote for others stays, by a former member");
  check(!JSON.stringify(await adaNow.get(seed.b)).includes("Added after the backup"), "In place: work from after the backup is not there");
  check((await mcp(A, seed.token)) === 200, "In place: without -EndIntegrations, access tokens keep working");
  await benNow.call("POST", `${seed.hull}/comments`, { body: "Back again." });
  pass("In place: people go on working");

  const kept = await A.databases();
  check(kept.includes("_before_restore_"), "In place: the data from before is kept aside");
  await refuse("Removing it needs a confirmation too", ["-RemoveOld"], 2, /Nothing was changed/);
  await refuse("Removing it", ["-RemoveOld", "-ConfirmDatabase", A.db], 0, /Removed/);
  state = await now();
  check(!state.databases.includes("_before_restore_") && !readdirSync(join(A.dir, ".data", "app")).some((f) => /restor/.test(f)) && (await A.ready()), "Nothing of it is left, and the app keeps running");
  await elsewhere;

  // The administrator commands, with the app running and with everything stopped.
  const admin = async (what, args, code, words) => {
    const r = await A.script("admin.ps1", args);
    check(r.code === code && words.test(r.text), `Administrator commands: ${what}`, `exit ${r.code}\n${r.text}`);
  };
  await admin("help", [], 0, /reset-link --email/);
  await admin("a command without its address is refused", ["reset-link"], 2, /--email/);
  await admin("an address without an account says so", ["reset-link", "--email", "nobody@example.com"], 3, /No account uses that email address/);
  await admin("every attached file is there", ["check-data"], 0, /\S/);
  await A.stopApp();
  await A.stopDatabase();
  await admin("they work while Kanban Craft is stopped", ["retention"], 0, /\S/);
  check(!existsSync(join(A.dir, ".data", "postgres", "postmaster.pid")), "Administrator commands: and leave its database stopped");
}

await rehearse("Restore rehearsal", [A, B], main, [join(work, "bad")]);
