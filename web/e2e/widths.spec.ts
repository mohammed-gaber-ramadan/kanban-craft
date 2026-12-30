// Every screen of v0.6.0 at every width the product supports: nothing runs off
// the side, nothing is too small to touch, Escape gives the focus back, and it
// can be read in light and dark. The imports have the same check in their own tests.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { ADMIN, BASE_URL } from "./env";
import { apiCall, clearToasts, screenshot, signIn } from "./helpers";
import { axe, join, make, noon, noSideways, panelOf, type Id } from "./kit";

const LONG = "Agree on the photographs for the launch page with the marketing team in Rotterdam";

/** Nothing inside goes past its window or the screen; what is touched is big enough. */
async function fits(page: Page, part: Locator, touch: boolean, name: string) {
  await expect(part).toBeVisible();
  await noSideways(page);
  const wrong = await part.evaluate((root, touch) => {
    const bad: string[] = [];
    if (root.scrollWidth - root.clientWidth > 1 && getComputedStyle(root).overflowX !== "visible") {
      const edge = root.getBoundingClientRect().left + root.clientLeft + root.clientWidth;
      const over = [...root.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > edge + 1).slice(0, 4);
      bad.push(`scrolls sideways by ${root.scrollWidth - root.clientWidth}: ${over.map((e) => `${e.tagName}.${String(e.className).slice(0, 40)} by ${Math.round(e.getBoundingClientRect().right - edge)}`).join(" | ")}`);
    }
    for (const el of root.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, summary, [role=combobox], [role=menuitem]")) {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (!r.width || !r.height || s.visibility === "hidden" || el.closest(".sr-only") || el.classList.contains("sr-only") || el.getAttribute("aria-hidden") === "true" || el.tabIndex < 0) continue;
      const what = (el.getAttribute("aria-label") ?? el.dataset.testid ?? el.textContent ?? "").trim().slice(0, 40);
      if (r.left < -1 || r.right > window.innerWidth + 1) bad.push(`outside: ${what}`);
      // A tick box counts with its label; links inside a sentence are exempt (WCAG 2.5.8).
      const box = el.closest("label")?.getBoundingClientRect() ?? r;
      if (touch && s.display !== "inline" && (box.width < 24 || box.height < 24)) bad.push(`small (${Math.round(box.width)}×${Math.round(box.height)}): ${what}`);
    }
    return bad;
  }, touch);
  expect.soft(wrong, name).toEqual([]);
}

test("every new screen fits from 320 to 1920 pixels, by touch and keyboard, light and dark", async ({ page, browser }) => {
  test.setTimeout(240_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Widths team", [LONG, "Approve the design", "Write the copy"]);
  const C = m.C(LONG);
  const { user } = await apiCall<{ user: Id }>(page, "GET", "/api/me");
  await apiCall(page, "PATCH", `${m.B}/extensions/dependencies`, { enabled: true });
  await apiCall(page, "PUT", `${C}/dates`, { start_at: noon(1), due_at: noon(4), due_complete: false, reminder_minutes: 60 });
  await apiCall(page, "PUT", `${m.C("Approve the design")}/dates`, { start_at: noon(-1), due_at: noon(3), due_complete: false, reminder_minutes: null });
  await apiCall(page, "PUT", `${C}/blockers/${m.cards["Approve the design"]}`);
  await apiCall(page, "POST", `${C}/links`, { kind: "related", card_id: m.cards["Write the copy"] });
  const { id: list } = await apiCall<Id>(page, "POST", `${C}/checklists`, { title: "Before the launch" });
  const { id: item } = await apiCall<Id>(page, "POST", `${C}/checklists/${list}/items`, { text: "Ask the photographer for the rights to use every photograph" });
  await apiCall(page, "PATCH", `${C}/checklist-items/${item}`, { assignee_id: user.id, due_at: noon(2), reminder_minutes: 60 });
  await apiCall(page, "POST", `${C}/comments`, { body: "The photographer answers on Thursday." });
  // Somebody else gives the item away, so that there is a notification to look at.
  const kim = await join(page, browser, m.ws, "Kim Osei");
  await apiCall(kim.page, "PATCH", `${C}/checklist-items/${item}`, { assignee_id: kim.id });
  await apiCall(kim.page, "PATCH", `${C}/checklist-items/${item}`, { assignee_id: user.id });
  await kim.close();

  let saved = false;
  await Promise.all(
    // A few at a time, each in its own window.
    [[320, 1024], [375, 1366], [390, 1920], [768]].map(async (widths) => {
      for (const width of widths) {
        const touch = width <= 768;
        const dark = width === 375 || width === 1366;
        const context = await browser.newContext({ viewport: { width, height: touch ? 760 : 900 }, hasTouch: touch, isMobile: width < 768, baseURL: BASE_URL, colorScheme: dark ? "dark" : "light", reducedMotion: "reduce" });
        const p = await context.newPage();
        p.setDefaultTimeout(15_000);
        const id = p.getByTestId.bind(p);
        const at = (s: string) => `${s} at ${width}`;
        const look = [320, 375, 1366].includes(width);
        const read = async (name: string, selector: string) => look && expect.soft(await axe(p, selector), at(name)).toEqual([]);
        const shot = async (name: string) => (width === 320 || width === 375) && (await screenshot(p, `widths-${name}-${width}.png`));
        /** Closes with Escape, and the focus is back where it came from. */
        const back = async (part: Locator, from: Locator | null, name: string) => {
          await p.keyboard.press("Escape");
          await expect(part, at(name)).toBeHidden();
          if (from) await expect.soft(from, at(`focus after ${name}`)).toBeFocused();
        };
        await signIn(p, ADMIN);

        // Card Details: the relationships, an item's menu, deadline and conversion.
        await p.goto(m.url(LONG));
        const panel = panelOf(p);
        await expect(panel.getByTestId("card-relations")).toBeVisible();
        await clearToasts(p);
        await fits(p, panel, touch, at("card"));
        await read("card", "[data-testid=card-panel]");
        const open = panel.getByTestId("relation-open").first();
        await open.focus();
        await p.keyboard.press("Enter");
        await expect(id("card-preview-open")).toBeVisible();
        await fits(p, id("card-preview"), touch, at("preview"));
        await read("preview", "[data-testid=card-preview]");
        await back(id("card-preview"), open, "preview");
        const due = panel.getByTestId("item-due").first();
        await due.focus();
        await p.keyboard.press("Enter");
        await expect(id("item-reminder")).toBeVisible();
        await fits(p, id("item-due-popover"), touch, at("reminder"));
        await read("reminder", "[data-testid=item-due-popover]");
        await shot("reminder");
        await back(id("item-due-popover"), due, "reminder");
        const menu = panel.getByTestId("item-menu").first();
        await menu.focus();
        await p.keyboard.press("Enter");
        await expect(id("item-convert")).toBeVisible();
        await id("item-convert").click();
        await expect(id("convert-title")).toBeFocused();
        await fits(p, id("convert-form"), touch, at("convert"));
        await read("convert", "[data-testid=convert-form]");
        await back(id("convert-form"), menu, "convert");
        const add = panel.getByTestId("bar-add");
        await add.focus();
        await p.keyboard.press("Enter");
        await id("add-link").click();
        await expect(id("link-option").first()).toBeVisible();
        await fits(p, id("link-card-form"), touch, at("link"));
        await read("link", "[data-testid=link-card-form]");
        await shot("link");
        await back(id("link-card-form"), null, "link");
        await panel.getByTestId("card-actions").click();
        await id("card-duplicate").click();
        await id("duplicate-form").locator("summary").click();
        await fits(p, id("duplicate-form"), touch, at("duplicate"));
        await read("duplicate", "[data-testid=duplicate-form]");
        await shot("duplicate");
        await back(id("duplicate-form"), null, "duplicate");

        // The board: search, notifications, filters and a shared one.
        await p.goto(m.board);
        await expect(id("open-filters")).toBeVisible();
        await noSideways(p);
        await p.keyboard.press("Control+k");
        await id("palette-input").fill("photographer");
        await expect(id("command-palette")).toContainText("answers on Thursday");
        await expect(id("command-palette")).toContainText("rights to use");
        await fits(p, id("command-palette"), touch, at("search"));
        await read("search", "[data-testid=command-palette]");
        await shot("search");
        await back(id("command-palette"), null, "search");
        const bell = id("notification-bell");
        await bell.focus();
        await p.keyboard.press("Enter");
        await expect(id("notification").first()).toBeVisible();
        await fits(p, id("notifications"), touch, at("notifications"));
        await read("notifications", "[data-testid=notifications]");
        await shot("notifications");
        await back(id("notifications"), bell, "notifications");
        const filters = id("open-filters");
        await filters.focus();
        await p.keyboard.press("Enter");
        const sheet = id("filter-sheet");
        await sheet.getByTestId("filter-relation-blocked").click();
        if (!saved && width === 320) {
          saved = true;
          await sheet.getByTestId("saved-filter-name").fill("Waiting for somebody else to finish their part of the work");
          await sheet.getByTestId("save-filter").click();
          await sheet.getByTestId("saved-filter-menu").click();
          await fits(p, p.getByRole("menu"), touch, at("filter menu"));
          await id("share-filter").click();
          await expect(sheet.getByTestId("filter-shared")).toBeVisible();
        }
        await fits(p, sheet, touch, at("filters"));
        await read("filters", "[data-testid=filter-sheet]");
        await back(sheet, filters, "filters");

        // The Timeline with its lines and the list below it.
        await p.goto(`${m.board}?view=timeline`);
        await expect(id("timeline-line").first()).toBeAttached();
        // A short list with a link that has no line is open already.
        if ((await id("timeline-deps-toggle").getAttribute("aria-expanded")) === "false") await id("timeline-deps-toggle").click();
        await expect(id("timeline-dep").first()).toBeVisible();
        await fits(p, id("timeline-deps"), touch, at("dependencies"));
        await read("dependencies", "[data-testid=timeline-deps]");
        await shot("timeline");

        // Templates: what goes in, and a look at one.
        await p.goto(m.board);
        const more = id("board-menu");
        await more.focus();
        await p.keyboard.press("Enter");
        await id("board-save-template").click();
        const save = id("save-template-dialog");
        await save.getByTestId("save-template-as-custom").check();
        await fits(p, save, touch, at("save template"));
        await read("save template", "[data-testid=save-template-dialog]");
        await back(save, more, "save template");
        await p.goto(`/#/w/${m.ws}`);
        const gallery = id("open-templates");
        await gallery.click();
        await id("template-preview").first().click();
        await expect(id("template-counts")).toBeVisible();
        await fits(p, id("templates-dialog"), touch, at("template preview"));
        await read("template preview", "[data-testid=templates-dialog]");
        await back(id("templates-dialog"), gallery, "templates");

        // The Help Center's new articles, pictures and tables included.
        for (const article of ["linked-cards", "checklists", "import-workspace", "import-csv"]) {
          await p.goto(`/#/help/${article}`);
          await expect(p.getByRole("heading", { level: 1 })).toBeVisible();
          await fits(p, p.getByRole("main"), touch, at(article));
        }
        await read("help", "main");
        await shot("help");
        await context.close();
      }
    }),
  );
});
