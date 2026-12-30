// Upgrades a published package to this version the way people do it: stop the old one,
// move .data and .env into the new folder, start the new one.
//
// A copy of the old package is filled with made-up people and work and backed up with
// its own script. This version then has to back the data up by itself, upgrade it, show
// everybody the same as before, keep it after a restart, and work. The old program must
// refuse the upgraded data. Exports the old program made are imported as new workspaces.
// Last, the old backup is loaded with scripts/restore-db.ps1.
//
// The package given is only read. The project's own installation is never opened.
//
//   node scripts/rehearse-release-upgrade.mjs <old package folder> [candidate package folder] [--keep]
import { cpSync, existsSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { check, difference, fill, Installation, rehearse, view } from "./rehearsal.mjs";

const [from, candidate] = process.argv.slice(2).filter((arg) => arg !== "--keep");
if (!from || !existsSync(join(from, "release.json"))) {
  console.error("Pass the folder of an unpacked Kanban Craft package.");
  process.exit(2);
}
if (candidate && !existsSync(join(candidate, "release.json"))) {
  console.error("Pass the folder of an unpacked candidate package.");
  process.exit(2);
}
const version = JSON.parse(readFileSync(join(from, "release.json"), "utf8")).version;
const old = new Installation("old", 15463, 8793);
const now = new Installation("new", 15463, 8793);

/** What the old version answered is all still there; new versions may say more. */
function missing(before, after, path = "") {
  if (Array.isArray(before)) {
    if (!Array.isArray(after) || after.length !== before.length) return `${path}: another number of entries`;
    for (let i = 0; i < before.length; i++) {
      const d = missing(before[i], after[i], `${path}/${i}`);
      if (d) return d;
    }
    return "";
  }
  if (before && typeof before === "object") {
    for (const k of Object.keys(before)) {
      const d = missing(before[k], after?.[k], `${path}/${k}`);
      if (d) return d;
    }
    return "";
  }
  return Object.is(before, after) ? "" : difference(before, after, path);
}

/** Both kinds of export, made by the old program itself; none before v0.4.0. */
async function exported(ada, ws) {
  const files = {};
  for (const format of ["zip", "json"]) {
    const asked = await ada.raw("POST", `workspaces/${ws}/exports`, { format });
    if (asked.status === 404) return null;
    const { id } = await asked.json();
    for (let i = 0; i < 200 && !files[format]; i++) {
      const one = (await ada.get(`workspaces/${ws}/exports`)).exports.find((e) => e.id === id);
      if (one.status === "done") files[format] = new Uint8Array(await (await ada.raw("GET", `workspaces/${ws}/exports/${id}/file`)).arrayBuffer());
      else if (one.status !== "running") throw new Error(JSON.stringify(one));
      else await new Promise((r) => setTimeout(r, 100));
    }
  }
  return files;
}

/** What a person would compare: boards, lists, cards and what is on them. */
function gist(seen) {
  const boards = {};
  for (const board of Object.values(seen).filter((b) => b?.board?.board)) {
    const b = board.board.board;
    const lists = Object.fromEntries(b.lists.map((l) => [l.id, l.title]));
    boards[b.title] = {
      lists: b.lists.map((l) => l.title),
      cards: Object.fromEntries(
        Object.entries(board.cards).map(([title, { card, files }]) => [
          title,
          {
            list: lists[card.card.list_id],
            description: card.card.description,
            priority: card.card.priority,
            dates: card.extras.dates,
            labels: card.extras.labels.map((l) => l.name).sort(),
            comments: card.extras.comments.map((c) => `${c.author_name}: ${c.body}`).sort(),
            items: card.extras.checklists.flatMap((c) => c.items.map((i) => `${i.text} ${i.done}`)),
            attachments: card.extras.attachments.map((a) => a.name).sort(),
            files,
          },
        ]),
      ),
    };
  }
  return boards;
}

async function importAll(ada, others, files, before) {
  const all = Object.values(before).flatMap((b) => Object.values(b.cards));
  const n = (what) => all.reduce((sum, c) => sum + Object.keys(c[what]).length, 0);
  check(n("comments") >= 3 && n("items") >= 3 && n("labels") >= 2 && n("files") >= 3, `To compare: ${all.length} cards, ${n("comments")} comments, ${n("items")} checklist items, ${n("files")} uploaded files`);
  const quiet = async () => JSON.stringify(await Promise.all(others.map((p) => p.get("notifications"))));
  const heard = await quiet();
  for (const [format, bytes] of Object.entries(files)) {
    const settled = async (id) => {
      for (;;) {
        const job = await ada.get(`workspace-imports/${id}`);
        if (!["checking", "importing"].includes(job.status)) return job;
        await new Promise((r) => setTimeout(r, 100));
      }
    };
    const { id } = await ada.call("POST", `workspace-imports?name=old.${format}`, bytes, "application/octet-stream");
    const ready = await settled(id);
    const name = `From an old ${format}`;
    if (ready.status === "ready") await ada.call("POST", `workspace-imports/${id}/start`, { name, me: ada.id });
    const done = await settled(id);
    const now = gist((await view(ada, { old: true }))[name] ?? {});
    const then = structuredClone(before);
    if (format === "json") for (const b of [...Object.values(now), ...Object.values(then)]) for (const c of Object.values(b.cards)) delete c.files;
    const d = done.status === "done" ? difference(then, now) : JSON.stringify(done);
    check(Object.keys(then).length > 1 && !d, `A ${format.toUpperCase()} export made by ${version} becomes a new workspace: ${Object.keys(now).length} boards with the same lists, cards, comments, checklists${format === "zip" ? " and files" : ""}`, d);
  }
  const strangers = await Promise.all(others.map(async (p) => (await p.get("workspaces")).workspaces.some((w) => w.name.startsWith("From an old"))));
  check((await quiet()) === heard && !strangers.includes(true), "Nobody else got into the imported workspaces or was notified");
}

async function main() {
  await old.createFrom(from);
  await old.start();
  const seed = await fill(old, { old: true });
  const people = ["ada", "ben", "cleo", "dan", "eve"];
  const before = {};
  for (const who of people) before[who] = await view(seed[who], { old: true });
  const exports = await exported(seed.ada, seed.ws);
  await old.must("backup-db.ps1", ["-Label", "old"]);
  await old.stopApp();
  const columns = await old.sql("select string_agg(table_name || '|' || cols, chr(10) order by table_name) from (select table_name, string_agg(quote_ident(column_name), ', ' order by ordinal_position) as cols from information_schema.columns c where table_schema = 'public' and is_generated = 'NEVER' and table_name <> '_sqlx_migrations' group by table_name) t");
  const print = async (at) => {
    const parts = columns.split(/\r?\n/).map((l) => l.split("|")).map(([t, c]) => `select '${t}|' || count(*) || ' ' || coalesce(md5(string_agg(h, '' order by h)), '-') from (select md5(x::text) as h from (select ${c} from public."${t}") x) y`);
    return Object.fromEntries((await at.sql(parts.join(" union all "))).split(/\r?\n/).map((l) => l.split("|")));
  };
  const rows = await print(old);
  const migrations = Number(await old.sql("select count(*) from _sqlx_migrations"));
  await old.must("shutdown.ps1");

  // As the read-me says.
  if (candidate) cpSync(candidate, now.dir, { recursive: true, filter: (f) => !/[\\/](\.data|\.env|\.tools)$/.test(f) });
  else now.programs();
  renameSync(join(old.dir, ".data"), join(now.dir, ".data"));
  renameSync(join(old.dir, ".env"), join(now.dir, ".env"));
  now.readEnv();
  await now.start();
  const log = readFileSync(join(now.dir, ".data", "launcher.log"), "utf8");
  const backups = readdirSync(join(now.dir, ".data", "backups"));
  const after = Number(await now.sql("select count(*) from _sqlx_migrations where success"));
  if (after > migrations) {
    check(/Backup verified/.test(log) && backups.some((f) => f.endsWith(`-before-migration-${migrations + 1}.dump`)), `From ${version}: the new version backed the data up by itself first, and checked it`);
  } else {
    check(backups.some((f) => f.endsWith("-old.dump")), "The pre-upgrade backup remains available for this same-schema upgrade");
  }
  const upgraded = await print(now);
  const changed = Object.keys(rows).filter((t) => rows[t] !== upgraded[t]);
  check(after >= migrations && changed.length === 0, `Upgraded from ${migrations} to ${after} migrations: every value in ${Object.keys(rows).length} tables is as it was`, changed.map((t) => `${t}: ${rows[t]} / ${upgraded[t]}`).join("\n"));

  // Sessions from before the upgrade go on.
  for (const who of people) {
    const d = missing(before[who], await view(seed[who], { old: true }));
    check(!d, `${seed[who].name} is still signed in and sees the same workspaces, boards, cards, files and history`, d);
  }
  const { ada, ben } = seed;
  if (exports) await importAll(ada, people.slice(1).map((who) => seed[who]), exports, gist(before.ada["Harbour Studio"]));
  else console.log(`       ${version} could not export yet`);
  const profile = await ada.get("me/profile");
  const retention = await ada.get(`workspaces/${seed.ws}/retention`);
  check(profile.user.time_zone === null && profile.user.format_locale === null && retention.policy.archived_days === null && retention.policy.activity_days === null, "New settings start switched off: nothing is deleted automatically, and dates look as before", JSON.stringify([profile, retention]));
  await ben.call("POST", "me/password", { current_password: ben.password, new_password: "a newer passphrase", revoke_integrations: false });
  check((await ben.signIn(now)).status === 401 && (await ben.signIn(now, "a newer passphrase")).status === 200, "Changing a password works on an upgraded account");
  await ada.call("POST", `${seed.b}/lists/${seed.lists.Doing}/cards`, { title: "After the upgrade" });

  await now.stopApp();
  const kept = await now.fingerprint();
  await now.start();
  const again = await now.fingerprint();
  check(kept.cards === again.cards && kept.users === again.users && kept._sqlx_migrations === again._sqlx_migrations && JSON.stringify(await ada.get(seed.b)).includes("After the upgrade"), "After a restart everything is still there and nothing is upgraded twice");
  await now.stopApp();

  // A previous version must refuse a schema it cannot understand.
  if (after > migrations) {
    renameSync(join(now.dir, ".env"), join(old.dir, ".env"));
    const refused = await old.script("launch.ps1", [], { env: { TC_PG_DATA: join(now.dir, ".data", "postgres") } });
    check(refused.code !== 0 && !(await old.ready()), `${version} refuses the upgraded data instead of damaging it`);
    renameSync(join(old.dir, ".env"), join(now.dir, ".env"));
  }

  const dump = join(now.dir, ".data", "backups", backups.find((f) => f.endsWith("-old.dump")));
  const r = await now.script("restore-db.ps1", ["-Backup", dump, "-InPlace", "-ConfirmDatabase", now.db]);
  check(r.code === 0 && /3 expected, 3 fine/.test(r.text), `A backup made by ${version}'s own script loads into this version, with its uploaded files`, r.text.slice(-3000));
  await now.start();
  const back = await ben.signIn(now);
  const d = missing(before.ben, await view(back, { old: true }));
  check(back.status === 200 && !d, "Afterwards sign-in and everything on the boards is as in the backup", d);
}

await rehearse(`Upgrade rehearsal from ${version}`, [old, now], main);
