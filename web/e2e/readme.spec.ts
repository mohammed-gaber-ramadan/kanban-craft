// Screenshots for the public README, made from fictional sample data on a fresh
// test database (never real data). Opt-in: run with TC_README_SHOTS=1
//   npx playwright test --project=readme
// Writes docs/images/*.png; TC_README_ONLY=timeline,table leaves the others as they are.
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ROOT } from "./env";
import { card, clearToasts, lane } from "./helpers";
import { seed, seedMore } from "./sample";

const OUT = path.join(ROOT, "docs", "images");
const ONLY = process.env.TC_README_ONLY?.split(",");
async function shot(page: Page, name: string) {
  if (ONLY && !ONLY.includes(name.replace(".png", ""))) return;
  await clearToasts(page);
  await page.mouse.move(0, 0);
  // No leftover focus ring from an earlier click (an open palette keeps its own).
  await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (el && !el.closest("[role=dialog]")) el.blur();
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, name) });
}

test("README screenshots from sample data", async ({ page, browser }) => {
  test.skip(
    process.env.TC_README_SHOTS !== "1",
    "opt-in: set TC_README_SHOTS=1",
  );
  test.setTimeout(180_000);
  const ids = await seed(page, browser);
  const boardUrl = `/#/w/${ids.ws}/b/${ids.board}`;

  // 1. The board. (The page was loaded before the first account existed.)
  await page.goto(boardUrl);
  await page.reload();
  await expect(card(page, "Design the new home page")).toBeVisible();
  await expect(lane(page, "Done").getByTestId("card")).toHaveCount(2);
  await shot(page, "board.png");

  // 2. Card details.
  await card(page, "Design the new home page").click();
  const panel = page.getByTestId("card-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("comment-body").first()).toBeVisible();
  await expect(panel.locator("img").first()).toBeVisible();
  await shot(page, "card-details.png");
  await page.keyboard.press("Escape");

  // 3. Workspace overview.
  await page.goto(`/#/w/${ids.ws}`);
  await expect(
    page.getByRole("heading", { name: "Northwind Studio", level: 1 }),
  ).toBeVisible();
  await shot(page, "workspace.png");

  const state = await page.context().storageState();

  // 4. Dark theme.
  const dark = await browser.newContext({
    storageState: state,
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
  });
  await dark.addInitScript(() => localStorage.setItem("tc-theme", "dark"));
  const darkPage = await dark.newPage();
  await darkPage.goto(boardUrl);
  await expect(card(darkPage, "Design the new home page")).toBeVisible();
  await shot(darkPage, "board-dark.png");
  await dark.close();

  // 5. Phone.
  const phone = await browser.newContext({
    storageState: state,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const phonePage = await phone.newPage();
  await phonePage.goto(boardUrl);
  await expect(
    card(phonePage, "Collect customer quotes for the home page"),
  ).toBeVisible();
  await shot(phonePage, "phone-board.png");
  await phonePage.goto(`${boardUrl}/c/${ids.hero}`);
  await expect(phonePage.getByTestId("card-panel")).toBeVisible();
  const wide = await phonePage
    .getByTestId("card-panel")
    .evaluate(
      (el) =>
        [el, ...el.querySelectorAll("*")].filter(
          (x) =>
            x.getBoundingClientRect().right > window.innerWidth + 1 &&
            x.getBoundingClientRect().width > 0,
        ).length,
    );
  expect(wide, "card details fit the phone").toBe(0);
  await shot(phonePage, "phone-card.png");
  await phone.close();

  // 6. v0.2.0 views on the same sample board.
  await page.goto(`${boardUrl}?view=table`);
  await expect(page.getByTestId("table-view")).toBeVisible();
  await shot(page, "table.png");
  await page.goto(`${boardUrl}?view=calendar`);
  await expect(page.getByTestId("calendar-view")).toBeVisible();
  await shot(page, "calendar.png");
  await page.goto(boardUrl);
  await page.getByTestId("open-insights").click();
  await expect(page.getByTestId("insights-sheet")).toBeVisible();
  await shot(page, "insights.png");
  await page.keyboard.press("Escape");
  await page.goto(`${boardUrl}?p=4,3&sort=due`);
  await expect(page.getByTestId("filter-chip")).toHaveCount(3); // two priorities and the sort
  await shot(page, "filtered-board.png");
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("home page");
  await expect(page.locator('[data-item^="sc-"]').first()).toBeVisible();
  await shot(page, "command-palette.png");
  await page.keyboard.press("Escape");
  await page.goto("/");
  await expect(page.getByTestId("home-recent-boards")).toBeVisible();
  await shot(page, "dashboard.png");
  await page.goto("/#/my-work");
  await expect(page.getByTestId("work-card").first()).toBeVisible();
  await shot(page, "my-work.png");

  // 7. v0.3.0: custom fields, places, an automation and the new views.
  await seedMore(page, ids);

  await page.goto(`${boardUrl}?view=timeline`);
  await expect(page.getByTestId("timeline-view")).toBeVisible();
  await shot(page, "timeline.png");
  await page.goto(`${boardUrl}?view=dashboard`);
  await expect(page.getByTestId("chart-field").first()).toBeVisible();
  await shot(page, "board-dashboard.png");
  await page.goto(`${boardUrl}?view=map`);
  await expect(page.getByTestId("map-pin")).toHaveCount(4);
  await shot(page, "map.png");
  await page.goto(boardUrl);
  await expect(card(page, "Design the new home page").getByTestId("tile-field").first()).toBeVisible();
  await page.getByTestId("open-automation").click();
  await expect(page.getByTestId("automation-sheet").getByTestId("auto-item").first()).toBeVisible();
  await shot(page, "automation.png");
  await page.keyboard.press("Escape");
  await page.goto(`/#/w/${ids.ws}`);
  await page.getByTestId("open-templates").click();
  await expect(page.getByTestId("template-item").first()).toBeVisible();
  await shot(page, "templates.png");
  await page.keyboard.press("Escape");

  // 8. App themes: the same board in Forest (light) and Aurora (dark).
  for (const [theme, mode, file] of [["forest", "light", "theme-forest.png"], ["aurora", "dark", "theme-aurora-dark.png"]] as const) {
    const ctx = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 1440, height: 900 }, colorScheme: mode });
    await ctx.addInitScript(([t, m]) => {
      localStorage.setItem("tc-app-theme", t);
      localStorage.setItem("tc-theme", m);
    }, [theme, mode]);
    const p = await ctx.newPage();
    await p.goto(boardUrl);
    await expect(p.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(card(p, "Design the new home page")).toBeVisible();
    await shot(p, file);
    await ctx.close();
  }
});
