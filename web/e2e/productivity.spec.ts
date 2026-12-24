// v0.2.0 in the browser: dashboard, My work, priorities, filters (address,
// saved and preferred), view sorting, table and calendar views, insights, the
// board's history, bulk changes with Undo, search and commands (Ctrl+K), what a
// teammate may (not) find, and live updates between two signed-in people.
import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, ROOT } from "./env";
import {
  apiCall,
  card,
  clearToasts,
  lane,
  openWorkspace,
  screenshot,
  signIn,
} from "./helpers";

const MATE = {
  name: "Pat Planner",
  email: "pat@example.test",
  password: "a long planning passphrase",
};

async function axe(page: Page, name: string) {
  // Notifications come and go; the page itself is what is checked.
  await clearToasts(page);
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const out = path.join(ROOT, "test-results", "axe-results.json");
  const previous = fs.existsSync(out)
    ? JSON.parse(fs.readFileSync(out, "utf8"))
    : {};
  previous[name] = {
    passes: result.passes.length,
    violations: result.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      targets: v.nodes.map((n) => n.target.join(" ")),
    })),
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(previous, null, 2));
  return result.violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
}

const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const ok = (page: Page, part: string, method = "POST") =>
  page.waitForResponse(
    (r) => r.url().includes(part) && r.request().method() === method && r.ok(),
  );

test("productivity and insights end to end", async ({ page, browser }) => {
  test.setTimeout(240_000);
  await signIn(page, ADMIN);
  // Home is the personal dashboard.
  await expect(page.getByTestId("dashboard")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Hello");
  await openWorkspace(page, "Studio");
  const ws = new URL(page.url()).hash.split("/")[2]!;
  const me = (await apiCall<{ user: { id: string } }>(page, "GET", "/api/me"))
    .user.id;

  // A board with lists, labels and cards (one with a description to search).
  const b = (
    await apiCall<{ board: { id: string } }>(
      page,
      "POST",
      `/api/workspaces/${ws}/boards`,
      { title: "Sprint" },
    )
  ).board.id;
  const B = `/api/workspaces/${ws}/boards/${b}`;
  const lists: Record<string, string> = {};
  for (const title of ["Todo", "Doing", "Done"])
    lists[title] = (
      await apiCall<{ list: { id: string } }>(page, "POST", `${B}/lists`, {
        title,
      })
    ).list.id;
  const cards: Record<string, string> = {};
  for (const title of [
    "Write docs",
    "Fix login bug",
    "Plan retro",
    "Order laptops",
  ]) {
    cards[title] = (
      await apiCall<{ card: { id: string } }>(
        page,
        "POST",
        `${B}/lists/${lists.Todo}/cards`,
        { title },
      )
    ).card.id;
  }
  await apiCall(page, "PATCH", `${B}/cards/${cards["Plan retro"]}`, {
    description: "Book a room and collect feedback from the team",
    expected_version: 1,
  });
  await apiCall(
    page,
    "PUT",
    `${B}/cards/${cards["Fix login bug"]}/assignees/${me}`,
  );
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  await apiCall(page, "PUT", `${B}/cards/${cards["Fix login bug"]}/dates`, {
    start_at: null,
    due_at: yesterday,
    due_complete: false,
    reminder_minutes: null,
  });

  // A teammate (workspace member) and a private board they aren't on.
  const inv = await apiCall<{ token: string }>(
    page,
    "POST",
    `/api/workspaces/${ws}/invitations`,
    { role: "member" },
  );
  const mateContext = await browser.newContext({
    viewport: { width: 1280, height: 860 },
  });
  const mate = await mateContext.newPage();
  await mate.goto("/");
  const reg = await mate.request.post("/api/auth/register", {
    headers: { "X-TC-Request": "1" },
    data: {
      email: MATE.email,
      display_name: MATE.name,
      password: MATE.password,
      invite_token: inv.token,
    },
  });
  expect(reg.status()).toBe(201);
  const secretBoard = (
    await apiCall<{ board: { id: string } }>(
      page,
      "POST",
      `/api/workspaces/${ws}/boards`,
      { title: "Board of directors", visibility: "private" },
    )
  ).board.id;
  const sl = (
    await apiCall<{ list: { id: string } }>(
      page,
      "POST",
      `/api/workspaces/${ws}/boards/${secretBoard}/lists`,
      { title: "Agenda" },
    )
  ).list.id;
  await apiCall(
    page,
    "POST",
    `/api/workspaces/${ws}/boards/${secretBoard}/lists/${sl}/cards`,
    { title: "Confidential acquisition memo" },
  );

  // --- My work: the assigned, overdue card, opened straight from the list.
  await page.goto("/#/my-work");
  const overdue = page.getByTestId("work-group-overdue");
  await expect(
    overdue.locator('[data-card-title="Fix login bug"]'),
  ).toBeVisible();
  expect(await axe(page, "my-work")).toEqual([]);
  await overdue.getByRole("link", { name: "Fix login bug" }).click();
  await expect(page.getByTestId("card-panel")).toBeVisible();

  // --- Priority in card details, shown on the tile and live for the teammate.
  const boardUrl = `/#/w/${ws}/b/${b}`;
  await mate.goto(boardUrl);
  await mate.reload();
  await expect(lane(mate, "Todo").getByTestId("card")).toHaveCount(4);
  const prioritySaved = ok(page, "/priority", "PUT");
  await page.getByTestId("card-priority-select").selectOption("4");
  await prioritySaved;
  await page.keyboard.press("Escape");
  await expect(
    card(page, "Fix login bug").getByTestId("tile-priority"),
  ).toHaveAttribute("data-priority", "4");
  await expect(
    card(mate, "Fix login bug").getByTestId("tile-priority"),
  ).toHaveAttribute("data-priority", "4", { timeout: 10_000 });

  // --- Filters: combine, see chips and counts, kept in the address and after a reload.
  await page.getByTestId("open-filters").click();
  const sheet = page.getByTestId("filter-sheet");
  await sheet.getByTestId("filter-priority-urgent").click();
  await sheet.getByTestId("filter-due-overdue").click();
  await expect(sheet.getByTestId("filter-count")).toHaveText(
    "Showing 1 of 4 cards",
  );
  expect(await axe(page, "filter-sheet")).toEqual([]);
  await screenshot(page, "desktop-filters.png");
  // Save it, and make it the preferred filter for this board.
  await sheet.getByTestId("saved-filter-name").fill("Fire drill");
  const created = ok(page, "/filters");
  await sheet.getByTestId("save-filter").click();
  await created;
  const preferred = ok(page, "/filters/", "PATCH");
  await sheet
    .locator('[data-testid="saved-filter"][data-name="Fire drill"]')
    .getByTestId("prefer-saved-filter")
    .click();
  await preferred;
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("filter-chip")).toHaveCount(2);
  await expect(page.getByTestId("match-count")).toHaveText("1 of 4 cards");
  expect(page.url()).toContain("p=4");
  await page.reload();
  await expect(page.getByTestId("lane").getByTestId("card")).toHaveCount(1);
  await page.getByTestId("clear-filters").click();
  await expect(lane(page, "Todo").getByTestId("card")).toHaveCount(4);
  // Keyword filter finds words in descriptions (searched on the server).
  await page.getByTestId("open-filters").click();
  await page.getByTestId("filter-keyword").fill("feedback");
  await expect(page.getByTestId("filter-count")).toHaveText(
    "Showing 1 of 4 cards",
  );
  await page.keyboard.press("Escape");
  await expect(card(page, "Plan retro")).toBeVisible();
  await page.getByTestId("clear-filters").click();
  // The preferred filter applies when the board opens without one in its address.
  await page.goto(`/#/w/${ws}`);
  await page
    .getByRole("link", { name: /Sprint/ })
    .first()
    .click();
  await expect(page.getByTestId("filter-chip")).toHaveCount(2);
  await page.getByTestId("clear-filters").click();
  await expect(lane(page, "Todo").getByTestId("card")).toHaveCount(4);

  // --- View sorting: display only, dragging paused, saved order unchanged.
  await page.getByTestId("open-filters").click();
  await page.getByTestId("filter-sort").selectOption("title");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("sorted-note")).toBeVisible();
  await expect
    .poll(() =>
      lane(page, "Todo")
        .locator('[data-testid="card"]')
        .evaluateAll((els) =>
          els.map((e) => e.getAttribute("data-card-title")),
        ),
    )
    .toEqual(["Fix login bug", "Order laptops", "Plan retro", "Write docs"]);
  await expect(card(page, "Write docs")).not.toHaveAttribute(
    "aria-roledescription",
    "sortable",
  );
  await page.getByRole("button", { name: "Back to manual order" }).click();
  await expect
    .poll(() =>
      lane(page, "Todo")
        .locator('[data-testid="card"]')
        .evaluateAll((els) =>
          els.map((e) => e.getAttribute("data-card-title")),
        ),
    )
    .toEqual(["Write docs", "Fix login bug", "Plan retro", "Order laptops"]);

  // --- Table view: inline edits that the board (and the teammate) see.
  await page.getByTestId("view-table").click();
  const row = (title: string) =>
    page.locator(`[data-testid="table-row"][data-card-title="${title}"]`);
  await expect(row("Write docs")).toBeVisible();
  let saved = ok(page, "/priority", "PUT");
  await row("Write docs").getByTestId("table-priority").selectOption("3");
  await saved;
  saved = ok(page, "/move");
  await row("Write docs")
    .getByTestId("table-list")
    .selectOption({ label: "Doing" });
  await saved;
  saved = ok(page, "/cards/bulk");
  await row("Order laptops").getByTestId("table-complete").check();
  await saved;
  await expect(
    row("Order laptops").getByTestId("table-complete"),
  ).toBeChecked();
  expect(await axe(page, "table-view")).toEqual([]);
  await clearToasts(page);
  await screenshot(page, "desktop-table.png");
  await expect(
    lane(mate, "Doing").locator('[data-card-title="Write docs"]'),
  ).toBeVisible({ timeout: 10_000 });

  // --- Calendar view: scheduled and unscheduled cards; drag to schedule.
  await page.getByTestId("view-calendar").click();
  await expect(page.getByTestId("calendar-view")).toBeVisible();
  await expect(
    page.locator(
      `[data-testid="calendar-day"][data-day="${dayKey(new Date(yesterday))}"] [data-card-title="Fix login bug"]`,
    ),
  ).toBeVisible();
  const unscheduled = page
    .getByTestId("calendar-unscheduled")
    .locator('[data-card-title="Plan retro"]');
  const today = page.locator(
    `[data-testid="calendar-day"][data-day="${dayKey(new Date())}"]`,
  );
  saved = ok(page, "/dates", "PUT");
  await unscheduled.dragTo(today);
  await saved;
  await expect(today.locator('[data-card-title="Plan retro"]')).toBeVisible();
  expect(await axe(page, "calendar-view")).toEqual([]);
  await clearToasts(page);
  await screenshot(page, "desktop-calendar.png");
  await page.getByTestId("calendar-week").click();
  await expect(page.getByTestId("calendar-day")).toHaveCount(7);
  await page.getByTestId("view-board").click();

  // --- Insights: live numbers that lead to filters.
  await page.getByTestId("open-insights").click();
  const insights = page.getByTestId("insights-sheet");
  await expect(insights.getByTestId("insight-total")).toContainText("4");
  await expect(insights.getByTestId("insight-completed")).toContainText("1");
  expect(await axe(page, "insights")).toEqual([]);
  await screenshot(page, "desktop-insights.png");
  await insights
    .getByTestId("insight-priorities")
    .getByTestId("insight-row")
    .first()
    .click();
  await expect(page.getByTestId("filter-chip")).toHaveCount(1);
  await page.getByTestId("clear-filters").click();

  // --- Board activity: who did what, filterable, paged.
  await page.getByTestId("open-activity").click();
  const feed = page.getByTestId("activity-sheet");
  await expect(
    feed.locator('[data-kind="priority_changed"]').first(),
  ).toBeVisible();
  await expect(
    feed.locator('[data-kind="list_created"]').first(),
  ).toBeVisible();
  await feed.getByTestId("activity-filter").selectOption("members");
  await expect(feed.getByTestId("feed-entry")).toHaveCount(1);
  await expect(feed.locator('[data-kind="member_assigned"]')).toBeVisible();
  await page.keyboard.press("Escape");

  // --- Bulk changes with Undo, and an archive that asks first.
  await page.getByTestId("select-cards").click();
  await card(page, "Plan retro").click();
  await card(page, "Fix login bug").click();
  await expect(page.getByTestId("bulk-count")).toHaveText("2 cards selected");
  saved = ok(page, "/cards/bulk");
  await page.getByTestId("bulk-priority").selectOption("1");
  await saved;
  await expect(
    card(page, "Plan retro").getByTestId("tile-priority"),
  ).toHaveAttribute("data-priority", "1");
  await clearToasts(page);
  await screenshot(page, "desktop-bulk.png");
  // Undo the last change from its notification.
  await page.getByTestId("bulk-priority").selectOption("2");
  await expect(
    card(page, "Plan retro").getByTestId("tile-priority"),
  ).toHaveAttribute("data-priority", "2");
  await page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "Changed the priority" })
    .last()
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(
    card(page, "Plan retro").getByTestId("tile-priority"),
  ).toHaveAttribute("data-priority", "1");
  await expect(
    card(page, "Fix login bug").getByTestId("tile-priority"),
  ).toHaveAttribute("data-priority", "1");
  await page.getByTestId("bulk-archive").click();
  saved = ok(page, "/cards/bulk");
  await page.getByTestId("bulk-archive-confirm").click();
  await saved;
  await expect(card(page, "Plan retro")).toHaveCount(0);
  await expect(card(mate, "Plan retro")).toHaveCount(0, { timeout: 10_000 });
  await page.getByTestId("bulk-close").click();

  // --- Search and commands: Ctrl+K finds cards (also by description) and creates cards.
  await page.keyboard.press("Control+k");
  const palette = page.getByTestId("command-palette");
  await expect(palette).toBeVisible();
  await page.getByTestId("palette-input").fill("laptops");
  await expect(palette.locator('[data-item^="sc-"]')).toHaveCount(1);
  expect(await axe(page, "command-palette")).toEqual([]);
  await screenshot(page, "desktop-command-palette.png");
  await page.getByTestId("palette-input").fill("Prepare demo");
  await palette.locator(`[data-item="new-card-${lists.Todo}"]`).click();
  await expect(card(page, "Prepare demo")).toBeVisible();
  // Keyboard only: find and open a card.
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("Order laptops");
  await expect(palette.locator('[data-item^="sc-"]').first()).toBeVisible();
  for (let i = 0; i < 10; i++) {
    const selected = await palette
      .locator('[aria-selected="true"]')
      .getAttribute("data-item");
    if (selected?.startsWith("sc-")) break;
    await page.keyboard.press("ArrowDown");
  }
  await page.keyboard.press("Enter");
  await expect(
    page
      .getByTestId("card-panel")
      .getByRole("heading", { name: "Order laptops" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  // --- The teammate can't discover the private board: search, dashboard, feed.
  await mate.keyboard.press("Control+k");
  const results = mate.locator(
    '[data-testid="palette-item"][data-item^="sc-"], [data-testid="palette-item"][data-item^="sb-"]',
  );
  for (const q of ["acquisition", "directors", "memo"]) {
    const searched = mate.waitForResponse(
      (r) => r.url().includes(`/api/search?q=${q}`) && r.ok(),
    );
    await mate.getByTestId("palette-input").fill(q);
    await searched;
    await expect(results).toHaveCount(0);
  }
  await mate.keyboard.press("Escape");
  const hiddenFeed = await mate.request.get(
    `/api/workspaces/${ws}/boards/${secretBoard}/activity`,
  );
  expect(hiddenFeed.status()).toBe(404);
  await mate.goto("/");
  await expect(mate.getByTestId("dashboard")).toBeVisible();
  await expect(mate.getByTestId("dashboard")).not.toContainText(
    "Board of directors",
  );
  // The owner does find it.
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("acquisition");
  await expect(page.getByTestId("palette-results")).toContainText(
    "Confidential acquisition memo",
  );
  await page.keyboard.press("Escape");

  // --- Dashboard: actionable sections.
  await page.goto("/");
  await expect(page.getByTestId("home-summary")).toBeVisible();
  await expect(
    page.getByTestId("home-recent-boards").getByText("Sprint"),
  ).toBeVisible();
  expect(await axe(page, "dashboard")).toEqual([]);
  await screenshot(page, "desktop-dashboard.png");
  await mateContext.close();
});

test.describe("phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  test("dashboard, My work and the board toolbar fit a phone", async ({
    page,
  }) => {
    await signIn(page, ADMIN);
    await expect(page.getByTestId("dashboard")).toBeVisible();
    const overflow = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
    expect(await overflow()).toBeLessThanOrEqual(1);
    await page.goto("/#/my-work");
    await expect(page.getByTestId("my-work")).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(1);
    await openWorkspace(page, "Studio");
    await page
      .getByRole("link", { name: /Sprint/ })
      .first()
      .click();
    await expect(page.getByTestId("board-toolbar")).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(1);
    await page.getByTestId("view-calendar").click();
    await expect(page.getByTestId("calendar-view")).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(1);
    await clearToasts(page);
    await screenshot(page, "mobile-calendar.png");
  });
});
