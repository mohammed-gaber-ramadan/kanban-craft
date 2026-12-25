// Workspace export in the browser: make one, download it, unpack it with the
// computer's own tools and compare it with what was put in.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, ROOT } from "./env";
import { apiCall, clearToasts, signIn } from "./helpers";

type Id = { id: string };

async function axe(page: Page) {
  await clearToasts(page);
  await page.waitForTimeout(250);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

async function open(page: Page, ws: string) {
  await page.goto(`/#/w/${ws}`);
  await page.getByTestId("open-workspace-settings").click();
  const section = page.getByTestId("workspace-export");
  await expect(section.getByTestId("export-start")).toBeEnabled();
  await section.scrollIntoViewIfNeeded();
  return section;
}

test("export: a ZIP with the data and the files, and a JSON document", async ({ page }) => {
  await signIn(page, ADMIN);
  const ws = (await apiCall<{ workspace: Id }>(page, "POST", "/api/workspaces", { name: "Atelier Nord" })).workspace.id;
  const board = (await apiCall<{ board: Id }>(page, "POST", `/api/workspaces/${ws}/boards`, { title: "Website" })).board.id;
  const b = `/api/workspaces/${ws}/boards/${board}`;
  const list = (await apiCall<{ list: Id }>(page, "POST", `${b}/lists`, { title: "Backlog" })).list.id;
  const card = (await apiCall<{ card: Id }>(page, "POST", `${b}/lists/${list}/cards`, { title: "Contact form" })).card.id;
  const upload = Buffer.from("Name, e-mail, message\n".repeat(500));
  const sent = await page.request.post(`${b}/cards/${card}/attachments/upload?name=${encodeURIComponent("fields & texts.csv")}`, {
    data: upload,
    headers: { "Content-Type": "text/csv", "x-tc-request": "1", Origin: new URL(page.url()).origin },
  });
  expect(sent.status()).toBe(201);

  const section = await open(page, ws);
  await expect(section.getByTestId("export-zip")).toBeChecked();
  await expect(section.getByTestId("export-history")).toHaveCount(0);
  await section.getByTestId("export-start").click();
  await expect(section.getByTestId("export-ready")).toContainText("Your export is ready");
  await expect(section.getByTestId("export-start")).toBeEnabled();
  expect(await axe(page)).toEqual([]);
  await section.screenshot({ path: path.join(ROOT, "docs", "reports", "screenshots", "workspace-export.png") });

  const [zip] = await Promise.all([page.waitForEvent("download"), section.getByTestId("export-download").click()]);
  expect(zip.suggestedFilename()).toMatch(/^kanban-craft-atelier-nord-\d{8}-\d{6}Z\.zip$/);
  const dir = mkdtempSync(path.join(tmpdir(), "kc-export-"));
  const file = path.join(dir, "export.zip");
  await zip.saveAs(file);
  await section.getByText("Checksum (SHA-256)").click();
  await expect(section.locator("code")).toHaveText(sha(readFileSync(file)));
  const out = path.join(dir, "out");
  mkdirSync(out);
  // Windows unpacks ZIP files with its own tar.
  if (process.platform === "win32") execFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", file, "-C", out]);
  else execFileSync("unzip", ["-q", file, "-d", out]);
  const manifest = JSON.parse(readFileSync(path.join(out, "manifest.json"), "utf8")) as { format: string; files: { path: string; sha256: string }[]; problems: unknown[] };
  expect(manifest.format).toBe("kanban-craft-workspace");
  expect(manifest.problems).toEqual([]);
  for (const f of manifest.files) expect(sha(readFileSync(path.join(out, f.path))), f.path).toBe(f.sha256);
  const data = JSON.parse(readFileSync(path.join(out, "workspace.json"), "utf8")) as { workspace: { name: string }; data: Record<string, { id: string; title?: string; name?: string }[]> };
  expect(data.workspace.name).toBe("Atelier Nord");
  expect(data.data.cards).toEqual([expect.objectContaining({ id: card, title: "Contact form", board_id: board, list_id: list })]);
  const attachment = data.data.attachments![0]!;
  expect(attachment.name).toBe("fields & texts.csv");
  const [name] = readdirSync(path.join(out, "attachments", attachment.id));
  expect(readFileSync(path.join(out, "attachments", attachment.id, name!))).toEqual(upload);

  // The other kind. Both are in the list, with who made them; a file can go early.
  await section.getByTestId("export-json").check();
  await section.getByTestId("export-start").click();
  const link = section.getByTestId("export-download");
  await expect(link).toContainText(".json");
  const [json] = await Promise.all([page.waitForEvent("download"), link.click()]);
  await json.saveAs(path.join(dir, "export.json"));
  expect((JSON.parse(readFileSync(path.join(dir, "export.json"), "utf8")) as typeof data).data.cards).toEqual(data.data.cards);
  const history = section.getByTestId("export-history");
  await history.getByText("Earlier exports").click();
  await expect(history.getByRole("listitem")).toHaveCount(2);
  await expect(history.getByRole("listitem").nth(1)).toContainText(`${ADMIN.name}ZIP`);
  await expect(history.getByRole("listitem").nth(1)).toContainText("downloaded");
  await history.getByTestId("export-remove").first().click();
  await expect(section.getByTestId("export-ready")).toHaveCount(0);
  await expect(history.getByRole("listitem")).toHaveCount(2);
});

test("export: while it runs, when it fails, on a phone, and only for those who may", async ({ page }) => {
  await signIn(page, ADMIN);
  const ws = (await apiCall<{ workspace: Id }>(page, "POST", "/api/workspaces", { name: "Atelier Süd" })).workspace.id;
  const entry = { id: "e1", format: "zip", status: "running", error: null, file_name: "kanban-craft-atelier-süd-20260101-080000Z.zip", size_bytes: null, sha256: null, problems: 0, by: ADMIN.name, mine: true, created_at: "2026-01-01T08:00:00Z", finished_at: null, downloaded: false, progress: { step: "files", done: 40, total: 100 }, available_until: null };
  let now: object = entry;
  let removed = 0;
  await page.route("**/exports", (r) => r.fulfill({ json: { exports: [now], keep_minutes: 60 } }));
  await page.route("**/exports/e1", (r) => {
    removed++;
    now = { ...entry, status: "cancelled", progress: null };
    return r.fulfill({ status: 204 });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(`/#/w/${ws}`);
  await page.getByTestId("open-workspace-settings").click();
  const section = page.getByTestId("workspace-export");
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByRole("progressbar")).toHaveAttribute("value", "40");
  await expect(section.getByTestId("export-start")).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
  await section.getByTestId("export-cancel").click();
  await expect(section.getByTestId("export-start")).toBeEnabled();
  expect(removed).toBe(1);

  now = { ...entry, status: "failed", error: "export_disk_full", progress: null };
  await page.reload();
  await page.getByTestId("open-workspace-settings").click();
  await expect(section.getByTestId("export-failed")).toContainText("The disk is full");
  now = { ...entry, status: "done", size_bytes: 5_300_000, sha256: "ab".repeat(32), problems: 2, progress: null, available_until: "2026-01-01T09:00:00Z" };
  await page.reload();
  await page.getByTestId("open-workspace-settings").click();
  await expect(section.getByTestId("export-problems")).toContainText("2 uploaded files");
  await expect(section.getByTestId("export-ready")).toContainText("5.1 MB");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(await axe(page)).toEqual([]);
  await section.screenshot({ path: path.join(ROOT, "docs", "reports", "screenshots", "workspace-export-mobile-dark.png") });

  // A member who may not export has no such section.
  await page.unrouteAll();
  await page.route(`**/api/workspaces/${ws}/boards`, async (r) => {
    const res = await r.fetch();
    const body = (await res.json()) as { permissions: Record<string, boolean> };
    body.permissions.export_workspace = false;
    return r.fulfill({ response: res, json: body });
  });
  await page.reload();
  await page.getByTestId("open-workspace-settings").click();
  await expect(page.getByTestId("workspace-appearance")).toBeVisible();
  await expect(section).toHaveCount(0);
});
