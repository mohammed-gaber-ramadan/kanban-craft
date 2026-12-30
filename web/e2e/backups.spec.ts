// "Backups and retention" for administrators (v0.6.0, ADR-0044). The scripts
// behind it are stand-ins that write made-up files (start-server.mjs);
// scripts/rehearse-restore.mjs runs the real ones.
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, BACKUP_HOME } from "./env";
import { apiCall, choose, screenshot, signIn } from "./helpers";
import { axe, make, noSideways } from "./kit";

test.use({ actionTimeout: 10_000 });
test.skip(process.platform !== "win32", "The page is there on Windows only");

const rows = (page: Page) => page.getByTestId("backup");
const flag = (name: string, text?: string) => (text === undefined ? fs.rmSync(path.join(BACKUP_HOME, name), { force: true }) : fs.writeFileSync(path.join(BACKUP_HOME, name), text));
test.afterEach(() => ["fail.txt", "slow.txt"].forEach((f) => flag(f)));

test("an administrator backs up, checks, downloads, schedules and deletes without a command", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  page.on("dialog", (d) => void d.accept());
  await page.goto("/#/admin/data");
  await expect(page.getByTestId("backup-status")).toContainText("There is no backup yet");
  await expect(page.locator("main")).not.toContainText(/powershell|\.ps1/i);

  // One button, and it says how far it is.
  flag("slow.txt", "");
  await page.getByTestId("backup-now").click();
  await expect(page.getByTestId("backup-status")).toContainText("A backup is being made");
  await expect(page.getByTestId("backup-now")).toBeDisabled();
  await expect(page.getByTestId("backup-done")).toContainText("loaded once to be sure it works", { timeout: 30_000 });
  await expect(page.getByTestId("backup-status")).toContainText("Last backup:");
  await expect(rows(page)).toHaveCount(1);
  for (const text of ["42 cards", "3 boards", "5 accounts", "4 uploaded files", "Made by hand", "Tested when it was made"]) await expect(rows(page).first()).toContainText(text);

  // What went wrong is said in words, with the details for whoever wants them.
  flag("fail.txt", "There is not enough space on the disk.");
  await page.getByTestId("backup-now").click();
  await expect(page.getByTestId("backup-problem")).toContainText("The disk is full. Make room, then try again.", { timeout: 30_000 });
  await expect(page.getByTestId("backup-problem").locator("pre")).toBeHidden();
  await page.getByText("Technical details").click();
  await expect(page.getByTestId("backup-problem").locator("pre")).toContainText("not enough space");
  flag("fail.txt");

  await rows(page).first().getByTestId("backup-check").click();
  await expect(rows(page).first().getByTestId("backup-health")).toContainText("it can be loaded", { timeout: 30_000 });

  // A download needs the password again.
  await rows(page).first().getByTestId("backup-download").click();
  await page.getByTestId("backup-password").fill("not my password at all");
  await page.getByTestId("backup-download-start").click();
  await expect(page.getByTestId("backup-download-dialog")).toContainText(/password/i);
  await page.getByTestId("backup-password").fill(ADMIN.password);
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByTestId("backup-download-start").click()]);
  expect(file.suggestedFilename()).toMatch(/\.zip$/);
  expect(fs.readFileSync((await file.path())!).subarray(0, 2).toString()).toBe("PK");
  await expect(page.getByTestId("backup-download-dialog")).toHaveCount(0);

  // Automatic backups.
  await page.getByTestId("backup-every-week").check();
  await choose(page.getByTestId("backup-weekday"), "5");
  await page.getByTestId("backup-keep").fill("0");
  await expect(page.getByTestId("backup-plan-save")).toBeDisabled();
  await page.getByTestId("backup-keep").fill("4");
  await page.getByTestId("backup-plan-save").click();
  await expect(page.getByTestId("backup-status")).toContainText("The next automatic one is due");
  await page.reload();
  await expect(page.getByTestId("backup-every-week")).toBeChecked();
  await expect(page.getByTestId("backup-weekday")).toContainText("Friday");
  await expect(page.getByTestId("backup-keep")).toHaveValue("4");
  await screenshot(page, "backups.png");

  for (const mode of ["dark", "light"] as const) {
    await page.evaluate((v) => localStorage.setItem("tc-theme", v), mode);
    await page.reload();
    await expect(rows(page)).toHaveCount(1);
    expect(await axe(page), mode).toEqual([]);
    if (mode === "dark") await screenshot(page, "backups-dark.png");
  }
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 800 });
    await noSideways(page);
    if (width === 390) await screenshot(page, "backups-phone.png");
  }
  await page.setViewportSize({ width: 1280, height: 860 });

  await rows(page).first().getByTestId("backup-remove").click();
  await expect(rows(page)).toHaveCount(0);
  await page.getByTestId("section-activity").click();
  for (const text of ["A backup was made", "A backup was downloaded", "A backup was deleted", "The automatic backups were changed"]) await expect(page.getByTestId("security-log")).toContainText(text);
});

test("a restore says what it means, asks for the password and tells how it ended", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  await page.goto("/#/admin/data");
  await page.getByTestId("backup-now").click();
  await expect(rows(page).first()).toBeVisible({ timeout: 30_000 });

  const start = async () => {
    await rows(page).first().getByTestId("backup-restore").click();
    const dialog = page.getByTestId("backup-restore-dialog");
    await expect(dialog).toContainText("replaces everything in this installation");
    await dialog.getByTestId("backup-password").fill(ADMIN.password);
    await expect(dialog.getByTestId("backup-restore-start")).toBeDisabled();
    await dialog.getByTestId("backup-agree").check();
    return dialog;
  };
  // It can't be used: nothing changes, and the reason is there.
  flag("fail.txt", "x.dump is damaged or was changed: its checksum differs");
  let dialog = await start();
  expect(await axe(page, '[data-testid="backup-restore-dialog"]')).toEqual([]);
  await screenshot(page, "restore-dialog.png");
  await dialog.getByTestId("backup-restore-start").click();
  await expect(page.getByTestId("restoring").getByTestId("backup-problem")).toContainText("Your data is as it was before", { timeout: 30_000 });
  await expect(page.getByTestId("backup-problem")).toContainText("The files of this backup are damaged");
  await page.getByRole("button", { name: "Back to the backups" }).click();
  flag("fail.txt");

  dialog = await start();
  await dialog.getByTestId("backup-end-integrations").check();
  await dialog.getByTestId("backup-restore-start").click();
  await expect(page.getByTestId("restore-done")).toContainText("runs with the data of your backup", { timeout: 30_000 });
  await screenshot(page, "restore-done.png");
  expect(fs.readFileSync(path.join(BACKUP_HOME, "asked.txt"), "utf8")).toMatch(/^\S+ \w+_e2e True/);
  await page.getByTestId("restore-go").click();
  await expect(page.getByRole("button", { name: /^Account:/ })).toBeVisible();
});

test("the retention of every workspace is in one place, without names of foreign ones", async ({ page }) => {
  await signIn(page, ADMIN);
  await page.goto("/#/admin/data");
  await expect(page.getByTestId("admin-retention")).toContainText("Data retention");
  const m = await make(page, "Tidy team", ["Old card"]);
  await apiCall(page, "PUT", `/api/workspaces/${m.ws}/retention`, { archived_days: 30, activity_days: null, confirmed: true });
  await page.reload();
  const mine = page.getByTestId("retention-workspace").filter({ hasText: "Tidy team" });
  await expect(mine).toContainText("Deleted after 30 days");
  await expect(mine).toContainText("Would be deleted now");
  await expect(mine).toContainText("Nothing");
  await page.getByTestId("admin-retention").scrollIntoViewIfNeeded();
  await screenshot(page, "retention-overview.png");
  await page.getByRole("link", { name: "Change this" }).click();
  await expect(page.getByTestId("log-days")).toBeVisible();
});
