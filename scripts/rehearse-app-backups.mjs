// Proves that "Backups and retention" in the app works with the real scripts
// (ADR-0044): an administrator backs up, checks, downloads and restores over the
// app's own interface, and Kanban Craft stops, exchanges the data and starts itself
// again. The browser tests of the same page use stand-ins for the scripts.
//
// One throwaway installation with its own folder, database server and port; see
// rehearsal.mjs. It never opens this project's own installation.
//
//   node scripts/rehearse-app-backups.mjs [--keep]
//
// Needs the release build (TC_TARGET_DIR or target), PostgreSQL 16+ and Windows.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { check, difference, fill, Installation, PASS, rehearse, sleep, view } from "./rehearsal.mjs";

const A = new Installation("from-the-app", 15463, 8793);

/** Waits until no work is running; the server may be away in between. */
async function finished(who, kind, wasAway) {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    const r = await who.raw("GET", "admin/backups").catch(() => null);
    if (!r || r.status >= 500) wasAway?.();
    // A restore signs everybody out.
    else if (r.status === 401) return null;
    else {
      const b = await r.json();
      if (!b.running && b.last?.kind === kind) return b;
    }
    await sleep(300);
  }
  throw new Error(`${kind} did not end`);
}

async function main() {
  await A.create();
  await A.start();
  const seed = await fill(A);
  const { ada, cleo } = seed;
  const before = { ada: await view(ada), cleo: await view(cleo) };
  const files = A.files();
  const folder = join(A.dir, ".data", "backups");

  check((await cleo.raw("GET", "admin/backups")).status === 403, "Somebody who doesn't administer the installation can't see backups");
  const empty = await ada.get("admin/backups");
  check(empty.available && empty.backups.length === 0, "The page is there on an installed copy, with no backup yet");

  await ada.call("POST", "admin/backups");
  const one = await finished(ada, "backup");
  const made = one.backups[0];
  check(!one.last.problem && one.backups.length === 1 && made.verified && made.files === 3 && made.contents.cards === 6, "Back up now: made, loaded once to be sure, with 6 cards and 3 files", JSON.stringify(one.last));

  await ada.call("POST", `admin/backups/${made.name}/check`);
  const looked = await finished(ada, "check");
  check(looked.backups[0].checked?.ok === true, "Check: the backup can be loaded", JSON.stringify(looked.last));

  check((await ada.raw("POST", `admin/backups/${made.name}/download`, { password: "wrong password" })).status >= 400, "Download: refused without the right password");
  const { id } = await ada.call("POST", `admin/backups/${made.name}/download`, { password: PASS });
  const zip = Buffer.from(await (await ada.raw("GET", `admin/backups/downloads/${id}`)).arrayBuffer());
  const dump = readFileSync(join(folder, `${made.name}.dump`));
  check(zip.subarray(0, 2).toString() === "PK" && zip.includes(dump), "Download: one file that holds the backup, byte for byte");

  // Something after the backup, that a restore takes away again.
  await ada.call("POST", `${seed.b}/lists/${seed.lists.Doing}/cards`, { title: "Added after the backup" });
  await ada.call("DELETE", `${seed.hull}/attachments/${seed.files["survey.bin"].id}`);

  // A damaged backup changes nothing, says why, and leaves the app running.
  const file = join(folder, `${made.name}.dump`);
  const broken = Buffer.from(dump);
  broken[Math.floor(broken.length / 2)] ^= 255;
  writeFileSync(file, broken);
  const sure = { password: PASS, acknowledged: true, end_integrations: true };
  check((await ada.raw("POST", `admin/backups/${made.name}/restore`, { ...sure, acknowledged: false })).status >= 400, "Restore: refused without the confirmation");
  const rows = await A.fingerprint();
  await ada.call("POST", `admin/backups/${made.name}/restore`, sure);
  const failed = await finished(ada, "restore");
  check(failed?.last.problem && /damaged/.test(failed.last.detail), `Restore of a damaged backup: refused, saying why (${failed?.last.problem})`, JSON.stringify(failed?.last));
  const kept = await A.fingerprint();
  const differs = Object.keys(rows).filter((t) => rows[t] !== kept[t] && !["security_events", "sessions"].includes(t));
  check(differs.length === 0 && (await A.ready()), "…and nothing changed", differs.join(", "));
  writeFileSync(file, dump);

  // The real thing: the server ends itself and is there again with the old data.
  let away = false;
  await ada.call("POST", `admin/backups/${made.name}/restore`, sure);
  await finished(ada, "restore", () => (away = true));
  const again = await ada.signIn(A);
  check(again.status === 200 && away, "Restore: the app stopped, exchanged the data and started itself again");
  const done = await finished(again, "restore");
  check(!done.last.problem && done.last.name === made.name, "The page says that it worked", JSON.stringify(done.last));
  for (const who of ["ada", "cleo"]) {
    const now = await view(who === "ada" ? again : await seed[who].signIn(A));
    check(isDeepStrictEqual(now, before[who]), `${seed[who].name} sees everything as it was at the time of the backup`, difference(before[who], now));
  }
  check(isDeepStrictEqual(A.files(), files), "Every uploaded file is back, also the one deleted since");
  check(done.backups.some((b) => b.made_by === "before_restore"), "The data from before was backed up first, and is in the list");
  const log = JSON.stringify(await again.get("admin/security-events"));
  check(log.includes("backup_restored"), "The security activity log shows the restore");
  check(done.kept === 1, "The data from before is also kept aside", String(done.kept));
  await again.call("POST", "admin/backups/kept/remove");
  const tidy = await finished(again, "tidy");
  check(!tidy.last.problem && tidy.kept === 0 && !(await A.databases()).includes("_before_restore_"), "Removing it from the page works", JSON.stringify(tidy.last));

  // Restarted by hand afterwards, as the next day.
  await A.stopApp();
  await A.start();
  check((await again.get("admin/backups")).backups.length === 2 && !existsSync(join(A.dir, ".data", "restore-journal.json")), "After the next start both backups are still listed");
  await again.call("DELETE", `admin/backups/${made.name}`);
  check(!readdirSync(folder).some((f) => f.startsWith(`${made.name}.`)), "Deleting a backup removes all its files");
}

await rehearse("Backups from the app", [A], main);
