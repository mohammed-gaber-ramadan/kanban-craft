// Accessibility (axe), light/dark themes, pseudo-RTL smoke test and tablet layout.
import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, ROOT } from "./env";
import { lane, screenshot, signIn, openWorkspace } from "./helpers";

const axeLog: Record<string, unknown> = {};

/** Runs axe (WCAG 2.0–2.2 A/AA rules), records the result and returns compact violation lines. */
async function axe(page: Page, name: string) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  axeLog[name] = {
    passes: result.passes.length,
    violations: result.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, targets: v.nodes.map((n) => n.target.join(" ")) })),
  };
  const out = path.join(ROOT, "test-results", "axe-results.json");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const previous = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : {};
  fs.writeFileSync(out, JSON.stringify({ ...previous, ...axeLog }, null, 2));
  return result.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

async function openBoard(page: Page) {
  await openWorkspace(page, "Studio");
  await page.getByRole("link", { name: /Launch/ }).first().click();
  await expect(page.getByRole("heading", { name: "Launch", level: 1 })).toBeVisible();
  await expect(page.getByTestId("lane").first()).toBeVisible();
}

test("accessibility: sign-in page has no WCAG A/AA violations", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(await axe(page, "sign-in")).toEqual([]);
});

test("accessibility and themes on workspace and board pages", async ({ page }) => {
  await signIn(page, ADMIN);
  await openWorkspace(page, "Studio");
  await expect(page.getByRole("heading", { name: "Studio", level: 1 })).toBeVisible();
  expect(await axe(page, "workspace-light")).toEqual([]);
  await screenshot(page, "desktop-workspace-light.png");

  await openBoard(page);
  expect(await axe(page, "board-light")).toEqual([]);

  // Phase 1B surfaces: card details panel and archived items.
  await page.locator('[data-testid="card"]').first().click();
  await expect(page.getByTestId("card-panel")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await axe(page, "card-panel-light")).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("card-panel")).toBeHidden();
  await page.getByTestId("open-archived").click();
  await expect(page.getByTestId("archived-sheet")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await axe(page, "archived-sheet-light")).toEqual([]);
  await page.getByRole("tab", { name: /Lists/ }).click();
  expect(await axe(page, "archived-sheet-lists-light")).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("archived-sheet")).toBeHidden();
  // Board settings with the background picker (each category).
  await page.getByTestId("open-board-settings").click();
  const settings = page.getByTestId("board-settings");
  await expect(settings).toBeVisible();
  await page.waitForTimeout(300);
  for (const tab of ["Solid", "Gradients", "Abstract", "Classic"]) {
    await settings.getByRole("tab", { name: tab }).click();
    expect(await axe(page, `board-settings-${tab.toLowerCase()}-light`)).toEqual([]);
  }
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  // Manual dark theme.
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("menuitemradio", { name: "Dark" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect(await axe(page, "board-dark")).toEqual([]);
  await screenshot(page, "desktop-board-dark.png");
  await page.locator('[data-testid="card"]').first().click();
  await expect(page.getByTestId("card-panel")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await axe(page, "card-panel-dark")).toEqual([]);
  await screenshot(page, "desktop-card-panel-dark.png");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("card-panel")).toBeHidden();
  await page.getByTestId("open-board-settings").click();
  await expect(page.getByTestId("board-settings")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await axe(page, "board-settings-dark")).toEqual([]);
  await page.keyboard.press("Escape");
  await page.getByTestId("open-archived").click();
  await expect(page.getByTestId("archived-sheet")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await axe(page, "archived-sheet-dark")).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("archived-sheet")).toBeHidden();
  // The choice survives a reload (stored preference, not a cookie).
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);

  // Following the system preference.
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("menuitemradio", { name: "System" }).click();
  await page.keyboard.press("Escape");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

test("pseudo-RTL smoke test: mirrored layout and externalised strings", async ({ page }) => {
  await signIn(page, ADMIN);
  await openBoard(page);
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("menuitemradio", { name: "Pseudo (RTL test)" }).click();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  // UI strings come from translation files (pseudo-localised); user content is not.
  await expect(page.getByRole("button", { name: /⟦/ }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Launch", level: 1 })).toBeVisible();
  // The rail sits on the right and lanes flow right-to-left.
  const rail = (await page.locator("aside").boundingBox())!;
  expect(rail.x).toBeGreaterThan(page.viewportSize()!.width / 2);
  const first = (await lane(page, "To do").boundingBox())!;
  const second = (await lane(page, "Doing").boundingBox())!;
  expect(first.x).toBeGreaterThan(second.x);
  expect(await axe(page, "board-pseudo-rtl")).toEqual([]);
  await screenshot(page, "desktop-board-pseudo-rtl.png");

  await page.getByRole("button", { name: new RegExp(ADMIN.name) }).click();
  await page.getByRole("menuitemradio", { name: /English|Éñĝľíšĥ/ }).click();
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
});

test("tablet layout has no page-level horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await signIn(page, ADMIN);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await openBoard(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await screenshot(page, "tablet-board.png");
});
