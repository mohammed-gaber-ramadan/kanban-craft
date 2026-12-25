// Phase 1G: the calendar and time picker in two time zones, Add in the
// header of a card on every kind of screen, the Developer integrations page
// (a token from creation to revocation, used by a real MCP client session), my
// checklist items in My work, home and the calendar, links to copy, moving a
// card to another board and adding several cards at once. Each test makes its
// own workspace, so none depends on another.
import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContextOptions, type Locator, type Page } from "@playwright/test";
import { ADMIN, BASE_URL, ROOT } from "./env";
import { apiCall, card, cardAction, cardTitles, choose, clearToasts, copyText, lane, pasted, screenshot, signIn } from "./helpers";

type Id = { id: string };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PASSWORD = "a long phase one g passphrase";
const panelOf = (page: Page) => page.getByTestId("card-panel");

async function axe(page: Page, name: string, opts: { exclude?: string; include?: string } = {}) {
  await clearToasts(page);
  await page.waitForTimeout(250);
  let builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]);
  if (opts.exclude) builder = builder.exclude(opts.exclude);
  if (opts.include) builder = builder.include(opts.include);
  const result = await builder.analyze();
  const out = path.join(ROOT, "test-results", "axe-results.json");
  const previous = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : {};
  previous[name] = {
    passes: result.passes.length,
    violations: result.violations.map((v) => ({ id: v.id, impact: v.impact, targets: v.nodes.map((n) => n.target.join(" ")) })),
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(previous, null, 2));
  return result.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

async function make(page: Page, team: string, titles: string[]) {
  const ws = (await apiCall<{ workspace: Id }>(page, "POST", "/api/workspaces", { name: team })).workspace.id;
  const b = (await apiCall<{ board: Id }>(page, "POST", `/api/workspaces/${ws}/boards`, { title: `${team} board` })).board.id;
  const B = `/api/workspaces/${ws}/boards/${b}`;
  const list = (await apiCall<{ list: Id }>(page, "POST", `${B}/lists`, { title: "Backlog" })).list.id;
  await apiCall(page, "POST", `${B}/lists`, { title: "Done" });
  const cards: string[] = [];
  for (const title of titles) cards.push((await apiCall<{ card: Id }>(page, "POST", `${B}/lists/${list}/cards`, { title })).card.id);
  return { ws, b, B, list, cards, C: `${B}/cards/${cards[0]}`, url: `/#/w/${ws}/b/${b}`, cardUrl: `/#/w/${ws}/b/${b}/c/${cards[0]}` };
}

let serial = 0;
/** Somebody else, signed in on a page of their own. */
async function join(page: Page, browser: Browser, ws: string, name: string, role = "member", options: BrowserContextOptions = {}) {
  const { token } = await apiCall<{ token: string }>(page, "POST", `/api/workspaces/${ws}/invitations`, { role });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: BASE_URL, ...options });
  const theirs = await context.newPage();
  await theirs.goto("/");
  const r = await theirs.request.post("/api/auth/register", {
    headers: { "X-TC-Request": "1" },
    data: { email: `phase-1g-${Date.now()}-${serial++}@example.test`, display_name: name, password: PASSWORD, invite_token: token },
  });
  expect(r.status()).toBe(201);
  // The next address is loaded afresh, signed in.
  await theirs.goto("about:blank");
  return { id: ((await r.json()) as { user: Id }).user.id, page: theirs, close: () => context.close() };
}

async function fits(page: Page, what: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), what).toBeLessThanOrEqual(1);
}

const saved = (page: Page, part: string, method = "POST") => page.waitForResponse((r) => r.url().includes(part) && r.request().method() === method && r.ok());

interface Dates {
  start_at: string | null;
  start_has_time: boolean;
  due_at: string | null;
}
const datesOf = async (page: Page, C: string) => (await apiCall<{ extras: { dates: Dates } }>(page, "GET", C)).extras.dates;

test("dates: chosen in one time zone, stored as UTC, right in another", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Time zones", ["Release window"]);
  const cairo = await join(page, browser, m.ws, "Nour Cairo", "member", { timezoneId: "Africa/Cairo" });
  const york = await join(page, browser, m.ws, "Sam York", "member", { timezoneId: "America/New_York" });

  await cairo.page.goto(m.cardUrl);
  const panel = panelOf(cairo.page);
  await panel.getByTestId("card-start").click();
  const start = cairo.page.getByTestId("start-popover");
  await expect(start.getByText(/Africa\/Cairo/)).toBeVisible();
  expect(await axe(cairo.page, "1g-date-picker", { exclude: "#root" })).toEqual([]);

  // The whole picker works from the keyboard: arrows move by day and week,
  // Page Down by month, Enter chooses.
  await start.getByTestId("picker-date").fill("2030-06-12");
  await start.locator('[data-day="2030-06-12"]').focus();
  await cairo.page.keyboard.press("ArrowRight");
  await cairo.page.keyboard.press("ArrowDown");
  await expect(start.locator('[data-day="2030-06-20"]')).toBeFocused();
  await cairo.page.keyboard.press("PageDown");
  await expect(start.locator('[data-day="2030-07-20"]')).toBeFocused();
  await cairo.page.keyboard.press("PageUp");
  await cairo.page.keyboard.press("Enter");
  await expect(start.getByTestId("picker-date")).toHaveAttribute("data-value", "2030-06-20");
  await start.getByTestId("picker-time").fill("10:20");
  await screenshot(cairo.page, "1g-date-picker.png");
  let done = saved(cairo.page, "/dates", "PUT");
  await start.getByTestId("picker-save").click();
  await done;

  // June in Cairo is three hours ahead of UTC.
  let dates = await datesOf(cairo.page, m.C);
  expect(new Date(dates.start_at!).toISOString()).toBe("2030-06-20T07:20:00.000Z");
  expect(dates.start_has_time).toBe(true);

  // An end across midnight for New York: still the same moment.
  await panel.getByTestId("card-due").click();
  const end = cairo.page.getByTestId("due-popover");
  await end.getByTestId("picker-date").fill("2030-06-22");
  await end.getByTestId("picker-time").fill("04:30");
  done = saved(cairo.page, "/dates", "PUT");
  await end.getByTestId("picker-save").click();
  await done;
  dates = await datesOf(cairo.page, m.C);
  expect(new Date(dates.due_at!).toISOString()).toBe("2030-06-22T01:30:00.000Z");
  await expect(panel.getByTestId("card-due")).toContainText("Jun 22, 2030");

  await york.page.goto(m.cardUrl);
  const theirs = panelOf(york.page);
  await expect(theirs.getByTestId("card-start")).toContainText("3:20");
  await expect(theirs.getByTestId("card-due")).toContainText("Jun 21, 2030");
  await expect(theirs.getByTestId("card-due")).toContainText("9:30");

  // Opened and saved without a change in New York, nothing moves.
  await theirs.getByTestId("card-due").click();
  await york.page.getByTestId("due-popover").getByTestId("picker-save").click();
  await expect(york.page.getByTestId("due-popover")).toHaveCount(0);
  expect(await datesOf(york.page, m.C)).toEqual(dates);

  // A start from before start times existed is a day. It shows no time that
  // nobody chose, and stays a day when it is moved to another one.
  await apiCall(cairo.page, "PUT", `${m.C}/dates`, { start_at: "2030-06-16T09:00:00Z", start_has_time: false, due_at: dates.due_at, due_complete: false, reminder_minutes: null });
  await cairo.page.reload();
  await expect(panel.getByTestId("card-start")).toContainText("Jun 16, 2030");
  await panel.getByTestId("card-start").click();
  await expect(start.getByTestId("picker-time")).toHaveValue("");
  await start.getByTestId("picker-date").fill("2030-06-18");
  done = saved(cairo.page, "/dates", "PUT");
  await start.getByTestId("picker-save").click();
  await done;
  expect((await datesOf(cairo.page, m.C)).start_has_time).toBe(false);
  await expect(panel.getByTestId("card-start")).not.toContainText(":");

  // Nowhere is the browser's own date or time control left.
  expect(await cairo.page.locator('input[type="date"], input[type="time"], input[type="datetime-local"]').count()).toBe(0);
  await cairo.close();
  await york.close();
});

for (const screen of [
  { name: "desktop", options: { viewport: { width: 1440, height: 900 } } },
  { name: "tablet", options: { viewport: { width: 820, height: 1180 }, hasTouch: true } },
  { name: "mobile", options: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
]) {
  test(`Add is in the card's header and stays in reach on a long card (${screen.name})`, async ({ page, browser }) => {
    test.setTimeout(120_000);
    await signIn(page, ADMIN);
    const m = await make(page, `Content ${screen.name}`, ["Prepare the regional launch"]);
    const { card: detail } = await apiCall<{ card: { version: number } }>(page, "GET", m.C);
    await apiCall(page, "PATCH", m.C, { description: "Everything the team needs for the launch, in one place.\n\n- Agree on the dates\n- Book the room\n- Tell the partners", expected_version: detail.version });
    for (const title of ["Before the launch", "On the day", "Afterwards"]) {
      const { id } = await apiCall<Id>(page, "POST", `${m.C}/checklists`, { title });
      for (let i = 1; i <= 8; i++) await apiCall(page, "POST", `${m.C}/checklists/${id}/items`, { text: `${title}: step ${i}` });
    }
    const someone = await join(page, browser, m.ws, "Lina Farouk", "member", screen.options);
    const p = someone.page;
    await p.goto(m.cardUrl);
    const panel = panelOf(p);
    const add = panel.getByTestId("bar-add");
    await expect(panel.getByTestId("checklist-item").first()).toBeVisible();

    const phone = screen.name === "mobile";
    const box = async (l: Locator) => (await l.boundingBox())!;
    const middle = async (l: Locator) => ((b) => b.y + b.height / 2)(await box(l));

    // In the header: Add, Watch, Actions, Close (a phone has the arrow back, Add and the menu). No row of its own.
    const header = panel.locator("header");
    await expect(header.getByTestId("bar-add")).toHaveText("Add");
    await expect(panel.getByText("Content", { exact: true })).toHaveCount(0);
    const order = phone ? [add, panel.getByTestId("card-actions")] : [add, panel.getByTestId("card-watch"), panel.getByTestId("card-actions"), header.getByRole("button", { name: "Close" })];
    for (let k = 1; k < order.length; k++) {
      const [a, b] = [await box(order[k - 1]!), await box(order[k]!)];
      expect(a.x + a.width, "in order, without overlap").toBeLessThanOrEqual(b.x);
      expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1);
      expect(a.height).toBe(b.height);
    }
    if (screen.name === "desktop")
      expect(Math.abs((await middle(panel.getByRole("heading", { name: "Description" }))) - (await middle(panel.getByRole("heading", { name: "Comments & activity" }))))).toBeLessThanOrEqual(1);
    await screenshot(p, `1g-content-${screen.name}.png`);

    // Far down a long card it is still there, and opens in view.
    await panel.getByTestId("checklist-item").last().scrollIntoViewIfNeeded();
    await expect(add).toBeInViewport({ ratio: 1 });
    await add.click();
    const menu = p.getByTestId("add-menu");
    const choices = ["checklist", "attachment", "card-button", "location"];
    for (const id of choices) await expect(menu.getByTestId(`add-${id}`)).toBeVisible();
    // Named for screen readers, without a heading to look at.
    await expect(p.getByRole("dialog", { name: "Add to this card" })).toBeVisible();
    await p.waitForTimeout(300);
    await expect(menu).toBeInViewport({ ratio: 1 });
    const size = p.viewportSize()!;
    const at = await box(menu);
    if (phone) {
      // A sheet at the bottom, as wide as the screen.
      expect([at.x, at.width, Math.round(at.y + at.height)]).toEqual([0, size.width, size.height]);
      for (const b of await menu.getByRole("button").all()) expect((await box(b)).height, "big enough for a finger").toBeGreaterThanOrEqual(44);
    } else {
      const from = await box(add);
      expect(Math.abs(at.x + at.width - from.x - from.width), "hangs from the button").toBeLessThanOrEqual(1);
      expect(at.y - from.y - from.height).toBeLessThanOrEqual(8);
    }
    await fits(p, screen.name);
    await screenshot(p, `1g-content-${screen.name}-menu.png`);
    // Only the menu: the whole card is checked in card-details.spec.ts.
    expect(await axe(p, `1g-content-${screen.name}`, { include: "[data-testid=add-menu]" })).toEqual([]);
    if (screen.name !== "desktop") expect((await box(add)).height, "big enough for a finger").toBeGreaterThanOrEqual(44);

    // The keyboard goes through the choices; Escape closes only the menu and returns to Add.
    await menu.getByTestId("add-checklist").focus();
    await p.keyboard.press("ArrowDown");
    await expect(menu.getByTestId("add-attachment")).toBeFocused();
    await p.keyboard.press("End");
    await expect(menu.getByTestId("add-location")).toBeFocused();
    await p.keyboard.press("ArrowDown");
    await expect(menu.getByTestId("add-checklist")).toBeFocused();
    await p.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(add).toBeFocused();
    // So does a click beside it, and Cancel on a phone.
    await add.click();
    await expect(menu).toBeVisible();
    await p.waitForTimeout(300);
    await p.mouse.click(phone ? 200 : (await box(panel)).x + 200, phone ? 150 : 20);
    await expect(menu).toHaveCount(0);
    await expect(panel).toBeVisible();
    if (phone) {
      await add.click();
      await menu.getByTestId("add-cancel").click();
      await expect(menu).toHaveCount(0);
      await expect(add).toBeFocused();
    }

    // Adding brings what was added into view, also from the Activity tab.
    if (screen.name !== "desktop") await panel.getByTestId("card-tab-activity").click();
    await add.click();
    await menu.getByTestId("add-checklist").click();
    await expect(menu.getByRole("textbox")).toBeFocused();
    await menu.getByRole("textbox").fill("Follow-up");
    if (phone) await screenshot(p, "1g-content-mobile-checklist.png");
    let done = saved(p, "/checklists");
    await p.keyboard.press("Enter");
    await done;
    await expect(panel.getByTestId("checklist").filter({ hasText: "Follow-up" })).toBeInViewport();
    await expect(menu).toHaveCount(0);

    // A link, a location and a card button.
    await add.click();
    await menu.getByTestId("add-attachment").click();
    await expect(menu.getByText("Attachment", { exact: true })).toBeVisible();
    await menu.getByTestId("attachment-url").fill("https://example.org/plan");
    done = saved(p, "/attachments");
    await p.keyboard.press("Enter");
    await done;
    await expect(panel.getByTestId("card-attachments")).toContainText("example.org");
    await expect(menu).toHaveCount(0);
    await add.click();
    await menu.getByTestId("add-location").click();
    await expect(panel.locator('[data-section="location"]')).toBeInViewport();
    await expect(panel.locator('[data-section="location"] input').first()).toBeFocused();
    await add.click();
    await expect(menu.getByTestId("add-location"), "already on the card").toHaveCount(0);
    await menu.getByTestId("add-card-button").click();
    await expect(p.getByTestId("automation-sheet")).toBeVisible();
    await expect(menu).toHaveCount(0);
    await someone.close();
  });
}

test("the card's header and its Add menu at every width and in every theme", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, ADMIN);
  const title = "Prepare the regional launch with every partner, and agree on who tells the press about it";
  const m = await make(page, "Header team with quite a long name", [title]);
  const panel = panelOf(page);
  const add = panel.getByTestId("bar-add");
  const menu = page.getByTestId("add-menu");
  for (const width of [320, 360, 390, 639, 640, 768, 1023, 1024, 1280, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/#/");
    await page.goto(m.cardUrl);
    await expect(add).toBeVisible();
    await fits(page, `${width}px`);
    // Nothing in the header is cut off, covered or outside it; the title keeps room and all its words.
    const problems = await panel.locator("header").evaluate((el) => {
      const out: string[] = [];
      const edge = el.getBoundingClientRect();
      const parts = [...el.querySelectorAll<HTMLElement>("button, h2, p[aria-hidden]")];
      const boxes = parts.map((x) => x.getBoundingClientRect());
      parts.forEach((x, i) => {
        const a = boxes[i]!;
        const name = x.dataset.testid ?? x.tagName;
        if (a.left < edge.left - 1 || a.right > edge.right + 1) out.push(`${name} outside`);
        if (x.tagName === "H2" && x.scrollWidth > x.clientWidth + 1) out.push("title cut off");
        boxes.slice(i + 1).forEach((b, k) => {
          if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push(`${name} over ${parts[i + 1 + k]!.dataset.testid ?? parts[i + 1 + k]!.tagName}`);
        });
      });
      return out;
    });
    expect(problems, `${width}px`).toEqual([]);
    expect((await panel.getByRole("heading", { name: title }).boundingBox())!.width, `${width}px title`).toBeGreaterThan(width < 640 ? 170 : 400);
    await add.click();
    await page.waitForTimeout(300);
    await expect(menu).toBeInViewport({ ratio: 1 });
    await fits(page, `${width}px menu`);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }

  for (const width of [1440, 390])
    for (const mode of ["light", "dark"] as const)
      for (const theme of ["classic", "ocean", "forest", "slate", "aurora"]) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(([a, b]) => (localStorage.setItem("tc-theme", a!), localStorage.setItem("tc-app-theme", b!)), [mode, theme]);
        await page.reload();
        // The same neutral look as Watch.
        const look = (id: string) => panel.getByTestId(id).evaluate((el) => ((c) => [c.backgroundColor, c.borderColor, c.color, c.fontSize, c.fontWeight, c.borderRadius, c.height].join())(getComputedStyle(el)));
        await expect(add).toBeVisible();
        if (width === 1440) await expect.poll(() => look("bar-add"), { message: `${mode} ${theme}` }).toBe(await look("card-watch"));
        await add.click();
        await expect(menu).toBeVisible();
        const what = `1g-add-${width}-${mode}-${theme}`;
        expect(await axe(page, what, { include: "[data-testid=add-menu]" }), what).toEqual([]);
        if (mode === "dark" && theme === "ocean") await screenshot(page, `1g-add-dark-${width === 390 ? "mobile" : "desktop"}.png`);
      }
  await page.evaluate(() => (localStorage.removeItem("tc-theme"), localStorage.removeItem("tc-app-theme")));
});

test("each workspace keeps its own colours in the sidebar, whichever is open", async ({ page }) => {
  await signIn(page, ADMIN);
  const make = async (name: string, theme?: object) => {
    const { id } = (await apiCall<{ workspace: Id }>(page, "POST", "/api/workspaces", { name })).workspace;
    if (theme) await apiCall(page, "PUT", `/api/workspaces/${id}/theme`, { theme });
    return id;
  };
  const purple = await make("Purple crew", { brand: "#5b2a86" });
  const plain = await make("Plain crew");
  const green = await make("Green crew", { brand: "#0b6b3a", nav: "brand", header: "brand" });
  /** Kanban Craft's own mark: its square and the tiles on it. */
  const logo = (area: string) =>
    page.locator(`${area} svg:has(rect.fill-primary)`).filter({ visible: true }).evaluate((el) => [...el.querySelectorAll("rect")].slice(0, 2).map((r) => getComputedStyle(r).fill));
  const onGreen = ["rgb(255, 255, 255)", "rgb(11, 107, 58)"];
  const mark = (id: string) =>
    page
      .locator(`a[href="#/w/${id}"] .app-ws-mark`)
      .filter({ visible: true })
      .evaluate((el) => ((c) => `${c.backgroundColor} ${c.color}`)(getComputedStyle(el)));
  const own = "rgb(91, 42, 134) rgb(255, 255, 255)";
  const ownGreen = "rgb(11, 107, 58) rgb(255, 255, 255)";

  await page.goto("/#/");
  await page.reload();
  await expect.poll(() => mark(purple)).toBe(own);
  const neutral = await mark(plain);
  const usual = await logo(".app-sidebar");
  expect(usual[0]).not.toBe(usual[1]);
  expect(neutral).not.toBe(own);
  for (const [open, name] of [[purple, "Purple crew"], [plain, "Plain crew"], [green, "Green crew"], [plain, "Plain crew"], [purple, "Purple crew"]] as const) {
    await page.locator(`.app-sidebar a[href="#/w/${open}"]`).click();
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
    expect(await mark(purple), `${name} open`).toBe(own);
    expect(await mark(green), `${name} open`).toBe(ownGreen);
    // The product's mark stays readable on a sidebar in the brand's colour.
    expect(await logo(".app-sidebar"), `${name} open`).toEqual(open === green ? onGreen : usual);
    if (open === green) await screenshot(page, "workspace-colours-brand.png");
    // A workspace without colours never takes over another one's.
    if (open === green) expect(await mark(plain)).not.toBe(ownGreen);
    else expect(await mark(plain), `${name} open`).toBe(neutral);
    expect(await axe(page, `1g-marks-${name}`, { include: ".app-sidebar" })).toEqual([]);
    if (open === plain) await screenshot(page, "workspace-colours.png");
  }

  // The same on a phone: the header's mark, and the marks in the menu.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/#/w/${green}`);
  await expect(page.getByRole("heading", { name: "Green crew", level: 1 })).toBeVisible();
  expect(await logo(".app-header")).toEqual(onGreen);
  expect(await axe(page, "1g-marks-phone", { include: ".app-header" })).toEqual([]);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect.poll(() => mark(purple)).toBe(own);
  expect(await mark(green)).toBe(ownGreen);
  expect(await mark(plain)).toBe(neutral);
});

test("a card's dates stay on one line at every width", async ({ page }) => {
  await signIn(page, ADMIN);
  const m = await make(page, "Dates in full", ["A card with long dates"]);
  // The longest there is: two-digit days and hours, and overdue.
  const start = await page.evaluate(() => new Date(2026, 8, 28, 12, 30).toISOString());
  const due = await page.evaluate(() => new Date(2026, 8, 30, 22, 30).toISOString());
  await apiCall(page, "PUT", `${m.C}/dates`, { start_at: start, start_has_time: true, due_at: due, due_complete: false, reminder_minutes: null });
  for (const width of [1920, 1440, 1280, 1100, 1024, 900, 768, 640, 390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/");
    await page.goto(m.cardUrl);
    const panel = panelOf(page);
    await expect(panel.getByTestId("card-start")).toHaveText("Sep 28, 2026, 12:30 PM");
    await expect(panel.getByTestId("card-due")).toContainText("Sep 30, 2026, 10:30 PM");
    for (const which of ["card-start", "card-due"]) {
      const box = await panel.getByTestId(which).evaluate((el) => {
        const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
        const range = document.createRange();
        range.selectNodeContents(text);
        const own = el.getBoundingClientRect();
        const property = el.closest("[role=group]")!.getBoundingClientRect();
        return { lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size, over: own.right - property.right, height: own.height };
      });
      expect(box.lines, `${which} at ${width}`).toBe(1);
      expect(box.over, `${which} at ${width}`).toBeLessThanOrEqual(0.5);
      // On a wide screen the state fits beside the date too.
      if (width >= 1280) expect(box.height, `${which} at ${width}`).toBeLessThanOrEqual(40);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), String(width)).toBeLessThanOrEqual(0);
    if (width === 1440) await screenshot(page, "card-dates-desktop.png");
    if (width === 768) await screenshot(page, "card-dates-tablet.png");
    if (width === 390) await screenshot(page, "card-dates-mobile.png");
  }
});

/** A PNG of one colour, drawn by the browser. */
async function picture(page: Page, width: number, height: number) {
  const url = await page.evaluate(
    ([w, h]) => {
      const c = document.createElement("canvas");
      c.width = w!;
      c.height = h!;
      const g = c.getContext("2d")!;
      g.fillStyle = "#e11d48";
      g.fillRect(0, 0, w!, h!);
      return c.toDataURL("image/png");
    },
    [width, height],
  );
  return Buffer.from(url.split(",")[1]!, "base64");
}

test("a workspace's logo: from a template, uploaded, made to fit and removed", async ({ page }) => {
  await signIn(page, ADMIN);
  const { id } = (await apiCall<{ workspace: Id }>(page, "POST", "/api/workspaces", { name: "Logo team" })).workspace;
  await page.goto(`/#/w/${id}`);
  await page.getByTestId("open-workspace-settings").click();
  const logo = page.getByTestId("workspace-logo");
  const current = logo.getByTestId("logo-current");
  const inSidebar = page.locator(`a[href="#/w/${id}"] .app-ws-mark img`);
  const stored = async () => {
    const r = await page.request.get(`/api/workspaces/${id}/logo`);
    return { status: r.status(), type: r.headers()["content-type"], bytes: (await r.body()).length };
  };
  /** Size and the colour of a corner and the middle of the logo as shown. */
  const shown = () =>
    current.locator("img").evaluate(async (el) => {
      const img = el as HTMLImageElement;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0);
      const at = (x: number, y: number) => [...g.getImageData(x, y, 1, 1).data].join();
      return { size: `${c.width}x${c.height}`, corner: at(2, 2), middle: at(c.width >> 1, c.height >> 1) };
    });

  await expect(current).toHaveAttribute("data-has-logo", "false");
  await expect(logo).toContainText("Square, best at 256 × 256 pixels");
  await expect(logo.getByTestId("logo-templates").getByRole("button")).toHaveCount(10);
  await logo.scrollIntoViewIfNeeded();
  await screenshot(page, "workspace-logo-empty.png");

  // Each of the ten is a real picture of its own, shown in the navigation at once.
  const seen = new Set<string>();
  for (const name of ["Launch", "Business", "Software", "Design", "Marketing", "Learning", "Property", "Shop", "Nature", "Ideas"]) {
    const button = logo.getByRole("button", { name, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(logo.getByRole("button", { pressed: true })).toHaveCount(1);
    const now = await shown();
    expect(now.size, name).toBe("256x256");
    seen.add(now.corner);
  }
  expect(seen.size).toBe(10);
  expect(await stored()).toMatchObject({ status: 200, type: "image/png" });
  await expect(inSidebar.first()).toBeAttached();
  await expect(page.getByTestId("brand-preview").locator("img")).toBeVisible();
  await screenshot(page, "workspace-logo-template.png");
  expect(await axe(page, "logo-template")).toEqual([]);

  // In the workspace's own colour once it has one; also with the keyboard.
  await page.getByRole("textbox", { name: "Brand colour as hex" }).fill("#0b6b3a");
  const nature = logo.getByRole("button", { name: "Nature", exact: true });
  await nature.focus();
  await page.keyboard.press("Enter");
  await expect(nature).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await shown()).corner).toBe("11,107,58,255");
  await expect(nature).toBeFocused();

  // Uploaded: a good one is kept as it is, with its details.
  const square = await picture(page, 200, 200);
  await logo.getByTestId("brand-logo-file").setInputFiles({ name: "square.png", mimeType: "image/png", buffer: square });
  await expect(logo.getByTestId("logo-outcome")).toContainText("square.png: 200 × 200 pixels");
  await expect(logo.getByRole("button", { pressed: true })).toHaveCount(0);
  expect((await stored()).bytes).toBe(square.length);
  // A wide one is made to fit: whole, centred, see-through above and below.
  await logo.getByTestId("brand-logo-file").setInputFiles({ name: "wide banner.png", mimeType: "image/png", buffer: await picture(page, 1600, 400) });
  await expect(logo.getByTestId("logo-outcome")).toContainText("Made to fit: 256 × 256 pixels");
  await expect.poll(shown).toEqual({ size: "256x256", corner: "0,0,0,0", middle: "225,29,72,255" });
  await screenshot(page, "workspace-logo-upload.png");
  // Not a picture, or one that can't be opened: said plainly, and nothing changes.
  const before = await stored();
  await logo.getByTestId("brand-logo-file").setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
  await expect(logo.getByTestId("logo-outcome")).toContainText("“notes.pdf” isn’t a PNG, JPEG, WebP or GIF picture.");
  await logo.getByTestId("brand-logo-file").setInputFiles({ name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not a picture") });
  await expect(logo.getByTestId("logo-outcome")).toContainText("“broken.png” can’t be opened as a picture.");
  expect(await axe(page, "logo-error")).toEqual([]);
  expect(await stored()).toEqual(before);

  // The same on a phone, light and dark, without sideways scrolling.
  await page.setViewportSize({ width: 390, height: 844 });
  await logo.scrollIntoViewIfNeeded();
  const dialog = page.getByTestId("workspace-settings");
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await logo.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await screenshot(page, "workspace-logo-mobile.png");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  expect(await axe(page, "logo-dark-mobile")).toEqual([]);
  await screenshot(page, "workspace-logo-mobile-dark.png");

  // Removed: the initials are back everywhere.
  await logo.getByTestId("logo-remove").click();
  await expect(current).toHaveAttribute("data-has-logo", "false");
  expect((await stored()).status).toBe(404);
  await page.keyboard.press("Escape");
  await expect(inSidebar).toHaveCount(0);
});

/** One request of an MCP client. */
async function mcp(page: Page, token: string, method: string, params: object = {}) {
  const r = await page.request.post(`${BASE_URL}/mcp`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream" },
    data: { jsonrpc: "2.0", id: 1, method, params },
  });
  return { status: r.status(), body: await r.json() };
}

test("Developer integrations: a token from creation to revocation", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Integrations team", ["Read by an assistant"]);
  const other = await make(page, "Off limits team", ["Not for assistants"]);
  await page.goto("/");
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByTestId("open-integrations").click();
  await expect(page).toHaveURL(/#\/integrations$/);
  await expect(page.getByTestId("dev-status")).toHaveText("On and answering");
  await expect(page.getByTestId("dev-endpoint")).toHaveText(`${BASE_URL}/mcp`);

  // A token for one workspace, that can change cards but not delete.
  await page.getByTestId("token-new").click();
  const dialog = page.getByTestId("token-dialog");
  await dialog.getByTestId("token-name").fill("Laptop assistant");
  await dialog.getByTestId("token-some").check();
  await dialog.getByRole("checkbox", { name: "Integrations team" }).check();
  await choose(dialog.getByTestId("token-days"), "30");
  expect(await axe(page, "1g-token-dialog", { exclude: "#root" })).toEqual([]);
  await screenshot(page, "1g-integrations-new-token.png");
  await dialog.getByTestId("token-create").click();
  const secret = await page.getByTestId("token-secret").inputValue();
  expect(secret).toMatch(/^kc_pat_[\w-]{43}$/);
  const row = page.locator('[data-testid="token"][data-token-name="Laptop assistant"]');
  await expect(row).toContainText("Integrations team");
  await expect(row).toContainText("Never used");

  // The commands are ready to copy; on the page they don't show the secret.
  await expect(page.getByTestId("dev-setup")).toContainText("claude mcp add --transport http");
  await expect(page.getByTestId("dev-setup")).not.toContainText(secret);
  await page.getByTestId("setup-codex").click();
  await expect(page.getByTestId("dev-setup")).toContainText("codex mcp add");
  await page.getByTestId("setup-claude").click();

  // The connection test uses the new token for a real session.
  await page.getByTestId("test-run").click();
  await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");
  expect(await axe(page, "1g-integrations")).toEqual([]);

  // A client: sees its workspace only, and can work there.
  const list = await mcp(page, secret, "tools/call", { name: "list_workspaces", arguments: {} });
  expect(list.status).toBe(200);
  expect(JSON.stringify(list.body)).toContain("Integrations team");
  expect(JSON.stringify(list.body)).not.toContain("Off limits team");
  const hidden = await mcp(page, secret, "tools/call", { name: "get_board", arguments: { board: other.b } });
  expect(hidden.body.result.isError).toBe(true);
  const made = await mcp(page, secret, "tools/call", { name: "create_card", arguments: { board: m.b, title: "Made by an assistant" } });
  expect(made.body.result.isError ?? false).toBe(false);
  const tools = JSON.stringify((await mcp(page, secret, "tools/list")).body);
  expect(tools).toContain('"create_card"');
  expect(tools).not.toContain('"delete_checklist"');

  // The secret is shown once: gone after "I've saved it", and after a reload.
  await screenshotWithout(page, secret, "1g-integrations-desktop.png");
  await page.getByTestId("token-hide").click();
  await expect(page.getByTestId("token-secret")).toHaveCount(0);
  await page.reload();
  await expect(row).toContainText("Last used");
  expect(await page.content()).not.toContain(secret);
  expect(JSON.stringify(await apiCall(page, "GET", "/api/me/tokens"))).not.toContain(secret);

  // A wrong token is explained, not just refused.
  await page.getByTestId("test-token").fill(`kc_pat_${"x".repeat(43)}`);
  await page.getByTestId("test-run").click();
  await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "false");

  // Phone and dark theme.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await expect(row).toBeVisible();
  await fits(page, "integrations on a phone");
  expect(await axe(page, "1g-integrations-mobile-dark")).toEqual([]);
  await screenshot(page, "1g-integrations-mobile-dark.png");
  await page.emulateMedia({ colorScheme: null });
  await page.setViewportSize({ width: 1280, height: 860 });

  // Somebody else sees none of this person's tokens.
  const mate = await join(page, browser, m.ws, "Omar Haddad");
  await mate.page.goto("/#/integrations");
  await expect(mate.page.getByTestId("dev-tokens")).toContainText("No active tokens");
  await mate.close();

  // Revoked: the client is out at once.
  page.once("dialog", (d) => void d.accept());
  await row.getByTestId("token-revoke").click();
  await expect(page.locator("[data-testid=token-list]")).toHaveCount(0);
  expect((await mcp(page, secret, "tools/list")).status).toBe(401);
  await page.goto(m.url);
  await expect(card(page, "Made by an assistant")).toBeVisible();
});

/** The picture for the report never holds a usable secret (it's revoked, but still). */
async function screenshotWithout(page: Page, secret: string, name: string) {
  await clearToasts(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByTestId("token-secret").evaluate((el: HTMLInputElement, s) => (el.value = `${s.slice(0, 11)}${"•".repeat(36)}`), secret);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(ROOT, "docs", "reports", "screenshots", name), fullPage: true });
}

test("my checklist items: My work, home and the calendar lead to their card", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Items team", ["Conference booth", "Unrelated card"]);
  const mate = await join(page, browser, m.ws, "Dana Reyes");
  const list = (await apiCall<Id>(page, "POST", `${m.C}/checklists`, { title: "Booth" })).id;
  const add = async (text: string, body: object) => {
    const { id } = await apiCall<Id>(page, "POST", `${m.C}/checklists/${list}/items`, { text });
    await apiCall(page, "PATCH", `${m.C}/checklist-items/${id}`, body);
    return id;
  };
  const late = await add("Order the banner", { assignee_id: mate.id, due_at: new Date(Date.now() - 2 * HOUR).toISOString() });
  await add("Pack the demo laptop", { assignee_id: mate.id, due_at: new Date(Date.now() + 3 * DAY).toISOString() });
  await add("Somebody else's step", { due_at: new Date(Date.now() - 2 * HOUR).toISOString() });
  await apiCall(page, "PUT", `${m.B}/cards/${m.cards[1]}/assignees/${mate.id}`, {});

  const p = mate.page;
  await p.goto("/#/my-work");
  await expect(p.getByTestId("my-work-summary")).toHaveText("Open cards: 1 · Checklist items: 2");
  await expect(p.getByTestId("work-group-overdue").getByTestId("work-item")).toContainText("Order the banner");
  await expect(p.getByTestId("work-group-overdue").getByTestId("work-item")).toContainText("On Conference booth");
  await expect(p.getByTestId("work-group-upcoming").getByTestId("work-item")).toContainText("Pack the demo laptop");
  await expect(p.getByText("Somebody else's step")).toHaveCount(0);
  expect(await axe(p, "1g-my-work")).toEqual([]);
  await screenshot(p, "1g-my-work.png");
  await choose(p.getByTestId("my-work-kind"), "card");
  await expect(p.getByTestId("work-item")).toHaveCount(0);
  await choose(p.getByTestId("my-work-kind"), "item");
  await expect(p.getByTestId("work-card")).toHaveCount(0);

  // From the item straight to its card.
  await p.getByRole("link", { name: "Order the banner" }).click();
  await expect(panelOf(p).getByRole("heading", { name: "Conference booth" })).toBeVisible();

  // Home counts it as overdue and lists it first.
  await p.goto("/#/");
  await expect(p.getByTestId("home-overdue")).toContainText("1");
  await expect(p.getByTestId("home-attention-list").getByTestId("work-item").first()).toContainText("Order the banner");

  // The calendar shows every open item with a deadline on its day.
  await p.goto(`${m.url}?view=calendar`);
  await expect(p.getByTestId("calendar-item").filter({ hasText: "Order the banner" })).toBeVisible();
  await screenshot(p, "1g-calendar-items.png");
  expect(await axe(p, "1g-calendar-items", { include: "[data-testid=calendar-view]" })).toEqual([]);

  // Done: it leaves all three.
  await apiCall(p, "PATCH", `${m.C}/checklist-items/${late}`, { done: true });
  await expect(p.getByTestId("calendar-item").filter({ hasText: "Order the banner" })).toHaveCount(0, { timeout: 15_000 });
  await p.goto("/#/my-work");
  await expect(p.getByTestId("work-item")).toHaveCount(1);
  await mate.close();
});

test("links: copied, opened after signing in, followed to another board, refused without access", async ({ page, browser, browserName }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Links team", ["Shared by link"]);
  const viewer = await join(page, browser, m.ws, "Vera Viewer", "viewer");
  await page.goto(m.cardUrl);
  await panelOf(page).getByTestId("card-actions").click();
  await page.getByTestId("card-copy-link").click();
  await expect(page.getByText("Link to this card copied.")).toBeVisible();
  const link = `${BASE_URL}${m.cardUrl}`;
  // Playwright's WebKit on Windows doesn't share a clipboard between pages, so
  // there only the app's own confirmation is checked.
  const shared = browserName !== "webkit" || process.platform !== "win32";
  if (shared) expect(await pasted(page)).toBe(link);

  // Someone who may only look gets the link too, and nothing else.
  await viewer.page.goto(m.cardUrl);
  await expect(panelOf(viewer.page).getByTestId("card-actions")).toHaveCount(0);
  await expect(panelOf(viewer.page).getByTestId("card-copy-link")).toHaveText("Copy link");
  await viewer.close();

  // The board's link is with who can see it.
  await page.goto(m.url);
  await page.getByTestId("open-board-access").click();
  await page.getByTestId("copy-board-link").click();
  await expect(page.getByText("Link to this board copied.")).toBeVisible();
  if (shared) expect(await pasted(page)).toBe(`${BASE_URL}${m.url}`);
  await page.keyboard.press("Escape");

  // Signed out: sign in, and the card opens.
  const fresh = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: BASE_URL });
  const p = await fresh.newPage();
  await p.goto(link);
  await p.getByLabel("Email").fill(ADMIN.email);
  await p.getByLabel("Password").fill(ADMIN.password);
  await p.getByRole("button", { name: "Sign in" }).click();
  await expect(panelOf(p).getByRole("heading", { name: "Shared by link" })).toBeVisible();

  // Moved to another board from the Actions menu; the old link still finds it.
  const second = (await apiCall<{ board: Id }>(page, "POST", `/api/workspaces/${m.ws}/boards`, { title: "Second board" })).board.id;
  await apiCall(page, "POST", `/api/workspaces/${m.ws}/boards/${second}/lists`, { title: "Arrivals" });
  await page.goto(m.cardUrl);
  await expect(panelOf(page)).toBeVisible();
  await cardAction(page, "Move…");
  await choose(page.getByTestId("move-board"), second);
  await expect(page.getByTestId("move-list")).toHaveText("Arrivals");
  await screenshot(page, "1g-move-board.png");
  const done = saved(page, "/transfer");
  await page.getByTestId("move-form").getByRole("button", { name: "Move" }).click();
  await done;
  await expect(page).toHaveURL(new RegExp(`/b/${second}/c/${m.cards[0]}`));
  await expect(panelOf(page).getByText("in list Arrivals · Second board")).toBeVisible();
  await p.goto("about:blank");
  await p.goto(link);
  await expect(p).toHaveURL(new RegExp(`/b/${second}/c/${m.cards[0]}`));
  await expect(panelOf(p).getByRole("heading", { name: "Shared by link" })).toBeVisible();
  await fresh.close();

  // Somebody from another workspace learns nothing from the link.
  const elsewhere = await make(page, "Strangers team", ["Theirs"]);
  const stranger = await join(page, browser, elsewhere.ws, "Sasha Stranger");
  await stranger.page.goto(link);
  await stranger.page.waitForTimeout(1500);
  await expect(stranger.page.getByText("Shared by link")).toHaveCount(0);
  await expect(stranger.page.getByText("Links team")).toHaveCount(0);
  await stranger.close();
});

test("several cards at once: pasted into a list, or from the list menu", async ({ page, browserName }) => {
  await signIn(page, ADMIN);
  const m = await make(page, "Several team", ["Already here"]);
  await page.goto(m.url);
  await lane(page, "Backlog").getByTestId("add-card").click();
  const field = page.getByLabel("Card title");
  const paste = async (text: string) => {
    if (browserName === "webkit" && process.platform === "win32") {
      // No shared clipboard here (see above): the same event, made by hand.
      const taken = await field.evaluate((el, t) => {
        const data = new DataTransfer();
        data.setData("text/plain", t);
        return !el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, text);
      if (!taken) await field.fill(text);
      return;
    }
    await copyText(page, text);
    await field.click();
    await page.keyboard.press("ControlOrMeta+V");
  };

  // One line is pasted as always.
  await paste("Only one");
  await expect(field).toHaveValue("Only one");
  await expect(page.getByTestId("several-cards")).toHaveCount(0);
  await field.fill("");

  await paste("- Write the brief\n- Draw the plan\n\n3. Order the parts\n");
  const dialog = page.getByTestId("several-cards");
  await expect(dialog.getByRole("status")).toHaveText("Cards to add: 3");
  expect(await axe(page, "1g-several-cards", { exclude: "#root" })).toEqual([]);
  await screenshot(page, "1g-several-cards.png");
  await dialog.getByTestId("several-add").click();
  await expect(dialog).toHaveCount(0);
  expect(await cardTitles(page, "Backlog")).toEqual(["Already here", "Write the brief", "Draw the plan", "Order the parts"]);

  await lane(page, "Done").getByTestId("list-menu").click();
  await page.getByTestId("list-add-several").click();
  await page.getByTestId("several-titles").fill(Array.from({ length: 51 }, (_, i) => `Card ${i + 1}`).join("\n"));
  await expect(dialog.getByTestId("several-add")).toBeDisabled();
  await page.getByTestId("several-titles").fill("First\nSecond");
  await dialog.getByTestId("several-add").click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => cardTitles(page, "Done")).toEqual(["First", "Second"]);

  // Saved, not only shown.
  await page.reload();
  await expect.poll(() => cardTitles(page, "Backlog")).toEqual(["Already here", "Write the brief", "Draw the plan", "Order the parts"]);
});
