// Phone layout (Pixel 7 profile, touch): navigation sheet, no page-level
// horizontal overflow, and touch drag and drop that persists.
import { expect, test } from "@playwright/test";
import { ADMIN } from "./env";
import { apiCall, card, cardTitles, lane, signIn, touchDrag, waitForMove, screenshot, openWorkspace } from "./helpers";

test("mobile: navigation, layout and touch drag and drop", async ({ page, browserName }) => {
  // Only Chromium lets a test send real touch drags.
  test.skip(browserName !== "chromium", "needs Chromium's touch events");
  await signIn(page, ADMIN);
  await openWorkspace(page, "Studio");
  await expect(page.getByRole("heading", { name: "Studio", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open navigation" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await screenshot(page, "mobile-workspace.png");

  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(page.getByRole("navigation", { name: "Main navigation" }).last()).toBeVisible();
  await screenshot(page, "mobile-navigation.png");
  await page.keyboard.press("Escape");

  await page.getByRole("link", { name: /Launch/ }).click();
  await expect(page.getByRole("heading", { name: "Launch", level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await screenshot(page, "mobile-board.png");

  // Long-press "Review" in "To do" and drag it onto the next lane ("Doing").
  const doing = (await lane(page, "Doing").boundingBox())!;
  const viewport = page.viewportSize()!;
  // Just inside the next lane's visible edge, outside the auto-scroll zone.
  const target = { x: Math.min(doing.x + 10, viewport.width * 0.9), y: doing.y + 70 };
  const moved = waitForMove(page);
  await touchDrag(page, card(page, "Review"), target);
  expect((await moved).status()).toBe(200);
  await expect(lane(page, "Doing").getByTestId("card")).toHaveCount(3);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Launch", level: 1 })).toBeVisible();
  await expect.poll(async () => (await cardTitles(page, "Doing")).sort()).toEqual(["Brief", "Draft", "Review"]);
  expect(await cardTitles(page, "To do")).toEqual([]);
});

test("mobile: full-screen card details and touch list reordering", async ({ page, browserName }) => {
  // Only Chromium lets a test send real touch drags.
  test.skip(browserName !== "chromium", "needs Chromium's touch events");
  await signIn(page, ADMIN);
  await openWorkspace(page, "Studio");
  await page.getByRole("link", { name: /Launch/ }).click();
  await expect(page.getByRole("heading", { name: "Launch", level: 1 })).toBeVisible();
  const order = () => page.getByTestId("lane").evaluateAll((els) => els.map((e) => e.getAttribute("data-list-title")));
  await expect.poll(order).toEqual(["To do", "Doing", "Done"]);

  // A tap opens the card as a full-screen sheet.
  const viewport = page.viewportSize()!;
  await page.getByTestId("board-canvas").evaluate((el) => el.scrollTo({ left: 400 }));
  await card(page, "Brief").tap();
  const panel = page.getByTestId("card-panel");
  await expect(panel.getByRole("heading", { name: "Brief" })).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(Math.round(box.width)).toBe(viewport.width);
  expect(Math.round(box.height)).toBeGreaterThanOrEqual(viewport.height - 1);
  await screenshot(page, "mobile-card-panel.png");

  // Long one-line content (a web link attachment) never makes the sheet wider
  // than the phone: nothing may need sideways scrolling.
  const [, , ws, , boardId, , cardId] = new URL(page.url()).hash.split("/");
  const base = `/api/workspaces/${ws}/boards/${boardId}/cards/${cardId}`;
  const link = await apiCall<{ id: string }>(page, "POST", `${base}/attachments`, {
    url: "https://example.com/a/very/long/path/that/does/not/wrap/on/a/phone/screen?with=parameters",
    name: "A rather long link name that has to be shortened on a small screen",
  });
  await expect(panel.getByTestId("attachment")).toBeVisible({ timeout: 10_000 });
  const overflow = await panel.evaluate((el) =>
    [el, ...el.querySelectorAll("*")].filter((x) => x.getBoundingClientRect().right > window.innerWidth + 1 && x.getBoundingClientRect().width > 0).length,
  );
  expect(overflow, "nothing in card details is wider than the phone").toBe(0);
  await apiCall(page, "DELETE", `${base}/attachments/${link.id}`);
  await expect(panel.getByTestId("attachment")).toHaveCount(0, { timeout: 10_000 });
  await panel.getByRole("button", { name: "Close" }).tap();
  await expect(panel).toBeHidden();

  // Long-press the "Doing" handle and drag it to the start: Doing, To do, Done.
  await page.getByTestId("board-canvas").evaluate((el) => el.scrollTo({ left: 0 }));
  let moved = page.waitForResponse((r) => r.url().includes("/lists/") && r.url().endsWith("/move") && r.ok());
  await touchDrag(page, lane(page, "Doing").getByTestId("list-handle"), { x: 30, y: (await lane(page, "To do").boundingBox())!.y + 20 });
  await moved;
  await expect.poll(order).toEqual(["Doing", "To do", "Done"]);
  // Put it back (the later projects expect the original order).
  await page.getByTestId("board-canvas").evaluate((el) => el.scrollTo({ left: 0 }));
  moved = page.waitForResponse((r) => r.url().includes("/lists/") && r.url().endsWith("/move") && r.ok());
  await touchDrag(page, lane(page, "To do").getByTestId("list-handle"), { x: 30, y: (await lane(page, "Doing").boundingBox())!.y + 20 });
  await moved;
  await expect.poll(order).toEqual(["To do", "Doing", "Done"]);
  await page.reload();
  await expect.poll(order).toEqual(["To do", "Doing", "Done"]);
});

test("mobile: board background customisation and archived items", async ({ page }) => {
  await signIn(page, ADMIN);
  await openWorkspace(page, "Studio");
  await page.getByRole("link", { name: /Launch/ }).click();
  await expect(page.getByRole("heading", { name: "Launch", level: 1 })).toBeVisible();
  const viewport = page.viewportSize()!;

  await page.getByTestId("open-board-settings").tap();
  const settings = page.getByTestId("board-settings");
  await expect(settings).toBeVisible();
  // Full width, nothing sticking out, the miniature preview in view.
  expect(Math.round((await settings.boundingBox())!.width)).toBe(viewport.width);
  expect(await settings.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await expect(settings.getByTestId("background-preview")).toBeVisible();
  await settings.getByRole("tab", { name: "Abstract" }).tap();
  await settings.getByRole("radio", { name: "Soft Mesh" }).tap();
  await expect(settings.getByTestId("background-preview")).toHaveAttribute("data-background", "soft-mesh");
  await expect(page.getByTestId("board-surface")).toHaveAttribute("data-background", "soft-mesh");
  await screenshot(page, "mobile-board-settings.png");
  const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.ok());
  await settings.getByRole("button", { name: "Save" }).tap();
  await saved;
  await expect(settings).toBeHidden();
  await page.reload();
  await expect(page.getByTestId("board-surface")).toHaveAttribute("data-background", "soft-mesh");
  await screenshot(page, "mobile-board-background.png");

  // Archived items on a phone: full width, readable, the restore button fully visible.
  await card(page, "Draft").tap();
  const panel = page.getByTestId("card-panel");
  await expect(panel.getByRole("heading", { name: "Draft" })).toBeVisible();
  const archived = page.waitForResponse((r) => r.url().includes("/archive") && r.ok());
  await panel.getByTestId("card-actions").tap();
  await page.getByRole("menuitem", { name: "Archive card" }).tap();
  await archived;
  await expect(panel).toBeHidden();
  await page.getByTestId("board-menu").tap();
  await page.getByTestId("board-menu-archived").tap();
  const sheet = page.getByTestId("archived-sheet");
  const row = sheet.locator('[data-testid="archived-card"][data-title="Draft"]');
  await expect(row).toBeVisible();
  await expect(sheet.getByRole("tab", { name: /Cards/ })).toContainText("1");
  const button = row.getByRole("button", { name: "Restore card Draft" });
  const b = (await button.boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(viewport.width);
  expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await screenshot(page, "mobile-archived-items.png");
  const restored = page.waitForResponse((r) => r.url().includes("/restore") && r.ok());
  await button.tap();
  await restored;
  await expect(sheet.getByText("No archived cards")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card(page, "Draft")).toBeVisible();
});
