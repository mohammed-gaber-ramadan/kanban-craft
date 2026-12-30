// Planning, used as people use it: dates pulled into place on the Timeline,
// links between cards there and in the Table, an estimate with the time logged
// against it, and cards that repeat by a rule of their own.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { ADMIN } from "./env";
import { apiCall, choose, clearToasts, screenshot, signIn } from "./helpers";
import { axe, make, noon, noSideways, ok, panelOf } from "./kit";

test.use({ actionTimeout: 10_000 });

type Made = Awaited<ReturnType<typeof make>>;
interface Dates {
  id: string;
  title: string;
  start_at?: string | null;
  due_at?: string | null;
}

const dayIn = (at: string | Date) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/** The day `n` days from now, as the Timeline names it. */
const day = (n: number) => dayIn(noon(n));
const setDates = (page: Page, m: Made, title: string, from: number | null, to: number | null) =>
  apiCall(page, "PUT", `${m.C(title)}/dates`, { start_at: from === null ? null : noon(from), due_at: to === null ? null : noon(to), due_complete: false, reminder_minutes: null });
const cardsOf = async (page: Page, m: Made) => (await apiCall<{ board: { cards: Dates[] } }>(page, "GET", m.B)).board.cards;
/** The days a card has on the server. */
const saved = async (page: Page, m: Made, title: string) => {
  const c = (await cardsOf(page, m)).find((x) => x.title === title)!;
  return [c.start_at ? dayIn(c.start_at) : null, c.due_at ? dayIn(c.due_at) : null];
};
const barOf = (page: Page, title: string) => page.locator(`[data-testid="timeline-bar"][data-card-title="${title}"]`);
const rowOf = (page: Page, m: Made, title: string) => page.locator(`[data-row="${m.cards[title]}"]`);
const shows = async (bar: Locator, from: number, to: number) => {
  await expect(bar).toHaveAttribute("data-from", day(from));
  await expect(bar).toHaveAttribute("data-to", day(to));
};

/** Pulls something sideways as a hand does. */
async function pull(page: Page, what: Locator, px: number, onTheWay?: () => Promise<void>) {
  const box = (await what.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + px, y, { steps: 12 });
  await onTheWay?.();
  await page.mouse.up();
}
/** The width of a day with the scale Weeks. */
const DAY_PX = 16;

test("the Timeline: a bar and both its ends follow the hand and stay where they are left", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const [design, start, due] = ["Design the pages", "Only a start", "Only a due date"];
  const m = await make(page, "Planning team", [design, start, due, "Someday"]);
  await setDates(page, m, design, 2, 9);
  await setDates(page, m, start, 3, null);
  await setDates(page, m, due, null, 6);
  await page.goto(`${m.board}?view=timeline`);
  const bar = barOf(page, design);
  const row = rowOf(page, m, design);
  await shows(bar, 2, 9);
  expect((await bar.boundingBox())!.width).toBeCloseTo(8 * DAY_PX, 0);

  // Every position the bar has had, noted by the page itself: a jump would be here.
  await bar.evaluate((el) => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    new MutationObserver(() => {
      const now = `${el.getAttribute("data-from")}/${el.getAttribute("data-to")}`;
      if (seen.at(-1) !== now) seen.push(now);
    }).observe(el, { attributes: true, attributeFilter: ["data-from", "data-to"] });
  });

  // Moving keeps the length and the time of day, and goes from day to day.
  let put = ok(page, "/dates", "PUT");
  await pull(page, bar, 3 * DAY_PX + 3, async () => {
    await expect(row.getByTestId("timeline-drag-label")).toContainText("8 days");
    await screenshot(page, "planning-timeline-drag.png");
  });
  await put;
  // Also after the board has been read again.
  await page.waitForTimeout(800);
  await shows(bar, 5, 12);
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([3, 4, 5].map((n) => `${day(n)}/${day(n + 7)}`));
  const moved = (await cardsOf(page, m)).find((c) => c.title === design)!;
  expect([Date.parse(moved.start_at!), Date.parse(moved.due_at!)]).toEqual([Date.parse(noon(5)), Date.parse(noon(12))]);

  // The end alone, then the start alone.
  put = ok(page, "/dates", "PUT");
  await pull(page, row.getByTestId("timeline-bar-end"), 2 * DAY_PX);
  await put;
  await shows(bar, 5, 14);
  put = ok(page, "/dates", "PUT");
  await pull(page, row.getByTestId("timeline-bar-start"), -2 * DAY_PX);
  await put;
  await page.waitForTimeout(800);
  await shows(bar, 3, 14);
  expect(await saved(page, m, design)).toEqual([day(3), day(14)]);

  // The start can't pass the end, nor the end the start: they stop there.
  put = ok(page, "/dates", "PUT");
  await pull(page, row.getByTestId("timeline-bar-start"), 20 * DAY_PX);
  await put;
  await shows(bar, 14, 14);
  expect(await saved(page, m, design)).toEqual([day(14), day(14)]);
  await pull(page, row.getByTestId("timeline-bar-end"), -10 * DAY_PX);
  await page.waitForTimeout(300);
  await shows(bar, 14, 14);

  // Undo, and Escape on the way.
  await clearToasts(page);
  put = ok(page, "/dates", "PUT");
  await pull(page, bar, -4 * DAY_PX);
  await put;
  await shows(bar, 10, 10);
  put = ok(page, "/dates", "PUT");
  await page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" }).click();
  await put;
  await shows(bar, 14, 14);
  await pull(page, bar, -4 * DAY_PX, async () => {
    await shows(bar, 10, 10);
    await page.keyboard.press("Escape");
    await shows(bar, 14, 14);
  });
  await page.waitForTimeout(300);
  await shows(bar, 14, 14);
  // None of this opened the card.
  await expect(panelOf(page)).toHaveCount(0);

  // With only one date, the bar is that day. Pulled wider, the card has both.
  await shows(barOf(page, start), 3, 3);
  await expect(barOf(page, start)).toHaveAccessibleName(/no due date/);
  put = ok(page, "/dates", "PUT");
  await pull(page, rowOf(page, m, start).getByTestId("timeline-bar-end"), 4 * DAY_PX);
  await put;
  await shows(barOf(page, start), 3, 7);
  expect(await saved(page, m, start)).toEqual([day(3), day(7)]);
  // Moved, it takes the day it is put on as both.
  put = ok(page, "/dates", "PUT");
  await pull(page, barOf(page, due), 2 * DAY_PX);
  await put;
  expect(await saved(page, m, due)).toEqual([day(8), day(8)]);

  // The keyboard does the same.
  put = ok(page, "/dates", "PUT");
  await barOf(page, start).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Control+ArrowLeft");
  await put;
  expect(await saved(page, m, start)).toEqual([day(3), day(9)]);

  await expect(page.getByText("1 card(s) without dates are not shown.")).toBeVisible();
  expect(await axe(page, '[data-testid="timeline-view"]')).toEqual([]);
  await screenshot(page, "planning-timeline.png");
  await barOf(page, start).click();
  await expect(panelOf(page)).toBeVisible();
});

test("the Timeline: related cards have a line, and waiting cards are asked about", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const [auth, csv, write, translate] = ["Implement user authentication", "Validate CSV import", "Write the texts", "Translate the texts"];
  const m = await make(page, "Linked team", [auth, csv, write, translate]);
  await setDates(page, m, auth, 0, 6);
  await setDates(page, m, csv, 9, 14);
  await setDates(page, m, write, 1, 5);
  await setDates(page, m, translate, 6, 9);
  await apiCall(page, "POST", `${m.C(auth)}/links`, { kind: "related", card_id: m.cards[csv] });
  await page.goto(`${m.board}?view=timeline`);

  // Without an extension, and without having to ask for it.
  const line = page.getByTestId("timeline-line");
  await expect(line).toHaveCount(1);
  await expect(line).toHaveAttribute("data-kind", "related");
  await page.getByTestId("timeline-deps-toggle").click();
  await expect(page.getByTestId("timeline-dep")).toContainText(auth);
  await expect(page.getByTestId("timeline-dep")).toContainText(csv);
  await screenshot(page, "planning-related.png");

  // The first now ends after the waiting one starts: it can go along.
  await apiCall(page, "PATCH", `${m.B}/extensions/dependencies`, { enabled: true });
  await apiCall(page, "PUT", `${m.C(translate)}/blockers/${m.cards[write]}`);
  await page.reload();
  await expect(line).toHaveCount(2);
  const ask = page.getByTestId("timeline-question");
  await pull(page, barOf(page, write), 4 * DAY_PX);
  await expect(ask).toBeVisible();
  await expect(ask.getByTestId("timeline-follower")).toContainText(translate);
  expect(await axe(page, '[data-testid="timeline-question"]')).toEqual([]);
  await screenshot(page, "planning-follow.png");
  // Nothing is saved yet, and Cancel leaves it so.
  await ask.getByTestId("timeline-cancel").click();
  await shows(barOf(page, write), 1, 5);
  expect(await saved(page, m, write)).toEqual([day(1), day(5)]);

  await pull(page, barOf(page, write), 4 * DAY_PX);
  await ask.getByTestId("timeline-fit").click();
  const undo = page.locator("[data-sonner-toast]").getByRole("button", { name: "Undo" });
  await expect(undo).toBeVisible();
  expect(await saved(page, m, write)).toEqual([day(5), day(9)]);
  const [from, to] = await saved(page, m, translate);
  expect(from! >= day(9)).toBe(true);
  expect(Date.parse(to!) - Date.parse(from!)).toBe(3 * 86_400_000);
  // Both go back with one Undo.
  await undo.click();
  await expect.poll(() => saved(page, m, translate)).toEqual([day(6), day(9)]);
  await expect.poll(() => saved(page, m, write)).toEqual([day(1), day(5)]);
  await clearToasts(page);

  // The other way round: the waiting card would start before the first is due.
  await shows(barOf(page, translate), 6, 9);
  await pull(page, barOf(page, translate), -4 * DAY_PX);
  await expect(ask).toContainText("would start too early");
  await screenshot(page, "planning-early.png");
  await ask.getByTestId("timeline-keep").click();
  await expect.poll(() => saved(page, m, translate)).toEqual([day(2), day(5)]);
  await expect(page.locator('[data-testid="timeline-line"][data-conflict]')).toHaveCount(1);

  // Turned off, this device remembers it.
  await page.getByTestId("timeline-show-deps").click();
  await expect(line).toHaveCount(0);
  await page.reload();
  await expect(barOf(page, write)).toBeVisible();
  await expect(line).toHaveCount(0);
});

test("the Timeline on the full screen: more cards, everything still works, and Escape leaves it", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const titles = Array.from({ length: 14 }, (_, i) => `Stage ${String.fromCharCode(65 + i)}`);
  const [first, second] = titles;
  const m = await make(page, "Summer fair", [...titles, "Someday"]);
  for (const [i, title] of titles.entries()) await setDates(page, m, title, i, i + 9);
  await apiCall(page, "POST", `${m.C(first)}/links`, { kind: "related", card_id: m.cards[second] });
  await apiCall(page, "POST", `${m.C(first)}/links`, { kind: "related", card_id: m.cards["Someday"] });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${m.board}?view=timeline`);
  const view = page.getByTestId("timeline-view");
  const grid = page.getByTestId("timeline-grid");
  const button = page.getByTestId("timeline-full");
  const search = page.getByTestId("open-search");
  await expect(barOf(page, first)).toBeVisible();
  const small = (await grid.boundingBox())!;

  const isFull = async () => {
    await expect(view).toHaveAttribute("data-full", "true");
    await expect(button).toHaveText("Exit full screen");
  };
  const isSmall = async () => {
    await expect(view).not.toHaveAttribute("data-full");
    await expect(button).toHaveText("Full screen");
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
    expect(await page.locator("[inert]").count()).toBe(0);
  };
  /** The key as a browser window sends it on the full screen: the page never sees it. */
  const browserLeaves = () => page.evaluate(() => document.exitFullscreen());

  await expect(button).toHaveText("Full screen");
  await button.click();
  await isFull();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
  const screen = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  expect(await view.boundingBox()).toEqual({ x: 0, y: 0, ...screen });
  // Twice the room, and it starts closed below: the cards come first.
  await expect.poll(async () => (await grid.boundingBox())!.height).toBeGreaterThan(small.height * 1.8);
  await expect(page.getByTestId("timeline-board")).toHaveText("Website launch");
  await expect(page.getByTestId("timeline-deps-toggle")).toHaveAttribute("aria-expanded", "false");
  // Ask Crafty is beside the cards, not over them.
  const crafty = (await page.getByTestId("ask-crafty").boundingBox())!;
  const large = (await grid.boundingBox())!;
  const list = (await page.getByTestId("timeline-deps").boundingBox())!;
  expect(crafty.y).toBeGreaterThanOrEqual(large.y + large.height);
  expect(list.x + list.width).toBeLessThanOrEqual(crafty.x);
  // What is covered can't be reached with the keyboard either.
  expect(await search.evaluate((el) => !!el.closest("[inert]"))).toBe(true);
  expect(await axe(page, '[data-testid="timeline-view"]')).toEqual([]);
  await noSideways(page);
  await clearToasts(page);
  await screenshot(page, "planning-full-screen.png");

  // Dragging works as before, and Escape only stops it.
  const bar = barOf(page, first);
  const put = ok(page, "/dates", "PUT");
  await pull(page, bar, 2 * DAY_PX);
  await put;
  await shows(bar, 2, 11);
  await pull(page, bar, 3 * DAY_PX, async () => {
    await expect(rowOf(page, m, first).getByTestId("timeline-drag-label")).toBeVisible();
    await page.keyboard.press("Escape");
  });
  await shows(bar, 2, 11);
  await isFull();

  // A card opens above it, and Escape closes only the card.
  await bar.click();
  await expect(panelOf(page)).toBeVisible();
  await screenshot(page, "planning-full-screen-card.png");
  await page.keyboard.press("Escape");
  await expect(panelOf(page)).toHaveCount(0);
  await isFull();
  // So does a list of choices.
  await page.getByTestId("timeline-group").click();
  await expect(page.getByRole("option", { name: "Member" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("option", { name: "Member" })).toHaveCount(0);
  await isFull();
  // And Crafty.
  await page.getByTestId("ask-crafty").click();
  const chat = (await page.getByTestId("agent-panel").boundingBox())!;
  await expect.poll(async () => { const g = (await grid.boundingBox())!; return g.x + g.width; }).toBeLessThanOrEqual(chat.x);
  await screenshot(page, "planning-full-screen-crafty.png");
  await page.getByTestId("agent-close").click();
  await isFull();

  await button.focus();
  await page.keyboard.press("Escape");
  await isSmall();
  await expect(button).toBeFocused();
  expect((await grid.boundingBox())!.height).toBeCloseTo(small.height, 0);

  // The browser's own way out does the same. With a card open, the card stays.
  await page.keyboard.press("Enter");
  await isFull();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await browserLeaves();
  await isSmall();
  await button.click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await bar.click();
  await expect(panelOf(page)).toBeVisible();
  await browserLeaves();
  await expect(panelOf(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panelOf(page)).toHaveCount(0);
  await isFull();
  // Changing one's mind at once doesn't leave the browser behind on the full screen.
  await button.click();
  await button.evaluate((el: HTMLElement) => (el.click(), setTimeout(() => el.click())));
  await isSmall();
  await page.waitForTimeout(500);
  await isSmall();
  // It also stops what is dragged, instead of leaving it on the way.
  await button.click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await pull(page, bar, 3 * DAY_PX, async () => {
    await expect(rowOf(page, m, first).getByTestId("timeline-drag-label")).toBeVisible();
    await browserLeaves();
    await expect(rowOf(page, m, first).getByTestId("timeline-drag-label")).toHaveCount(0);
  });
  await shows(bar, 2, 11);
  // Everything can be reached again in another view.
  await page.goto(`${m.board}?view=table`);
  await expect(view).toHaveCount(0);
  await search.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await search.evaluate((el) => !!el.closest("[inert]:not([data-base-ui-inert])"))).toBe(false);
});

test("the full screen of the Timeline on a phone, on a wide screen, and dark from right to left", async ({ page }) => {
  await signIn(page, ADMIN);
  const m = await make(page, "Harvest", ["Pick the apples", "Press the juice"]);
  await setDates(page, m, "Pick the apples", 0, 5);
  await setDates(page, m, "Press the juice", 4, 9);
  const view = page.getByTestId("timeline-view");
  const grid = page.getByTestId("timeline-grid");
  const button = page.getByTestId("timeline-full");
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto(`${m.board}?view=timeline`);
  await page.getByRole("button", { name: "Full screen" }).click();
  await expect(view).toHaveAttribute("data-full", "true");
  await noSideways(page);
  await expect(page.getByRole("button", { name: "Exit full screen" })).toBeInViewport();
  await screenshot(page, "planning-full-screen-phone.png");
  await page.getByRole("button", { name: "Exit full screen" }).click();
  await expect(view).not.toHaveAttribute("data-full");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => (document.documentElement.dir = "rtl")));
  await page.reload();
  await button.click();
  await page.getByTestId("timeline-day").click();
  await expect.poll(() => grid.evaluate((el) => el.scrollWidth - (el.firstElementChild as HTMLElement).offsetWidth)).toBeLessThanOrEqual(0);
  expect(await axe(page, '[data-testid="timeline-view"]')).toEqual([]);
  await screenshot(page, "planning-full-screen-rtl-dark.png");
});

test("the Table says which cards are linked, and to what", async ({ page }) => {
  await signIn(page, ADMIN);
  const m = await make(page, "Table team", ["Order the flyers", "Choose a printer", "Book the hall"]);
  await apiCall(page, "PATCH", `${m.B}/extensions/dependencies`, { enabled: true });
  await apiCall(page, "PUT", `${m.C("Order the flyers")}/blockers/${m.cards["Choose a printer"]}`);
  await apiCall(page, "POST", `${m.C("Order the flyers")}/links`, { kind: "related", card_id: m.cards["Book the hall"] });
  await page.goto(`${m.board}?view=table`);
  const links = page.getByTestId("table-view").locator("tr", { hasText: "Order the flyers" }).getByTestId("table-links");
  await expect(links).toContainText("2 linked cards");
  await expect(links).toContainText("Blocked");
  await expect(page.getByTestId("table-links")).toHaveCount(3);
  await links.click();
  const list = page.getByTestId("table-links-list");
  await expect(list.locator('[data-relation="blocked_by"]')).toContainText("Choose a printer");
  await expect(list.locator('[data-relation="related"]')).toContainText("Book the hall");
  expect(await axe(page, '[data-testid="table-links-list"]')).toEqual([]);
  await screenshot(page, "planning-table.png");
  await list.locator('[data-relation="related"]').click();
  await expect(panelOf(page).getByRole("heading", { name: "Book the hall" })).toBeVisible();
});

test("time: an estimate first, then logged part by part, with a way out at every step", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Time team", ["Write the guide"]);
  await apiCall(page, "PATCH", `${m.B}/extensions/time-tracking`, { enabled: true });
  await page.goto(m.url("Write the guide"));
  const panel = panelOf(page);
  const add = async () => {
    await panel.getByTestId("bar-add").click();
    await page.getByTestId("add-time").click();
  };
  await add();
  const time = panel.getByTestId("card-time");
  await expect(time.getByTestId("card-estimate")).toBeVisible();
  await expect(time).toContainText("First say how long this card should take.");
  await screenshot(page, "planning-time-start.png");
  await time.getByTestId("card-time-cancel").click();
  await expect(time).toHaveCount(0);

  await add();
  await time.getByTestId("card-estimate").fill("4");
  await time.getByTestId("card-estimate-save").click();
  await expect(time.getByTestId("card-time-summary")).toContainText("left");
  await expect(time.getByTestId("card-time-add")).toBeFocused();
  for (const [minutes, note] of [["30", "Outline"], ["90", "First chapter"]] as const) {
    await time.getByTestId("card-time-add").click();
    await time.getByTestId("card-time-minutes").fill(minutes);
    await time.getByTestId("card-time-note").fill(note);
    if (note === "First chapter") await screenshot(page, "planning-time-log.png");
    await time.getByTestId("card-time-log").click();
    await expect(time.getByTestId("card-time-entries")).toContainText(note);
  }
  await expect(time.getByTestId("card-time-summary")).toHaveText(/^2 h of 4 h.*2 h left$/);
  expect(await axe(page, '[data-testid="card-time"]')).toEqual([]);
  await time.scrollIntoViewIfNeeded();
  await screenshot(page, "planning-time.png");

  // The estimate can go again; the logged time stays.
  await time.getByTestId("card-estimate-edit").click();
  await time.getByTestId("card-estimate-remove").click();
  await expect(time.getByTestId("card-time-summary")).toHaveText("2 h spent");
});

test("repeat: the usual choices, and a rule of one’s own that is followed", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Repeat team", ["Send the report"]);
  await apiCall(page, "PATCH", `${m.B}/extensions/repeating-tasks`, { enabled: true });
  await setDates(page, m, "Send the report", null, 1);
  await page.goto(m.url("Send the report"));
  const panel = panelOf(page);
  await panel.getByTestId("bar-add").click();
  await page.getByTestId("add-repeat").click();
  await panel.getByTestId("card-repeat-unit").click();
  await expect(page.getByRole("option", { name: "Every weekday (Monday to Friday)" })).toBeVisible();
  await screenshot(page, "planning-repeat-choices.png");
  await page.getByRole("option", { name: "Custom…" }).click();

  const form = page.getByTestId("repeat-dialog");
  await form.getByTestId("repeat-every").fill("2");
  // Monday and Wednesday first: the last chosen day can't be taken away.
  for (const [d, want] of [[1, true], [3, true], [2, false], [4, false], [5, false], [6, false], [7, false]] as const) {
    const button = form.getByTestId(`repeat-day-${d}`);
    if ((await button.getAttribute("aria-pressed")) !== String(want)) await button.click();
  }
  await form.getByTestId("repeat-ends-count").check();
  await form.getByTestId("repeat-count").fill("3");
  await expect(form.getByTestId("repeat-summary")).toContainText("Every 2 weeks on Mon, Wed, 3 cards with this one");
  expect(await axe(page, '[data-testid="repeat-dialog"]')).toEqual([]);
  await screenshot(page, "planning-repeat.png");
  const next = (await form.getByTestId("card-repeat-next").innerText()).split(" · ");
  expect(next).toHaveLength(2);
  const put = ok(page, "/recurrence", "PUT");
  await form.getByTestId("repeat-save").click();
  await put;
  await expect(panel.getByTestId("card-repeat-unit")).toContainText("Every 2 weeks on Mon, Wed");

  // Completed: the next card is due on the first of the days that were shown.
  await panel.getByTestId("card-complete").click();
  await expect.poll(async () => (await cardsOf(page, m)).length).toBe(2);
  const made = (await cardsOf(page, m)).find((c) => c.id !== m.cards["Send the report"])!;
  const due = new Date(made.due_at!);
  expect([1, 3]).toContain(due.getDay());
  expect(next[0]).toContain(String(due.getDate()));
  expect(next[0]).toContain(due.toLocaleDateString("en-US", { month: "short" }));
});

test("a dropdown field: names, colours and Add line up", async ({ page }) => {
  await signIn(page, ADMIN);
  const m = await make(page, "Field team", ["Anything"]);
  await page.goto(m.board);
  await page.getByTestId("open-fields").click();
  const sheet = page.getByTestId("fields-sheet");
  await sheet.getByTestId("field-add").click();
  await sheet.getByTestId("field-name").fill("Tags");
  await choose(sheet.getByTestId("field-kind"), "dropdown");
  await sheet.getByTestId("field-option-add").click();
  const option = sheet.getByTestId("field-option");
  await expect(option).toBeFocused();
  await expect(option).toHaveAttribute("placeholder", "Name of option 1");
  await option.fill("Urgent");
  await sheet.getByTestId("field-option-add").click();
  await option.nth(1).fill("Later");
  const name = (await sheet.getByTestId("field-name").boundingBox())!;
  const one = (await option.nth(0).boundingBox())!;
  const two = (await option.nth(1).boundingBox())!;
  const colour = sheet.getByRole("combobox", { name: "Colour of option 1" });
  const beside = (await colour.boundingBox())!;
  for (const box of [one, two]) expect(box.x).toBeCloseTo(name.x, 0);
  expect(beside.y).toBeCloseTo(one.y, 0);
  expect(beside.height).toBeCloseTo(one.height, 0);
  await expect(colour).toHaveText("Green");
  expect(await axe(page, '[data-testid="fields-sheet"]')).toEqual([]);
  await screenshot(page, "planning-fields.png");
});

test("on a phone the Timeline, time and repeat fit", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Small team", ["Print the programme", "Choose the paper"]);
  for (const id of ["time-tracking", "repeating-tasks"]) await apiCall(page, "PATCH", `${m.B}/extensions/${id}`, { enabled: true });
  await setDates(page, m, "Print the programme", 1, 8);
  await setDates(page, m, "Choose the paper", 0, 2);
  await apiCall(page, "POST", `${m.C("Print the programme")}/links`, { kind: "related", card_id: m.cards["Choose the paper"] });
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto(`${m.board}?view=timeline`);
  await expect(page.getByTestId("timeline-line")).toHaveCount(1);
  // It opens at today, not at the weeks before.
  await expect(barOf(page, "Print the programme")).toBeInViewport();
  await noSideways(page);
  await screenshot(page, "planning-phone-timeline.png");

  // Read from right to left, a bar still goes where the hand goes; also dark.
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => (document.documentElement.dir = "rtl")));
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const bar = barOf(page, "Print the programme");
  let put = ok(page, "/dates", "PUT");
  await pull(page, bar, -2 * DAY_PX);
  await put;
  await shows(bar, 3, 10);
  put = ok(page, "/dates", "PUT");
  await pull(page, rowOf(page, m, "Print the programme").getByTestId("timeline-bar-end"), -DAY_PX);
  await put;
  await shows(bar, 3, 11);
  expect(await axe(page, '[data-testid="timeline-view"]')).toEqual([]);
  await screenshot(page, "planning-rtl-dark.png");
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto(m.url("Print the programme"));
  const panel = panelOf(page);
  await panel.getByTestId("bar-add").click();
  await page.getByTestId("add-time").click();
  await panel.getByTestId("card-estimate").fill("3");
  await noSideways(page);
  await screenshot(page, "planning-phone-time.png");
  await panel.getByTestId("card-time-cancel").click();
  await panel.getByTestId("bar-add").click();
  await page.getByTestId("add-repeat").click();
  await choose(panel.getByTestId("card-repeat-unit"), "custom");
  await noSideways(page);
  await screenshot(page, "planning-phone-repeat.png");
});
