// Phase 1D in the browser: two people on the same board in real time,
// assignments, labels, dates, checklists, rich-text description, comments with
// @mentions and notifications, attachments, activity, list actions, and
// accessibility of the new card panel. Screenshots for the report.
import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, ROOT } from "./env";
import { apiCall, card, cardTitles, clearToasts, lane, mouseDrag, screenshot, SCREENSHOTS, signIn, waitForMove, openWorkspace } from "./helpers";

const MATE = { name: "Riley Realtime", email: "riley@example.test", password: "a long realtime passphrase" };

async function axe(page: Page, name: string) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const out = path.join(ROOT, "test-results", "axe-results.json");
  const previous = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : {};
  previous[name] = { passes: result.passes.length, violations: result.violations.map((v) => ({ id: v.id, impact: v.impact, targets: v.nodes.map((n) => n.target.join(" ")) })) };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(previous, null, 2));
  return result.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

test("two people collaborate on cards in real time", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await signIn(page, ADMIN);
  await openWorkspace(page, "Studio");
  await expect(page.getByRole("heading", { name: "Studio", level: 1 })).toBeVisible();
  const ws = new URL(page.url()).hash.split("/")[2]!;

  // A fresh board with two lists, and a teammate invited by link.
  const board = await apiCall<{ board: { id: string } }>(page, "POST", `/api/workspaces/${ws}/boards`, { title: "Alpha" });
  const b = board.board.id;
  for (const title of ["Backlog", "Doing"]) await apiCall(page, "POST", `/api/workspaces/${ws}/boards/${b}/lists`, { title });
  const inv = await apiCall<{ token: string }>(page, "POST", `/api/workspaces/${ws}/invitations`, { role: "member" });
  const mateContext = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const mate = await mateContext.newPage();
  await mate.goto("/");
  const reg = await mate.request.post("/api/auth/register", {
    headers: { "X-TC-Request": "1" },
    data: { email: MATE.email, display_name: MATE.name, password: MATE.password, invite_token: inv.token },
  });
  expect(reg.status()).toBe(201);

  const boardUrl = `/#/w/${ws}/b/${b}`;
  await page.goto(boardUrl);
  await mate.goto(boardUrl);
  // The page loaded before the account existed: load it again, signed in.
  await mate.reload();
  await expect(lane(mate, "Backlog")).toBeVisible();

  // Real time: a card added by one person appears for the other without reloading.
  await lane(page, "Backlog").getByTestId("add-card").click();
  await page.getByLabel("Card title").fill("Ship the report");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(card(mate, "Ship the report")).toBeVisible({ timeout: 10_000 });

  // Card details: assign the teammate (highest priority).
  await card(page, "Ship the report").click();
  const panel = page.getByTestId("card-panel");
  await expect(panel).toBeVisible();
  await panel.getByTestId("members-edit").click();
  await page.locator(`[data-testid="member-option"][data-email="${MATE.email}"]`).click();
  await page.keyboard.press("Escape");
  await expect(panel.locator(`[data-testid="card-assignees"] [data-email="${MATE.email}"]`)).toBeVisible();
  // ...and the teammate's board shows the avatar live.
  await expect(card(mate, "Ship the report").getByTestId("tile-assignees")).toContainText("RR", { timeout: 10_000 });

  // Labels: create and apply one from the labels row.
  await panel.getByTestId("labels-edit").click();
  await page.getByTestId("label-create").click();
  await page.getByTestId("label-name").fill("Reports");
  await page.getByRole("radio", { name: "purple", exact: true }).click();
  await page.getByTestId("label-save").click();
  await page.getByTestId("label-option").first().click();
  await expect(page.getByTestId("label-option").first()).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(panel.getByTestId("card-labels")).toContainText("Reports");

  // Dates: a due date.
  await panel.getByTestId("card-due").click();
  await page.getByTestId("due-popover").getByTestId("picker-date").fill("2030-06-15");
  await page.getByTestId("picker-save").click();
  await expect(panel.getByTestId("card-due")).toContainText("2030");

  // Checklist with progress.
  await panel.getByTestId("bar-add").click();
  await page.getByTestId("add-checklist").click();
  await page.getByTestId("checklist-add").click();
  await panel.getByTestId("checklist-add-item").click();
  for (const item of ["Draft", "Review"]) {
    await panel.getByTestId("checklist-item-input").fill(item);
    await page.keyboard.press("Enter");
    await expect(panel.getByTestId("checklist-item").filter({ hasText: item })).toBeVisible();
  }
  await panel.getByRole("checkbox", { name: "Draft" }).click();
  await expect(panel.getByRole("checkbox", { name: "Draft" })).toBeChecked();
  await expect(card(page, "Ship the report").getByTestId("tile-checklist")).toHaveText(/1\/2/);

  // Rich-text description: formatting is saved and shown safely.
  await panel.getByTestId("edit-description").click();
  const editor = panel.getByTestId("description-editor");
  await editor.click();
  await page.keyboard.type("Numbers per operation ");
  await page.getByTestId("editor-bold").click();
  await page.keyboard.type("without names");
  await page.getByTestId("description-editor-save").click();
  await expect(panel.getByTestId("card-description").locator("strong")).toHaveText("without names");

  // Attachment: a file from the computer.
  await panel.getByTestId("bar-add").click();
  await page.getByTestId("add-attachment").click();
  await page.getByTestId("attachment-file").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(panel.locator('[data-testid="attachment"][data-name="notes.txt"]')).toBeVisible();

  // Comment with an @mention: the teammate gets a notification.
  await panel.getByTestId("write-comment").click();
  const comment = panel.getByTestId("comment-editor");
  await comment.click();
  await page.keyboard.type("Please check @Ril");
  await expect(panel.getByTestId("mention-list")).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.type("thanks");
  await page.getByTestId("comment-editor-save").click();
  await expect(panel.getByTestId("comment-body").first()).toContainText("@Riley Realtime");
  await expect(mate.getByTestId("notification-bell")).toHaveAccessibleName(/unread/, { timeout: 10_000 });

  // History shows who did what.
  const feed = panel.getByTestId("activity-feed");
  await expect(feed.locator('[data-kind="member_assigned"]')).toContainText("assigned Riley Realtime");
  await expect(feed.locator('[data-kind="label_added"]')).toContainText("Reports");
  await clearToasts(page);
  await page.waitForTimeout(300);
  expect(await axe(page, "card-panel-full")).toEqual([]);
  await screenshot(page, "desktop-card-essentials.png");

  // The teammate opens the notification, which leads to the card.
  await mate.getByTestId("notification-bell").click();
  await expect(mate.getByTestId("notifications")).toBeVisible();
  await screenshot(mate, "desktop-notifications.png");
  await mate.locator('[data-testid="notification"][data-kind="mention"]').first().click();
  await expect(mate.getByTestId("card-panel")).toBeVisible();
  await expect(mate.getByTestId("card-panel").getByRole("heading", { name: "Ship the report" })).toBeVisible();
  // Replying to the comment notifies its author.
  await mate.getByTestId("comment-reply").first().click();
  await mate.getByTestId("reply-editor").click();
  await mate.keyboard.type("On it");
  await mate.getByTestId("reply-editor-save").click();
  await expect(mate.getByTestId("comment-body").filter({ hasText: "On it" })).toHaveText(/@Avery Admin\s+On it/);
  await expect(page.getByTestId("card-panel").getByTestId("comment-body").filter({ hasText: "On it" })).toBeVisible({ timeout: 10_000 });
  await mate.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // List actions: add cards, sort by title, pin, and copy the list.
  for (const title of ["Zeta task", "Alpha task"]) await apiCall(page, "POST", `/api/workspaces/${ws}/boards/${b}/lists/${await listId(page, ws, b, "Doing")}/cards`, { title });
  await page.reload();
  await lane(page, "Doing").getByTestId("list-menu").click();
  await page.getByTestId("list-sort").click();
  await page.getByTestId("sort-title").click();
  await expect.poll(async () => lane(page, "Doing").locator('[data-testid="card"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-card-title")))).toEqual([
    "Alpha task",
    "Zeta task",
  ]);
  await lane(page, "Doing").getByTestId("list-menu").click();
  await page.getByTestId("list-pin").click();
  await expect(lane(page, "Doing").getByTestId("list-pinned")).toBeVisible();
  await expect(page.getByTestId("lane").first()).toHaveAttribute("data-list-title", "Doing");
  // Notifications are cleared first: dismissing one later would close the menu.
  await clearToasts(page);
  await lane(page, "Doing").getByTestId("list-menu").click();
  await expect(page.getByTestId("list-copy")).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SCREENSHOTS, "desktop-list-actions.png") });
  await page.getByTestId("list-copy").click();
  await page.getByTestId("list-action-submit").click();
  await expect(page.locator('[data-testid="lane"][data-list-title="Doing"]')).toHaveCount(2);
  await expect(lane(mate, "Doing")).toHaveCount(2, { timeout: 10_000 });

  await mateContext.close();
});

test("card moves sync between two signed-in sessions and survive a network cut", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const MOVER = { name: "Morgan Mover", email: "morgan@example.test", password: "another long passphrase" };
  await signIn(page, ADMIN);
  await openWorkspace(page, "Studio");
  await expect(page.getByRole("heading", { name: "Studio", level: 1 })).toBeVisible();
  const ws = new URL(page.url()).hash.split("/")[2]!;
  const board = await apiCall<{ board: { id: string } }>(page, "POST", `/api/workspaces/${ws}/boards`, { title: "Live moves" });
  const b = board.board.id;
  for (const title of ["To do", "Done"]) await apiCall(page, "POST", `/api/workspaces/${ws}/boards/${b}/lists`, { title });
  const todo = await listId(page, ws, b, "To do");
  for (const title of ["Alpha", "Beta", "Gamma"]) await apiCall(page, "POST", `/api/workspaces/${ws}/boards/${b}/lists/${todo}/cards`, { title });

  // A second person, signed in through the normal sign-in form in their own browser.
  const inv = await apiCall<{ token: string }>(page, "POST", `/api/workspaces/${ws}/invitations`, { role: "member" });
  const otherContext = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const other = await otherContext.newPage();
  await other.goto("/");
  const reg = await other.request.post("/api/auth/register", {
    headers: { "X-TC-Request": "1" },
    data: { email: MOVER.email, display_name: MOVER.name, password: MOVER.password, invite_token: inv.token },
  });
  expect(reg.status()).toBe(201);
  await otherContext.clearCookies();
  await signIn(other, MOVER);

  const boardUrl = `/#/w/${ws}/b/${b}`;
  await page.goto(boardUrl);
  await other.goto(boardUrl);
  await expect(lane(other, "To do").getByTestId("card")).toHaveCount(3);
  await expect(other.locator("html")).toHaveAttribute("data-live", "live");
  await expect(page.locator("html")).toHaveAttribute("data-live", "live");

  // 1. A mouse drag in one session moves the card in the other, without reloading.
  let moved = waitForMove(page);
  await mouseDrag(page, card(page, "Alpha"), lane(page, "Done").locator("ol"));
  expect((await moved).status()).toBe(200);
  await expect.poll(() => cardTitles(other, "Done"), { timeout: 10_000 }).toEqual(["Alpha"]);
  expect(await cardTitles(other, "To do")).toEqual(["Beta", "Gamma"]);

  // ...and the other way round, by keyboard.
  const beta = card(other, "Beta");
  await beta.focus();
  moved = waitForMove(other);
  await other.keyboard.press("Space");
  await other.waitForTimeout(200);
  await other.keyboard.press("ArrowRight");
  await other.waitForTimeout(300);
  await other.keyboard.press("Space");
  expect((await moved).status()).toBe(200);
  await expect.poll(() => cardTitles(page, "Done"), { timeout: 10_000 }).toContain("Beta");

  // 2. Network cut: the second session goes offline while the first keeps working.
  await otherContext.setOffline(true);
  await expect(other.locator("html")).toHaveAttribute("data-live", "offline");
  moved = waitForMove(page);
  await mouseDrag(page, card(page, "Gamma"), lane(page, "Done").locator("ol"));
  expect((await moved).status()).toBe(200);
  await page.waitForTimeout(1500);
  expect(await cardTitles(other, "To do"), "nothing arrives while offline").toEqual(["Gamma"]);

  // Back online: it reconnects by itself and catches up with what it missed...
  await otherContext.setOffline(false);
  await expect(other.locator("html")).toHaveAttribute("data-live", "live", { timeout: 15_000 });
  await expect.poll(() => cardTitles(other, "To do"), { timeout: 10_000 }).toEqual([]);
  expect(await cardTitles(other, "Done")).toContain("Gamma");
  // ...and live updates flow again on the new connection.
  moved = waitForMove(page);
  await mouseDrag(page, card(page, "Alpha"), lane(page, "To do").locator("ol"));
  expect((await moved).status()).toBe(200);
  await expect.poll(() => cardTitles(other, "To do"), { timeout: 10_000 }).toEqual(["Alpha"]);

  await otherContext.close();
});

async function listId(page: Page, ws: string, b: string, title: string): Promise<string> {
  const data = await apiCall<{ board: { lists: { id: string; title: string }[] } }>(page, "GET", `/api/workspaces/${ws}/boards/${b}`);
  return data.board.lists.find((l) => l.title === title)!.id;
}
