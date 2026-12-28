// Imports in the browser (v0.6.0): an exported workspace becomes a new one, and
// the rows of a CSV file become cards. With made-up people and files; whatever a
// test imports, it exported or wrote itself.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, BASE_URL } from "./env";
import { apiCall, card, choose, screenshot, signIn } from "./helpers";
import { axe, exported, join, make, noSideways, panelOf, type Id } from "./kit";

test.use({ actionTimeout: 10_000 });
const PICTURE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const WIDTHS = [320, 375, 390, 768, 1024, 1366, 1920];

const workspaces = async (page: Page) => (await apiCall<{ workspaces: { id: string; name: string }[] }>(page, "GET", "/api/workspaces")).workspaces;
const dialogOf = (page: Page) => page.getByTestId("import-workspace-dialog");

async function openImport(page: Page) {
  await page.getByRole("button", { name: "New workspace" }).first().click();
  await page.getByTestId("import-workspace").click();
  await expect(dialogOf(page).getByTestId("import-step")).toBeVisible();
  return dialogOf(page);
}

test("a workspace is exported and comes back as a new one, looked at first", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Harbour team", ["Paint the boat", "Order sails"]);
  const boat = m.C("Paint the boat");
  const sam = await join(page, browser, m.ws, "Sam Rivera");
  await apiCall(sam.page, "POST", `${boat}/comments`, { body: "Blue, please." });
  await apiCall(page, "PUT", `${boat}/assignees/${sam.id}`);
  const { id: list } = await apiCall<Id>(page, "POST", `${boat}/checklists`, { title: "Before" });
  await apiCall(page, "POST", `${boat}/checklists/${list}/items`, { text: "Sand it" });
  await page.request.post(`${BASE_URL}${boat}/attachments/upload?name=sketch.png`, { headers: { "X-TC-Request": "1", "Content-Type": "image/png", Origin: BASE_URL }, data: PICTURE });
  const zip = await exported(page, m.ws, "zip");
  const before = await workspaces(page);

  await page.goto(`/#/w/${m.ws}`);
  let dialog = await openImport(page);
  expect(await axe(page, '[data-testid="import-workspace-dialog"]')).toEqual([]);

  // A file that is no export says so and changes nothing.
  await dialog.getByTestId("import-file").setInputFiles({ name: "holiday.zip", mimeType: "application/zip", buffer: Buffer.from("not a zip") });
  await expect(dialog.getByTestId("import-stopped")).toContainText("This isn't a workspace export");
  await expect(dialog.getByTestId("import-stopped")).toContainText("Nothing was added");
  await dialog.getByTestId("import-again").click();

  await dialog.getByTestId("import-file").setInputFiles({ name: "harbour.zip", mimeType: "application/zip", buffer: zip });
  const preview = dialog.getByTestId("import-preview");
  await expect(preview).toBeVisible({ timeout: 20_000 });
  await expect(preview.getByTestId("import-name")).toHaveValue("Harbour team (2)");
  await expect(preview.locator('[data-amount="cards"]')).toContainText("2");
  await expect(preview.locator('[data-amount="comments"]')).toContainText("1");
  await expect(preview.getByTestId("import-files")).toContainText("1 of 1 uploaded files are included");
  await expect(preview.getByTestId("import-people")).toContainText("1 assignment stays open");
  await preview.getByTestId("import-people").locator("summary").click();
  await expect(preview.getByTestId("import-people")).toContainText("Sam Rivera");
  expect(await axe(page, '[data-testid="import-workspace-dialog"]')).toEqual([]);
  await screenshot(page, "imports-preview.png");
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    await noSideways(page);
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth), `${width}px`).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 860 });

  // Looking and cancelling leaves nothing behind.
  await preview.getByTestId("import-preview-cancel").click();
  await expect(dialog).toHaveCount(0);
  expect(await workspaces(page)).toEqual(before);
  expect((await apiCall<{ imports: unknown[] }>(page, "GET", "/api/workspace-imports")).imports).toEqual([]);

  dialog = await openImport(page);
  await dialog.getByTestId("import-file").setInputFiles({ name: "harbour.zip", mimeType: "application/zip", buffer: zip });
  // Closed meanwhile, it is still there afterwards.
  await expect(dialog.getByTestId("import-preview")).toBeVisible({ timeout: 20_000 });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  dialog = await openImport(page);
  await dialog.getByTestId("import-name").fill("Harbour copy");
  await dialog.getByTestId("import-start").click();
  const report = dialog.getByTestId("import-report");
  await expect(report).toBeVisible({ timeout: 30_000 });
  await expect(report.getByTestId("import-sentence")).toHaveText("Import finished, with something to look at. 2 cards were created, 1 assignment needs your review.");
  await report.getByTestId("import-unassigned").locator("summary").click();
  await expect(report.getByRole("link", { name: "Paint the boat" })).toBeVisible();
  expect(await axe(page, '[data-testid="import-workspace-dialog"]')).toEqual([]);
  await screenshot(page, "imports-result.png");
  await dialog.getByTestId("import-open").click();
  await expect(dialog).toHaveCount(0);

  const copy = (await workspaces(page)).find((w) => w.name === "Harbour copy")!;
  await expect(page).toHaveURL(new RegExp(copy.id));
  // Nobody but the person who imported it is in there, and nobody was told.
  expect((await apiCall<{ members: unknown[] }>(page, "GET", `/api/workspaces/${copy.id}/members`)).members).toHaveLength(1);
  expect((await workspaces(sam.page)).map((w) => w.name)).not.toContain("Harbour copy");

  await page.getByRole("link", { name: /Website launch/ }).first().click();
  await card(page, "Paint the boat").click();
  const comment = panelOf(page).getByTestId("comment").filter({ hasText: "Blue, please." });
  await expect(comment).toContainText("Sam Rivera");
  await expect(comment.getByTestId("imported")).toBeVisible();
  const file = panelOf(page).getByTestId("attachment").filter({ hasText: "sketch.png" });
  const src = await file.locator("a").first().getAttribute("href");
  const bytes = Buffer.from(await (await page.request.get(new URL(src!, `${BASE_URL}/`).toString())).body());
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(createHash("sha256").update(PICTURE).digest("hex"));
  await panelOf(page).getByTestId("comment").first().scrollIntoViewIfNeeded();
  expect(await axe(page, '[data-testid="card-panel"]')).toEqual([]);

  // The result can be looked at again.
  await page.goto(`/#/w/${copy.id}`);
  await page.getByTestId("open-workspace-settings").click();
  const from = page.getByTestId("imported-from");
  await from.locator("summary").first().click();
  await expect(from).toContainText("harbour.zip");
  await expect(from.getByTestId("import-sentence")).toContainText("2 cards were created");
  await sam.close();
});

test("a data-only export names its files without offering to open them", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Paper team", ["Fold the map"]);
  await page.request.post(`${BASE_URL}${m.C("Fold the map")}/attachments/upload?name=map.png`, { headers: { "X-TC-Request": "1", "Content-Type": "image/png", Origin: BASE_URL }, data: PICTURE });
  const json = await exported(page, m.ws, "json");
  await page.goto(`/#/w/${m.ws}`);
  const dialog = await openImport(page);
  await dialog.getByTestId("import-file").setInputFiles({ name: "paper.json", mimeType: "application/json", buffer: json });
  await expect(dialog.getByTestId("import-files")).toContainText("This file holds data only: 1 upload comes in as a name", { timeout: 20_000 });
  await dialog.getByTestId("import-start").click();
  await expect(dialog.getByTestId("import-sentence")).toHaveText("Import completed. 1 card was created.", { timeout: 30_000 });
  await expect(dialog.getByTestId("import-missing")).toContainText("1 uploaded file wasn't included");
  await dialog.getByTestId("import-open").click();
  await page.getByRole("link", { name: /Website launch/ }).first().click();
  await card(page, "Fold the map").click();
  const file = panelOf(page).getByTestId("attachment").filter({ hasText: "map.png" });
  await expect(file).toContainText("can't be opened");
  await expect(file.locator("a, img")).toHaveCount(0);
  await file.getByTestId("attachment-menu").click();
  await expect(page.getByRole("menuitem")).toHaveText(["Remove"]);
});

const ROWS = [
  "Task;Notes;Status;Tags;Priority;Assigned to;Due date;Who asked",
  'Prepare proposal;"Review requirements;\nthen write";to do;Offer;High;;03/04/2027;Ada',
  "مراجعة التصميم;=HYPERLINK(\"http://example.test\");Review;Offer, Design;medium;Nobody Known;05/04/2027;",
  "Broken date;;Doing;;;;next week;",
  "Order sails;;;;;;;",
  ";No title;;;;;;",
].join("\r\n");

test("the rows of a CSV file become cards, checked and looked at first", async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Spreadsheet team", ["Order sails"]);
  await page.goto(m.board);
  await page.getByTestId("board-menu").click();
  await page.getByTestId("board-import-csv").click();
  const dialog = page.getByTestId("import-csv-dialog");
  await expect(dialog.getByTestId("csv-file-choose")).toBeVisible();
  expect(await axe(page, '[data-testid="import-csv-dialog"]')).toEqual([]);
  await screenshot(page, "imports-csv-choose.png");
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1280, height: 860 });
  const [sample] = await Promise.all([page.waitForEvent("download"), dialog.getByTestId("csv-sample").click()]);
  expect(readFileSync(await sample.path(), "utf8")).toContain("Prepare proposal,Review customer requirements,To Do,High,2027-01-15");

  const file = dialog.getByTestId("csv-file");
  await file.setInputFiles({ name: "plan.xlsx", mimeType: "application/octet-stream", buffer: Buffer.from("PK\u0003\u0004") });
  await expect(dialog.getByTestId("csv-problem")).toContainText("This is a spreadsheet, not a CSV file");

  await file.setInputFiles({ name: "plan.csv", mimeType: "text/csv", buffer: Buffer.from(`\uFEFF${ROWS}`) });
  await expect(dialog.getByTestId("csv-column-0")).toContainText("Card title");
  await expect(dialog.getByTestId("csv-column-2")).toContainText("List");
  await expect(dialog.getByTestId("csv-column-5")).toContainText("Assignees");
  await expect(dialog.getByTestId("csv-column-7")).toContainText("Don't import");
  // 03/04 can be read two ways: it has to be said before going on.
  await expect(dialog.getByTestId("csv-look")).toBeDisabled();
  expect(await axe(page, '[data-testid="import-csv-dialog"]')).toEqual([]);
  await choose(dialog.getByTestId("csv-dates"), "dmy");
  await expect(dialog.getByText("Also add the lists this board doesn't have: “Review”")).toBeVisible();
  await dialog.getByTestId("csv-create-lists").check();
  await dialog.getByTestId("csv-create-labels").check();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    await noSideways(page);
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth), `${width}px`).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 860 });
  await screenshot(page, "imports-csv-columns.png");
  await dialog.getByTestId("csv-look").click();

  await expect(dialog.getByTestId("csv-counts")).toHaveText("3 cards are ready, 2 rows have a problem.");
  await expect(dialog.getByTestId("csv-bad")).toContainText("Row 4 · Broken date");
  await expect(dialog.getByTestId("csv-bad")).toContainText("“next week” isn't a date that can be read");
  await expect(dialog.getByTestId("csv-bad")).toContainText("No card title.");
  // Leaving rows out is a decision, not something that happens.
  await expect(dialog.getByTestId("csv-add")).toBeDisabled();
  await dialog.getByTestId("csv-skip-bad").check();
  await dialog.getByTestId("csv-skip-same").check();
  await expect(dialog.getByTestId("csv-add")).toHaveText("Import 2 cards");
  expect(await axe(page, '[data-testid="import-csv-dialog"]')).toEqual([]);
  await screenshot(page, "imports-csv-preview.png");
  await page.setViewportSize({ width: 320, height: 700 });
  await noSideways(page);
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await screenshot(page, "imports-csv-phone.png");
  await page.setViewportSize({ width: 1280, height: 860 });

  // The answer to the first try gets lost; trying again adds nothing twice.
  const url = "**/card-imports";
  await page.route(url, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await dialog.getByTestId("csv-add").click();
  await expect(dialog.getByTestId("csv-problem")).toBeVisible();
  await page.unroute(url);
  await dialog.getByTestId("csv-add").click();
  await expect(dialog.getByTestId("csv-sentence")).toHaveText(
    "Import finished, with something to look at. 2 cards were created, 1 new list, 2 new labels, 3 rows were skipped, 1 assignment needs your review.",
  );
  await expect(dialog.getByTestId("csv-result")).toContainText("nothing was added twice");
  await screenshot(page, "imports-csv-result.png");
  const [report] = await Promise.all([page.waitForEvent("download"), dialog.getByTestId("csv-report").click()]);
  const text = readFileSync(await report.path(), "utf8");
  expect(text).toContain("4,Broken date,skipped");
  expect(text).toContain("Nobody Known");
  await dialog.getByTestId("csv-close").click();
  await expect(dialog).toHaveCount(0);

  await expect(card(page, "Prepare proposal")).toHaveCount(1);
  await expect(card(page, "Order sails")).toHaveCount(1);
  await expect(page.getByText("Review", { exact: true }).first()).toBeVisible();
  await card(page, "مراجعة التصميم").click();
  // What looks like a formula is only text.
  await expect(panelOf(page)).toContainText('=HYPERLINK("http://example.test")');
  await expect(panelOf(page).getByTestId("activity-entry").or(panelOf(page).getByTestId("card-title")).first()).toBeVisible();
  const { notifications } = await apiCall<{ notifications: { kind: string }[] }>(page, "GET", "/api/notifications");
  expect(notifications.filter((n) => n.kind === "assigned")).toEqual([]);
});
