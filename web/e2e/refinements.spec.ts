// The four refinements approved after v0.3.0: every dropdown uses the shared
// select, the board views have hints and touch labels, a card's location can be
// imported from a Google Maps link, and custom fields keep one order. Each test
// makes its own board, so none depends on another.
import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { ADMIN, BASE_URL, ROOT } from "./env";
import { apiCall, card, choose, clearToasts, screenshot, signIn } from "./helpers";

const LONG = "Waiting for the review of the regional marketing team before the big spring launch";
const LONG_A = `${LONG} in the north`;
const LONG_B = `${LONG} in the south`;
// Field options hold at most 40 characters.
const OPTION_A = "Second round of design review, north";
const OPTION_B = "Second round of design review, south";

async function axe(page: Page, name: string) {
  await clearToasts(page);
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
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

const ok = (page: Page, part: string, method = "POST") =>
  page.waitForResponse((r) => r.url().includes(part) && r.request().method() === method && r.ok());

interface Made {
  ws: string;
  b: string;
  B: string;
  lists: Record<string, string>;
  cards: Record<string, string>;
}

async function makeBoard(page: Page, title: string): Promise<Made> {
  const ws = (await apiCall<{ workspace: { id: string } }>(page, "POST", "/api/workspaces", { name: `${title} team` })).workspace.id;
  const b = (await apiCall<{ board: { id: string } }>(page, "POST", `/api/workspaces/${ws}/boards`, { title })).board.id;
  const B = `/api/workspaces/${ws}/boards/${b}`;
  const lists: Record<string, string> = {};
  for (const l of ["Todo", LONG_A, LONG_B]) lists[l] = (await apiCall<{ list: { id: string } }>(page, "POST", `${B}/lists`, { title: l })).list.id;
  const cards: Record<string, string> = {};
  for (const c of ["First", "Second", "Third"]) cards[c] = (await apiCall<{ card: { id: string } }>(page, "POST", `${B}/lists/${lists.Todo}/cards`, { title: c })).card.id;
  return { ws, b, B, lists, cards };
}

/** The open menu lies inside the window and shows every option's whole text. */
async function menuFits(page: Page) {
  const list = page.getByRole("listbox");
  await expect(list).toBeVisible();
  await page.waitForTimeout(150); // opening animation
  const popup = (await page.locator('[data-slot="select-content"]:visible').boundingBox())!;
  const view = page.viewportSize()!;
  expect(popup.x).toBeGreaterThanOrEqual(0);
  expect(popup.y).toBeGreaterThanOrEqual(0);
  expect(popup.x + popup.width).toBeLessThanOrEqual(view.width);
  expect(popup.y + popup.height).toBeLessThanOrEqual(view.height);
  const cut = await list.getByRole("option").evaluateAll((els) => els.filter((e) => [e, ...e.querySelectorAll("*")].some((x) => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).overflow === "hidden")).length);
  expect(cut, "options cut short").toBe(0);
  return popup;
}

const width = async (l: Locator) => Math.round((await l.boundingBox())!.width);

for (const theme of ["light", "dark"] as const) {
  test(`dropdowns: long titles, keyboard and inline edits (${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.addInitScript((v) => localStorage.setItem("tc-theme", v), theme);
    await signIn(page, ADMIN);
    const m = await makeBoard(page, `Dropdowns ${theme}`);
    const field = (
      await apiCall<{ field: { id: string } }>(page, "POST", `${m.B}/fields`, {
        name: "Stage",
        kind: "dropdown",
        options: [
          { id: "a", label: OPTION_A, color: "green" },
          { id: "b", label: OPTION_B, color: "purple" },
        ],
        default_value: null,
        show_on_card: true,
      })
    ).field.id;
    await page.goto(`/#/w/${m.ws}/b/${m.b}`);
    await expect(card(page, "First")).toBeVisible();
    await expect(page.locator("html")).toHaveClass(theme === "dark" ? /dark/ : /^(?!.*dark)/);
    expect(await page.locator("select").count()).toBe(0);

    // Table: inside a scrolling grid. Two titles that differ only at the end can
    // be told apart, and the cell keeps its width.
    await page.getByTestId("view-table").click();
    const row = page.locator('[data-testid="table-row"][data-card-title="First"]');
    const list = row.getByTestId("table-list");
    await expect(list).toHaveAccessibleName("List of First");
    const before = [await width(list), await width(row)];
    await list.focus();
    await page.keyboard.press("Enter");
    const popup = await menuFits(page);
    expect(popup.width).toBeGreaterThan(before[0]!);
    expect([await width(list), await width(row)]).toEqual(before);
    expect(await axe(page, `ref-table-menu-${theme}`)).toEqual([]);
    await screenshot(page, `desktop-ref-dropdown-${theme}.png`);
    // Escape changes nothing and gives focus back.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(list).toBeFocused();
    await expect(list).toHaveText("Todo");
    // Arrow keys and Enter save the choice; focus stays on the cell.
    await page.keyboard.press("Enter");
    await expect(page.getByRole("option", { name: "Todo", exact: true })).toBeFocused();
    await page.keyboard.press("End");
    await expect(page.getByRole("option", { name: LONG_B })).toBeFocused();
    let saved = ok(page, "/move");
    await page.keyboard.press("Enter");
    await saved;
    await expect(list).toHaveText(LONG_B);
    expect([await width(list), await width(row)]).toEqual(before);
    await expect(list).toBeFocused();
    // Typing a letter jumps to the option.
    const priority = row.getByTestId("table-priority");
    await priority.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("u");
    await expect(page.getByRole("option", { name: "Urgent" })).toBeFocused();
    saved = ok(page, "/priority", "PUT");
    await page.keyboard.press("Enter");
    await saved;
    await expect(priority).toHaveText("Urgent");
    // A custom dropdown field, edited in place.
    saved = ok(page, `/fields/${field}`, "PUT");
    await choose(row.getByTestId("table-field"), "b");
    await saved;
    await expect(row.getByTestId("table-field")).toHaveText(OPTION_B);
    await expect(row.getByTestId("table-field")).toBeFocused();
    await clearToasts(page);

    // Filter panel: named by its heading, with the custom field among the sorts.
    await page.getByTestId("open-filters").click();
    await page.getByRole("combobox", { name: "Sort cards by" }).or(page.getByTestId("filter-sort")).first().click();
    await menuFits(page);
    await page.getByRole("option", { name: "Stage" }).click();
    await expect(page.getByTestId("filter-sort")).toHaveText("Stage");
    await expect(page).toHaveURL(new RegExp(field));
    await choose(page.getByTestId("filter-field-op"), "is");
    await choose(page.getByTestId("filter-field-value"), "b");
    await expect(page.getByTestId("table-row")).toHaveCount(1);
    expect(await axe(page, `ref-filters-${theme}`)).toEqual([]);
    await page.getByTestId("filter-clear").click();
    await page.keyboard.press("Escape");

    // Card details: priority, a coloured field, and the editor's text style.
    await page.goto(`/#/w/${m.ws}/b/${m.b}/c/${m.cards.Second}`);
    const panel = page.getByTestId("card-panel");
    await expect(panel).toBeVisible();
    saved = ok(page, "/priority", "PUT");
    await choose(panel.getByRole("combobox", { name: "Priority" }), "3");
    await saved;
    await expect(panel.getByTestId("card-priority-select")).toHaveText("High priority");
    const stage = panel.getByRole("combobox", { name: "Stage" });
    saved = ok(page, `/fields/${field}`, "PUT");
    await choose(stage, "a");
    await saved;
    await expect(stage).toHaveText(OPTION_A);
    await expect(stage).toBeFocused();
    expect(await axe(page, `ref-card-${theme}`)).toEqual([]);

    // Workspace settings, in a dialog.
    await page.goto(`/#/w/${m.ws}`);
    await page.getByTestId("open-workspace-settings").click();
    const nav = page.getByRole("combobox", { name: "Navigation" });
    await nav.click();
    await menuFits(page);
    expect(await axe(page, `ref-settings-menu-${theme}`)).toEqual([]);
    await screenshot(page, `desktop-ref-settings-${theme}.png`);
    await page.getByRole("option", { name: "Tinted with the brand colour" }).click();
    await expect(nav).toHaveText("Tinted with the brand colour");
    await expect(page.getByTestId("brand-preview")).toHaveAttribute("data-ws-nav", "tinted");
    // Escape closes only the menu, not the dialog around it.
    await nav.click();
    await expect(page.getByRole("option", { name: "Tinted with the brand colour" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(page.getByTestId("workspace-settings")).toBeVisible();

    // My work.
    await page.goto("/#/my-work");
    await expect(page.getByTestId("my-work")).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Priority" })).toHaveText("All");
    await choose(page.getByRole("combobox", { name: "Sort by" }), "title");
    await expect(page.getByTestId("my-work-sort")).toHaveText("Title (A–Z)");
    expect(await axe(page, `ref-my-work-${theme}`)).toEqual([]);
  });
}

test("dropdowns: text style keeps the selection, empty and read-only menus", async ({ page }) => {
  await signIn(page, ADMIN);
  const m = await makeBoard(page, "Dropdown states");
  await page.goto(`/#/w/${m.ws}/b/${m.b}/c/${m.cards.First}`);
  const panel = page.getByTestId("card-panel");
  await expect(panel).toBeVisible();
  await panel.getByTestId("edit-description").click();
  const editor = panel.getByRole("textbox", { name: /description/i });
  await editor.click();
  await page.keyboard.type("Heading");
  const style = panel.getByRole("combobox", { name: "Text style" });
  await choose(style, { label: "Heading 1" });
  await expect(editor.locator("h1, h2, h3").first()).toHaveText("Heading");
  await expect(editor).toBeFocused();
  await expect(style).toHaveText("Text style");
  // The caret is where it was: typing goes on inside the heading.
  await page.keyboard.type(" goes on");
  await expect(editor.locator("h1, h2, h3").first()).toHaveText("Heading goes on");
  await page.keyboard.press("Escape");

  // A menu with nothing in it says so.
  await apiCall(page, "PATCH", `${m.B}/extensions/dependencies`, { enabled: true });
  const solo = (await apiCall<{ board: { id: string } }>(page, "POST", `/api/workspaces/${m.ws}/boards`, { title: "Solo" })).board.id;
  const S = `/api/workspaces/${m.ws}/boards/${solo}`;
  await apiCall(page, "PATCH", `${S}/extensions/dependencies`, { enabled: true });
  const l = (await apiCall<{ list: { id: string } }>(page, "POST", `${S}/lists`, { title: "Only" })).list.id;
  const c = (await apiCall<{ card: { id: string } }>(page, "POST", `${S}/lists/${l}/cards`, { title: "Alone" })).card.id;
  await page.goto(`/#/w/${m.ws}/b/${solo}/c/${c}`);
  await panel.getByTestId("bar-add").click();
  await page.getByTestId("add-dependencies").click();
  await panel.getByTestId("card-add-blocker").click();
  await expect(page.getByRole("option", { name: "Nothing to choose from" })).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
});

const VIEWS = {
  board: ["Board", "Organize cards in lists."],
  table: ["Table", "Review and edit cards in a grid."],
  calendar: ["Calendar", "See scheduled cards on a calendar."],
  timeline: ["Timeline", "See when work starts and ends."],
  dashboard: ["Dashboard", "Review progress, deadlines, and workload."],
  map: ["Map", "See cards with saved locations on a map."],
} as const;

test("board views: hints on hover and keyboard focus don't change the view", async ({ page }) => {
  await signIn(page, ADMIN);
  const m = await makeBoard(page, "View hints");
  for (const width of [1440, 700]) {
    await page.setViewportSize({ width, height: 860 });
    await page.goto(`/#/w/${m.ws}/b/${m.b}`);
    await expect(card(page, "First")).toBeVisible();
    const hint = page.locator('[data-testid="view-hint"][data-open]');
    for (const [v, [name, text]] of Object.entries(VIEWS)) {
      const button = page.getByTestId("view-switcher").getByRole("button", { name, exact: true });
      await button.hover();
      await expect(hint).toHaveText(`${name}${text}`);
      await page.waitForTimeout(150);
      const box = (await hint.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      await expect(button).toHaveAttribute("aria-pressed", String(v === "board"));
      if (v === "dashboard" && width === 1440) {
        expect(await axe(page, "ref-view-hint")).toEqual([]);
        await button.hover();
        await screenshot(page, "desktop-ref-view-hint.png");
      }
    }
    await page.mouse.move(5, 700);
    await expect(hint).toHaveCount(0);
    // The keyboard gets the same hints; Tab moves on, nothing is switched.
    await page.getByTestId("view-board").focus();
    for (const [v, [name, text]] of Object.entries(VIEWS)) {
      await expect(page.getByTestId(`view-${v}`)).toBeFocused();
      if (v !== "board") await expect(hint).toHaveText(`${name}${text}`);
      await page.keyboard.press("Tab");
    }
    await expect(hint).toHaveCount(0);
    await expect(page.getByTestId("view-board")).toHaveAttribute("aria-pressed", "true");
    await expect(card(page, "First")).toBeVisible();
  }
  await page.getByTestId("view-calendar").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("calendar-view")).toBeVisible();
  await expect(page.getByTestId("view-calendar")).toHaveAttribute("aria-pressed", "true");
});

for (const size of [
  { width: 320, height: 640 },
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
])
  test.describe(`touch ${size.width}`, () => {
    test.use({ viewport: size, isMobile: true, hasTouch: true });

    test(`board views: all six names show on a ${size.width} px touch screen`, async ({ page }) => {
      await signIn(page, ADMIN);
      const m = await makeBoard(page, `Touch ${size.width}`);
      await page.goto(`/#/w/${m.ws}/b/${m.b}`);
      const switcher = page.getByTestId("view-switcher");
      await expect(switcher).toBeVisible();
      for (const [v, [name]] of Object.entries(VIEWS)) {
        const button = switcher.getByRole("button", { name, exact: true });
        const label = (await button.getByText(name, { exact: true }).boundingBox())!;
        const box = (await button.boundingBox())!;
        // The whole name is readable, inside its button and the screen; the button is at least 44 px high.
        expect(label.width, v).toBeGreaterThan(20);
        expect(label.x, v).toBeGreaterThanOrEqual(box.x);
        expect(label.x + label.width, v).toBeLessThanOrEqual(box.x + box.width + 0.5);
        expect(box.x + box.width, v).toBeLessThanOrEqual(size.width);
        expect(box.height, v).toBeGreaterThanOrEqual(44);
        await button.tap();
        await expect(button).toHaveAttribute("aria-pressed", "true");
        await expect(switcher.locator('[aria-pressed="true"]')).toHaveCount(1);
      }
      for (const el of [switcher, page.getByTestId("board-toolbar")]) expect(await el.evaluate((x) => x.scrollWidth - x.clientWidth)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      await switcher.getByRole("button", { name: "Board", exact: true }).tap();
      await expect(card(page, "First")).toBeVisible();
      expect(await axe(page, `ref-touch-${size.width}`)).toEqual([]);
      await screenshot(page, `mobile-ref-views-${size.width}.png`);
    });
  });

test("location: import the pin of a Google Maps link, refuse the rest, keep what was saved", async ({ page, context }) => {
  // Import happens on the page: nothing may leave for another address.
  const outside: string[] = [];
  page.on("request", (r) => {
    if (!/^(data|blob):/.test(r.url()) && !r.url().startsWith(BASE_URL)) outside.push(r.url());
  });
  await signIn(page, ADMIN);
  const m = await makeBoard(page, "Places");
  await page.goto(`/#/w/${m.ws}/b/${m.b}/c/${m.cards.First}`);
  const panel = page.getByTestId("card-panel");
  const box = panel.getByRole("textbox", { name: /^Google Maps link or coordinates/ });
  const set = panel.getByTestId("card-location-save");
  const review = panel.getByTestId("card-location-review");
  const stored = async () => {
    const more = await apiCall<{ location: { lat: number; lng: number; name: string } | null }>(page, "GET", `${m.B}/cards/${m.cards.First}/more`);
    return more.location && [more.location.name, more.location.lat, more.location.lng];
  };
  await panel.getByTestId("bar-add").click();
  await page.getByTestId("add-location").click();
  await expect(box).toBeVisible();

  // The pin (11.25, 21.25) wins over the middle of the map (10.5, 20.5), is
  // shown first, and is saved only on "Set location".
  await panel.getByTestId("card-location-name").fill("Example Hall");
  await box.fill("https://www.google.com/maps/place/Example+Hall/@10.5,20.5,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x1!8m2!3d11.25!4d21.25");
  await expect(review).toContainText("11.25000, 21.25000");
  expect(await stored()).toBeNull();
  let saved = ok(page, "/location", "PUT");
  await set.click();
  await saved;
  // Saved: the place is shown in short; Edit brings the form back with it.
  await expect(panel.getByTestId("card-location-box")).toContainText("Example Hall");
  await expect(box).toHaveCount(0);
  await panel.getByTestId("card-location-edit").click();
  await expect(box).toHaveValue("11.25000, 21.25000");
  expect(await stored()).toEqual(["Example Hall", 11.25, 21.25]);

  // Refused links explain themselves; the saved place stays.
  for (const [text, message] of [
    ["https://www.google.com/maps/@10.5,20.5,15z", "This link does not identify a specific pin. In Google Maps, select a place or drop a pin and copy its link, or paste the latitude and longitude."],
    ["https://maps.app.goo.gl/AbCdEf123456", "Open it in Google Maps, then copy the full link"],
    ["95, 200", "This is not a location."],
  ] as const) {
    await box.fill(text);
    await expect(review).toContainText(message);
    await expect(review).toContainText("The saved location has not changed.");
    await expect(box).toHaveAttribute("aria-invalid", "true");
    await expect(set).toBeDisabled();
    await box.press("Enter");
    expect(await stored()).toEqual(["Example Hall", 11.25, 21.25]);
  }
  await box.scrollIntoViewIfNeeded();
  expect(await axe(page, "ref-location")).toEqual([]);
  await box.fill("https://www.google.com/maps/@10.5,20.5,15z");
  await screenshot(page, "desktop-ref-location.png");

  // Typed coordinates still work.
  await box.fill("-33.8568, 151.2153");
  saved = ok(page, "/location", "PUT");
  await set.click();
  await saved;
  await panel.getByTestId("card-location-edit").click();
  await expect(box).toHaveValue("-33.85680, 151.21530");
  expect(outside).toEqual([]);

  // "Open Google Maps": the plain start page, in a new tab, without a referring address.
  const link = panel.getByRole("link", { name: /Open Google Maps/ });
  await expect(link).toHaveAttribute("href", "https://www.google.com/maps");
  let referer: string | undefined = "not opened";
  await context.route("https://www.google.com/**", async (route) => {
    referer = await route.request().headerValue("referer").then((x) => x ?? undefined);
    await route.fulfill({ body: "stand-in, nothing was sent" });
  });
  const popup = context.waitForEvent("page");
  await link.click();
  const tab = await popup;
  await tab.waitForLoadState();
  expect(tab.url()).toBe("https://www.google.com/maps");
  expect(referer).toBeUndefined();
  expect(await tab.evaluate(() => [document.referrer, window.opener])).toEqual(["", null]);
  await tab.close();

  // Map view shows the pin.
  await page.goto(`/#/w/${m.ws}/b/${m.b}?view=map`);
  await expect(page.getByTestId("map-view")).toBeVisible();
  await expect(page.getByTestId("map-pin")).toHaveCount(1);
  await expect(page.getByTestId("map-pin")).toHaveAccessibleName(/First/);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });

  test("dropdowns fit a narrow screen and wrap long titles", async ({ page }) => {
    await signIn(page, ADMIN);
    const m = await makeBoard(page, "Dropdowns phone");
    await page.goto(`/#/w/${m.ws}/b/${m.b}`);
    await page.getByTestId("view-table").tap();
    const list = page.locator('[data-testid="table-row"][data-card-title="First"]').getByTestId("table-list");
    await expect(list).toBeVisible();
    // The table scrolls inside its frame; the page itself is never wider than the phone.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await list.scrollIntoViewIfNeeded();
    await list.tap();
    await menuFits(page);
    // Both long titles take several lines instead of losing their ends.
    const a = (await page.getByRole("option", { name: LONG_A }).boundingBox())!;
    expect(a.height).toBeGreaterThan(40);
    await screenshot(page, "mobile-ref-dropdown.png");
    const saved = ok(page, "/move");
    await page.getByRole("option", { name: LONG_A }).tap();
    await saved;
    await expect(list).toHaveText(LONG_A);
    // The rule builder on a phone.
    await clearToasts(page);
    await page.getByTestId("open-automation").tap();
    const auto = page.getByTestId("automation-sheet");
    await auto.getByTestId("auto-create").tap();
    await auto.getByTestId("auto-trigger-type").tap();
    await menuFits(page);
    await page.locator('[role="option"][data-value="card_moved"]').tap();
    await expect(page.getByRole("listbox")).toHaveCount(0); // closed before the next one opens
    await auto.getByRole("combobox", { name: "Into list" }).tap();
    await menuFits(page);
    expect(await axe(page, "ref-phone-automation")).toEqual([]);
  });
});
