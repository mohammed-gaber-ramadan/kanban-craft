// The Help Center in the browser: finding things, links into it and out of it,
// what can be copied, looks in every theme and size, and no request to anywhere else.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, BASE_URL } from "./env";
import { apiCall, clearToasts, screenshot, settled, signIn } from "./helpers";

type Id = { id: string };

async function axe(page: Page) {
  await clearToasts(page);
  await page.waitForTimeout(150);
  await settled(page);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

const wider = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("help: from the menus to an article, search, and links to a heading", async ({ page }) => {
  await signIn(page, ADMIN);
  // Three ways in: navigation, account menu, command palette.
  await page.getByRole("link", { name: "Help Center" }).first().click();
  await expect(page).toHaveURL(/#\/help$/);
  await expect(page.getByTestId("help-category")).toHaveCount(9);
  await expect(page).toHaveTitle("Help Center · Kanban Craft");
  await screenshot(page, "help-center.png");
  await page.goto("/#/");
  await page.getByRole("button", { name: new RegExp(ADMIN.name) }).first().click();
  await page.getByTestId("open-help").click();
  await expect(page).toHaveURL(/#\/help$/);
  await page.goto("/#/");
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("help center");
  await page.locator('[data-item="help"]').click();
  await expect(page.getByTestId("help-category").first()).toBeVisible();

  // Browsing.
  await page.getByTestId("help-category").filter({ hasText: "Getting started" }).getByRole("link").first().click();
  await expect(page.getByTestId("help-article").getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("help-contents").first().getByRole("link", { name: /.+/ }).and(page.locator('[aria-current="page"]'))).toHaveCount(1);
  const first = page.url();
  await page.getByRole("navigation", { name: "More articles" }).getByRole("link").click();
  await expect(page).not.toHaveURL(first);

  // Full-text search: words from the middle of an article, and back again.
  const search = page.getByTestId("help-search");
  await search.fill("saved filter");
  await expect(page.getByTestId("help-result").first()).toContainText(/filter/i);
  await expect(page.getByTestId("help-result").first().locator("mark").first()).toBeVisible();
  await search.fill("revoke token");
  await expect(page.getByTestId("help-results")).toContainText("Access tokens");
  await screenshot(page, "help-search.png");
  await page.getByTestId("help-result").first().click();
  await expect(page.getByTestId("help-article")).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue("revoke token");
  await search.fill("zzzz qqqq");
  await expect(page.getByTestId("help-results")).toContainText("Nothing found");
  await expect(page.getByTestId("help-result")).toHaveCount(0);
  await page.getByRole("button", { name: "Clear the search" }).click();
  await expect(page.getByTestId("help-category")).toHaveCount(9);

  // A link to a heading opens there, also in a fresh page.
  await page.goto("/#/help/claude-desktop?at=start-using-it");
  await page.reload();
  const heading = page.locator("#start-using-it");
  await expect(heading).toBeInViewport();
  await expect(heading).toBeFocused();
  await expect(page).toHaveTitle(/Claude Desktop · Help Center · Kanban Craft/);
  await page.goto("/#/help/no-such-article");
  await expect(page.getByTestId("help-missing")).toBeVisible();
});

test("help: commands and prompts can be copied, with this app's address", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page, ADMIN);
  await page.goto("/#/help/claude-code");
  const commands = page.getByTestId("help-copy");
  await expect(commands.first()).toBeVisible();
  let mentioned = false;
  for (const b of await commands.all()) {
    await b.click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).not.toContain("{{");
    expect(copied.length).toBeGreaterThan(3);
    mentioned ||= copied.includes(`${BASE_URL}/mcp`);
  }
  expect(mentioned, "a command has the address of this server").toBe(true);
  await page.getByTestId("help-copy-prompt").first().click();
  expect((await page.evaluate(() => navigator.clipboard.readText())).length).toBeGreaterThan(10);
  await page.getByTestId("help-heading-link").first().click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`${BASE_URL}/#/help/claude-code?at=`);
});

test("help: every article opens, with its pictures, and nothing is asked of the internet", async ({ page }) => {
  test.setTimeout(120_000);
  const outside: string[] = [];
  const failed: string[] = [];
  page.on("request", (r) => {
    if (!r.url().startsWith(BASE_URL) && !/^(data|blob):/.test(r.url())) outside.push(r.url());
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().includes("/api/")) failed.push(`${r.status()} ${r.url()}`);
  });
  page.on("pageerror", (e) => failed.push(e.message));
  await signIn(page, ADMIN);
  await page.goto("/#/help");
  await expect(page.getByTestId("help-category")).toHaveCount(9);
  const links = await page.getByTestId("help-category").getByRole("link").evaluateAll((all) => all.map((a) => a.getAttribute("href")!));
  expect(links.length).toBeGreaterThan(40);
  let pictures = 0;
  for (const href of links) {
    await page.goto(`/${href}`);
    const body = page.getByTestId("help-body");
    await expect(body, href).toBeVisible();
    const imgs = body.locator("img");
    for (let i = 0; i < (await imgs.count()); i++) {
      await imgs.nth(i).scrollIntoViewIfNeeded();
      await expect.poll(() => imgs.nth(i).evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth), { message: href }).toBeGreaterThan(300);
      await expect(imgs.nth(i)).toHaveAttribute("alt", /.{8}/);
      pictures++;
    }
    expect(await wider(page), href).toBeLessThanOrEqual(0);
  }
  expect(pictures).toBeGreaterThanOrEqual(28);
  expect(outside).toEqual([]);
  expect(failed).toEqual([]);
});

test("help: accessible in five themes, light and dark", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  for (const theme of ["classic", "ocean", "forest", "slate", "aurora"])
    for (const mode of ["light", "dark"]) {
      await page.evaluate(([a, b]) => (localStorage.setItem("tc-theme", a!), localStorage.setItem("tc-app-theme", b!)), [mode, theme]);
      for (const at of ["/#/help", "/#/help/automation", "/#/help/claude-code", "/#/help?q=token"]) {
        await page.goto(at);
        if (at === "/#/help") await page.reload();
        await expect(page.getByTestId("help").getByRole("heading", { level: 1 })).toBeVisible();
        expect(await axe(page), `${theme} ${mode} ${at}`).toEqual([]);
      }
      if (theme === "aurora" && mode === "dark") {
        await page.goto("/#/help/automation");
        await screenshot(page, "help-dark.png");
      }
    }
  await page.evaluate(() => (localStorage.removeItem("tc-theme"), localStorage.removeItem("tc-app-theme")));
});

test("help: phone, tablet and keyboard", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, ADMIN);
  for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    for (const at of ["", "/find-your-way", "/automation-reference", "/codex", "?q=board"]) {
      await page.goto(`/#/help${at}`);
      await expect(page.getByTestId("help").getByRole("heading", { level: 1 })).toBeVisible();
      expect(await wider(page), `${width} ${at}`).toBeLessThanOrEqual(0);
      if (at !== "?q=board") expect(await axe(page), `${width} ${at}`).toEqual([]);
    }
    await page.goto("/#/help/find-your-way");
    await expect(page.getByTestId("help-body").locator("img").first()).toBeVisible();
    await screenshot(page, `help-article-${width}.png`);
  }
  // On a phone the contents are folded above the article.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/help/find-your-way");
  const contents = page.getByTestId("help-contents-small");
  await contents.locator("summary").first().click();
  await contents.locator("summary", { hasText: "Views and productivity" }).click();
  await contents.getByRole("link", { name: /six views/i }).click();
  await expect(page).toHaveURL(/#\/help\/six-views/);
  // By keyboard alone: type, go to the first result, open it.
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("/#/help");
  await page.getByTestId("help-search").focus();
  await page.keyboard.type("wip limit");
  await expect(page.getByTestId("help-result").first()).toBeVisible();
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press("Tab");
    if (await page.getByTestId("help-result").first().evaluate((el) => el === document.activeElement)) break;
  }
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("help-article")).toBeVisible();
});

test("help: before signing in, and Help beside complex things", async ({ page, browser }) => {
  const guest = await (await browser.newContext()).newPage();
  await guest.goto("/");
  await guest.getByTestId("auth-help").click();
  await expect(guest.getByTestId("help-category")).toHaveCount(9);
  expect(await axe(guest)).toEqual([]);
  await guest.goto("/#/help/first-account");
  await expect(guest.getByTestId("help-article")).toBeVisible();
  await guest.getByTestId("help-sign-in").click();
  await expect(guest.getByLabel("Email")).toBeVisible();
  await guest.context().close();

  await signIn(page, ADMIN);
  const ws = (await apiCall<{ workspace: Id }>(page, "POST", "/api/workspaces", { name: "Guide tests" })).workspace.id;
  const board = (await apiCall<{ board: Id }>(page, "POST", `/api/workspaces/${ws}/boards`, { title: "Guide" })).board.id;
  const follow = async (scope: string, article: RegExp) => {
    const link = page.getByTestId(scope).getByTestId("help-link").first();
    await expect(link).toBeVisible();
    const [tab] = await Promise.all([page.context().waitForEvent("page"), link.click()]);
    await expect(tab).toHaveURL(article);
    await expect(tab.getByTestId("help-article")).toBeVisible();
    await tab.close();
  };
  await page.goto(`/#/w/${ws}/b/${board}`);
  await page.getByTestId("open-automation").click();
  await follow("automation-sheet", /#\/help\/automation/);
  await page.keyboard.press("Escape");
  await page.goto("/#/integrations");
  await follow("dev-tokens", /#\/help\/access-tokens/);
  await follow("dev-desktop", /#\/help\/claude-desktop/);
  await follow("dev-chatgpt", /#\/help\/chatgpt/);
});
