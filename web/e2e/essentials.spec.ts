// Phase 1B — board and card essentials, end to end on the desktop. Uses its own
// workspace ("Ops") so the Phase 1A journey data stays as the later projects expect.
import { expect, test, type Page } from "@playwright/test";
import { ADMIN } from "./env";
import { apiCall, card, cardAction, cardTitles, clearToasts, lane, mouseDrag, screenshot, signIn, waitForMove } from "./helpers";

test.describe.configure({ mode: "serial" });

let page: Page;
let boardUrl = "";

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
  await signIn(page, ADMIN);
});

test.afterAll(async () => {
  await page.close();
});

const panel = () => page.getByTestId("card-panel");
const laneOrder = () => page.getByTestId("lane").evaluateAll((els) => els.map((e) => e.getAttribute("data-list-title")));
const ok = (part: string, method = "POST") => page.waitForResponse((r) => r.url().includes(part) && r.request().method() === method && r.ok());

async function addLists(titles: string[]) {
  await page.getByTestId("add-list").click();
  const input = page.getByLabel("List title");
  for (const t of titles) {
    const saved = page.waitForResponse((r) => r.url().endsWith("/lists") && r.status() === 201);
    await input.fill(t);
    await input.press("Enter");
    await saved;
  }
  await input.press("Escape");
}

async function addCards(list: string, titles: string[]) {
  await lane(page, list).getByTestId("add-card").click();
  const input = lane(page, list).getByLabel("Card title");
  for (const t of titles) {
    const saved = page.waitForResponse((r) => r.url().endsWith("/cards") && r.status() === 201);
    await input.fill(t);
    await input.press("Enter");
    await saved;
  }
  await input.press("Escape");
}

test("workspace: create, edit name and description", async () => {
  await page.getByRole("button", { name: "New workspace" }).first().click();
  await page.getByLabel("Workspace name").fill("Ops");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByRole("heading", { name: "Ops", level: 1 })).toBeVisible();
  await page.getByTestId("open-workspace-settings").click();
  const dialog = page.getByTestId("workspace-settings");
  await dialog.getByLabel("Workspace name").fill("Ops Team");
  await dialog.getByLabel("Description").fill("Operations and releases");
  const saved = ok("/workspaces/", "PATCH");
  await dialog.getByRole("button", { name: "Save" }).click();
  await saved;
  await expect(page.getByRole("heading", { name: "Ops Team", level: 1 })).toBeVisible();
  await expect(page.getByText("Operations and releases")).toBeVisible();
});

test("board with lists and cards", async () => {
  await page.getByRole("button", { name: "New board" }).click();
  await page.getByLabel("Board title").fill("Roadmap");
  await page.getByRole("button", { name: "Create board" }).click();
  await expect(page.getByRole("heading", { name: "Roadmap", level: 1 })).toBeVisible();
  boardUrl = page.url();
  await addLists(["Backlog", "Doing", "Done"]);
  await addCards("Backlog", ["Alpha", "Beta"]);
  expect(await cardTitles(page, "Backlog")).toEqual(["Alpha", "Beta"]);
});

test("card details open and close (click, Escape, close button, back/forward, refresh)", async () => {
  await card(page, "Alpha").click();
  await expect(panel()).toBeVisible();
  await expect(panel().getByRole("heading", { name: "Alpha" })).toBeVisible();
  await expect(panel().getByText("in list Backlog · Roadmap")).toBeVisible();
  await expect(panel().getByText(/^Created /)).toBeVisible();
  await expect(panel().getByText(/^Last changed /)).toBeVisible();
  expect(page.url()).toContain("/c/");
  await screenshot(page, "desktop-card-panel.png");

  await page.keyboard.press("Escape");
  await expect(panel()).toBeHidden();
  expect(page.url()).not.toContain("/c/");
  await expect(card(page, "Alpha")).toBeFocused();

  // Keyboard: Enter opens; the close button closes.
  await card(page, "Alpha").press("Enter");
  await expect(panel()).toBeVisible();
  await panel().getByRole("button", { name: "Close" }).click();
  await expect(panel()).toBeHidden();

  // History: back closes, forward reopens; a refresh on the card link keeps it open.
  await card(page, "Alpha").click();
  await expect(panel()).toBeVisible();
  await page.goBack();
  await expect(panel()).toBeHidden();
  await page.goForward();
  await expect(panel()).toBeVisible();
  await page.reload();
  await expect(panel().getByRole("heading", { name: "Alpha" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel()).toBeHidden();
});

test("dragging a card does not open it", async () => {
  const moved = waitForMove(page);
  await mouseDrag(page, card(page, "Beta"), lane(page, "Doing").locator("ol"));
  expect((await moved).status()).toBe(200);
  await page.waitForTimeout(400);
  await expect(panel()).toBeHidden();
  expect(await cardTitles(page, "Doing")).toEqual(["Beta"]);
});

test("edit title and description: save, cancel and safe Markdown", async () => {
  await card(page, "Alpha").click();
  await panel().getByRole("button", { name: "Edit title" }).click();
  await panel().getByLabel("Card title").fill("Ignored edit");
  await panel().getByRole("button", { name: "Cancel" }).click();
  await expect(panel().getByRole("heading", { name: "Alpha" })).toBeVisible();

  await panel().getByRole("button", { name: "Edit title" }).click();
  await panel().getByLabel("Card title").fill("Alpha v2");
  let saved = ok("/cards/", "PATCH");
  await panel().getByRole("button", { name: "Save" }).click();
  await saved;
  await expect(panel().getByRole("heading", { name: "Alpha v2" })).toBeVisible();
  await expect(card(page, "Alpha v2")).toBeVisible();

  const source = [
    "# Plan",
    "Some **bold** text and `code`.",
    "<script>window.__xss = 1</script>",
    '<img src=x onerror="window.__xss=2">',
    "[evil](javascript:window.__xss=3) and [docs](https://example.com/docs)",
    "- one",
    "- two",
  ].join("\n");
  await panel().getByTestId("edit-description").click();
  await panel().getByRole("textbox", { name: "Description" }).fill(source);
  saved = ok("/cards/", "PATCH");
  await panel().getByRole("button", { name: "Save" }).click();
  await saved;
  const rendered = panel().getByTestId("card-description");
  await expect(rendered.getByRole("heading", { name: "Plan" })).toBeVisible();
  await expect(rendered.locator("strong")).toHaveText("bold");
  await expect(rendered.locator("li")).toHaveCount(2);
  await expect(rendered.locator("script, img")).toHaveCount(0);
  await expect(rendered.getByRole("link", { name: "docs" })).toHaveAttribute("href", "https://example.com/docs");
  await expect(rendered.getByRole("link", { name: "evil" })).toHaveCount(0);
  await expect(rendered).toContainText("<script>window.__xss = 1</script>");
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();

  // Cancel keeps the saved description.
  await panel().getByTestId("edit-description").click();
  await panel().getByRole("textbox", { name: "Description" }).fill("discard me");
  await panel().getByRole("button", { name: "Cancel" }).click();
  await expect(rendered.getByRole("heading", { name: "Plan" })).toBeVisible();
});

test("move and duplicate from the details panel", async () => {
  await cardAction(page, "Move…");
  const move = page.getByTestId("move-form");
  await move.getByRole("combobox", { name: "Move to list" }).click();
  await page.getByRole("option", { name: "Done", exact: true }).click();
  await move.getByRole("combobox", { name: "Position" }).click();
  await page.getByRole("option", { name: "Top", exact: true }).click();
  const moved = waitForMove(page);
  await move.getByRole("button", { name: "Move" }).click();
  expect((await moved).status()).toBe(200);
  await expect(panel().getByText("in list Done · Roadmap")).toBeVisible();
  expect(await cardTitles(page, "Done")).toEqual(["Alpha v2"]);

  await cardAction(page, "Duplicate…");
  const dup = page.getByTestId("duplicate-form");
  await expect(dup.getByLabel("Title of the copy")).toHaveValue("Copy of Alpha v2");
  await dup.getByRole("combobox", { name: "Into list" }).click();
  await page.getByRole("option", { name: "Backlog", exact: true }).click();
  const created = page.waitForResponse((r) => r.url().includes("/duplicate") && r.status() === 201);
  await dup.getByRole("button", { name: "Duplicate" }).click();
  await created;
  await expect(card(page, "Copy of Alpha v2")).toBeVisible();
  expect(await cardTitles(page, "Backlog")).toEqual(["Copy of Alpha v2"]);
});

test("archive with undo, and restore from archived items", async () => {
  const archived = ok("/archive");
  await cardAction(page, "Archive card");
  await archived;
  await expect(panel()).toBeHidden();
  expect(await cardTitles(page, "Done")).toEqual([]);
  const restored = ok("/restore");
  await page.getByRole("button", { name: "Undo" }).click();
  await restored;
  await expect.poll(() => cardTitles(page, "Done")).toEqual(["Alpha v2"]);

  await card(page, "Alpha v2").click();
  await cardAction(page, "Archive card");
  await expect(panel()).toBeHidden();
  // Dismiss the "Card archived / Undo" notification first: dismissing it later
  // (for the screenshot) would be a click outside the panel and close it.
  await clearToasts(page);
  await page.getByTestId("open-archived").click();
  const sheet = page.getByTestId("archived-sheet");
  const row = sheet.locator('[data-testid="archived-card"][data-title="Alpha v2"]');
  await expect(row).toBeVisible();
  await screenshot(page, "desktop-archived-items.png");
  const back = ok("/restore");
  await row.getByRole("button", { name: "Restore card Alpha v2" }).click();
  await back;
  await expect(row).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect.poll(() => cardTitles(page, "Done")).toEqual(["Alpha v2"]);
  await page.reload();
  await expect.poll(() => cardTitles(page, "Done")).toEqual(["Alpha v2"]);
});

test("lists: rename, reorder (mouse and keyboard), archive and restore with cards", async () => {
  await lane(page, "Doing").getByTestId("list-menu").click();
  await page.getByRole("menuitem", { name: "Rename list" }).click();
  const input = lane(page, "Doing").getByLabel("List name");
  await input.fill("In progress");
  const renamed = ok("/lists/", "PATCH");
  await input.press("Enter");
  await renamed;
  await expect(lane(page, "In progress")).toBeVisible();

  // Mouse: drag "Done" by its handle before "Backlog".
  let moved = ok("/move");
  await mouseDrag(page, lane(page, "Done").getByTestId("list-handle"), lane(page, "Backlog").getByTestId("list-handle"));
  await moved;
  await expect.poll(laneOrder).toEqual(["Done", "Backlog", "In progress"]);
  // Card order inside lists is untouched by list moves.
  expect(await cardTitles(page, "In progress")).toEqual(["Beta"]);

  // Keyboard: pick up "Done", move one place right, drop.
  await lane(page, "Done").getByTestId("list-handle").focus();
  moved = ok("/move");
  await page.keyboard.press("Space");
  await page.waitForTimeout(200);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(300);
  await page.keyboard.press("Space");
  await moved;
  await expect.poll(laneOrder).toEqual(["Backlog", "Done", "In progress"]);
  await page.reload();
  await expect.poll(laneOrder).toEqual(["Backlog", "Done", "In progress"]);

  // Archive "In progress" (with its card) and restore it.
  await lane(page, "In progress").getByTestId("list-menu").click();
  const archived = ok("/archive");
  await page.getByRole("menuitem", { name: "Archive list" }).click();
  await archived;
  await expect(lane(page, "In progress")).toHaveCount(0);
  await page.getByTestId("open-archived").click();
  const sheet = page.getByTestId("archived-sheet");
  await sheet.getByRole("tab", { name: "Lists" }).click();
  const row = sheet.locator('[data-testid="archived-list"][data-title="In progress"]');
  await expect(row).toContainText("1 card");
  const restored = ok("/restore");
  await row.getByRole("button", { name: "Restore list In progress" }).click();
  await restored;
  await page.keyboard.press("Escape");
  await expect.poll(laneOrder).toEqual(["Backlog", "Done", "In progress"]);
  expect(await cardTitles(page, "In progress")).toEqual(["Beta"]);
});

test("archived items: tabs with counts, list restore with its cards, card restore into a chosen list", async () => {
  const sheet = page.getByTestId("archived-sheet");
  const cardsTab = sheet.getByRole("tab", { name: /Cards/ });
  const listsTab = sheet.getByRole("tab", { name: /Lists/ });
  const gamma = sheet.locator('[data-testid="archived-card"][data-title="Gamma"]');
  const list = sheet.locator('[data-testid="archived-list"][data-title="In progress"]');
  const openSheet = async () => {
    await page.getByTestId("open-archived").click();
    await expect(sheet).toBeVisible();
  };
  const closeSheet = async () => {
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  };
  const archiveGammaAndList = async () => {
    await card(page, "Gamma").click();
    let done = ok("/archive");
    await cardAction(page, "Archive card");
    await done;
    await expect(panel()).toBeHidden();
    await lane(page, "In progress").getByTestId("list-menu").click();
    done = ok("/archive");
    await page.getByRole("menuitem", { name: "Archive list" }).click();
    await done;
    await expect(lane(page, "In progress")).toHaveCount(0);
  };

  // Nothing archived: each tab says so, with a zero count. (This also caches
  // the empty answer, which must not hide items archived afterwards.)
  await openSheet();
  await expect(cardsTab).toContainText("0");
  await expect(sheet.getByText("No archived cards")).toBeVisible();
  await listsTab.click();
  await expect(listsTab).toContainText("0");
  await expect(sheet.getByText("No archived lists")).toBeVisible();
  await closeSheet();

  await addCards("In progress", ["Gamma", "Delta"]);
  expect(await cardTitles(page, "In progress")).toEqual(["Beta", "Gamma", "Delta"]);
  await archiveGammaAndList();

  await openSheet();
  await expect(cardsTab).toContainText("1");
  await expect(listsTab).toContainText("1");
  await expect(gamma).toContainText("In progress");
  await expect(gamma).toContainText("List archived");
  await expect(gamma.getByLabel("Restore into")).toBeVisible();
  await expect(gamma.locator("time")).toHaveAttribute("datetime", /^\d{4}-/);
  await screenshot(page, "desktop-archived-items.png");
  await listsTab.click();
  await expect(list).toContainText("2 cards");
  await expect(list.locator("time")).toBeVisible();
  await screenshot(page, "desktop-archived-lists.png");

  // Restoring the list brings it and its two active cards back at once, in order.
  let done = ok("/restore");
  await list.getByRole("button", { name: "Restore list In progress" }).click();
  await done;
  await expect(page.getByText("List “In progress” restored.")).toBeVisible();
  await expect(list).toHaveCount(0);
  await expect(listsTab).toContainText("0");
  await expect(sheet.getByText("No archived lists")).toBeVisible();
  await expect.poll(() => cardTitles(page, "In progress")).toEqual(["Beta", "Delta"]);
  await expect.poll(laneOrder).toEqual(["Backlog", "Done", "In progress"]);
  // Gamma was archived on its own: it stays archived, no longer flagged.
  await cardsTab.click();
  await expect(cardsTab).toContainText("1");
  await expect(gamma).not.toContainText("List archived");
  await expect(gamma.getByLabel("Restore into")).toHaveCount(0);
  done = ok("/restore");
  await gamma.getByRole("button", { name: "Restore card Gamma" }).click();
  await done;
  await expect(cardsTab).toContainText("0");
  await expect(sheet.getByText("No archived cards")).toBeVisible();
  await expect.poll(() => cardTitles(page, "In progress")).toEqual(["Beta", "Gamma", "Delta"]);
  await closeSheet();

  // A card whose list is archived goes into the list chosen for it.
  await archiveGammaAndList();
  await openSheet();
  await gamma.getByRole("combobox", { name: "Restore into" }).click();
  await page.getByRole("option", { name: "Done", exact: true }).click();
  done = ok("/restore");
  await gamma.getByRole("button", { name: "Restore card Gamma" }).click();
  await done;
  await expect.poll(() => cardTitles(page, "Done")).toEqual(["Alpha v2", "Gamma"]);
  await listsTab.click();
  done = ok("/restore");
  await list.getByRole("button", { name: "Restore list In progress" }).click();
  await done;
  await expect(list).toHaveCount(0);
  await closeSheet();
  await expect.poll(() => cardTitles(page, "In progress")).toEqual(["Beta", "Delta"]);
  await page.reload();
  await expect.poll(laneOrder).toEqual(["Backlog", "Done", "In progress"]);
  expect(await cardTitles(page, "In progress")).toEqual(["Beta", "Delta"]);
  expect(await cardTitles(page, "Done")).toEqual(["Alpha v2", "Gamma"]);
});

test("board backgrounds: categories, thumbnails, live preview, cancel, keyboard, save and reset", async () => {
  const surface = page.getByTestId("board-surface");
  const settings = page.getByTestId("board-settings");
  const open = async () => {
    await page.getByTestId("open-board-settings").click();
    await expect(settings).toBeVisible();
  };
  // New boards start on the default background.
  await expect(surface).toHaveAttribute("data-background", "nordic-blue");
  await open();
  await expect(settings.getByTestId("background-selected")).toHaveText("Selected: Nordic Blue");
  await expect(settings.getByRole("tab", { name: "Gradients" })).toHaveAttribute("aria-selected", "true");

  // Four categories of eight presets, each thumbnail painted with its own style.
  const expected = { Solid: /^rgb/, Gradients: /linear-gradient.*linear-gradient/, Abstract: /radial-gradient|url\(|repeating-linear-gradient|linear-gradient.*linear-gradient/, Classic: /linear-gradient.*linear-gradient/ };
  for (const [tab, pattern] of Object.entries(expected)) {
    await settings.getByRole("tab", { name: tab }).click();
    const radios = settings.getByRole("radiogroup", { name: tab }).getByRole("radio");
    await expect(radios).toHaveCount(8);
    const painted = await settings
      .getByRole("radiogroup", { name: tab })
      .locator(".board-surface")
      .evaluateAll((els) =>
        els.map((e) => {
          const cs = getComputedStyle(e);
          const box = e.getBoundingClientRect();
          return { image: cs.backgroundImage, color: cs.backgroundColor, w: box.width, h: box.height };
        }),
      );
    expect(painted).toHaveLength(8);
    for (const p of painted) {
      expect(p.w).toBeGreaterThan(40);
      expect(p.h).toBeGreaterThan(40);
      expect(tab === "Solid" ? p.color : p.image).toMatch(pattern);
    }
  }

  // Live preview: the board itself and the miniature show the choice before saving.
  await settings.getByRole("tab", { name: "Abstract" }).click();
  await settings.getByRole("radio", { name: "Blueprint" }).click();
  await expect(settings.getByRole("radio", { name: "Blueprint" })).toHaveAttribute("aria-checked", "true");
  await expect(surface).toHaveAttribute("data-background", "blueprint");
  await expect(settings.getByTestId("background-preview")).toHaveAttribute("data-background", "blueprint");
  await expect(settings.getByTestId("background-selected")).toHaveText("Selected: Blueprint");
  await screenshot(page, "desktop-board-settings.png");

  // Cancel (button or Escape) puts the saved background back and sends nothing.
  const patches: string[] = [];
  const onRequest = (r: { method: () => string; url: () => string }) => {
    if (r.method() === "PATCH") patches.push(r.url());
  };
  page.on("request", onRequest);
  await settings.getByRole("button", { name: "Cancel" }).click();
  await expect(settings).toBeHidden();
  await expect(surface).toHaveAttribute("data-background", "nordic-blue");
  await open();
  await settings.getByRole("tab", { name: "Solid" }).click();
  await settings.getByRole("radio", { name: "Graphite" }).click();
  await expect(surface).toHaveAttribute("data-background", "graphite");
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await expect(surface).toHaveAttribute("data-background", "nordic-blue");
  page.off("request", onRequest);
  expect(patches).toEqual([]);

  // Keyboard: arrows move through a category and select; Save persists.
  await open();
  await settings.getByRole("tab", { name: "Solid" }).click();
  await settings.getByRole("radio", { name: "Midnight Navy" }).focus();
  for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowRight");
  await expect(settings.getByRole("radio", { name: "Soft Ivory" })).toBeFocused();
  await expect(settings.getByRole("radio", { name: "Soft Ivory" })).toHaveAttribute("aria-checked", "true");
  await expect(surface).toHaveAttribute("data-background", "soft-ivory");
  let saved = ok("/boards/", "PATCH");
  await settings.getByRole("button", { name: "Save" }).click();
  await saved;
  await expect(settings).toBeHidden();
  await expect(surface).toHaveAttribute("data-background", "soft-ivory");
  await page.reload();
  await expect(page.getByTestId("board-surface")).toHaveAttribute("data-background", "soft-ivory");
  await screenshot(page, "desktop-background-soft-ivory.png");

  // Reset chooses the default (saved only with Save).
  await open();
  await expect(settings.getByRole("tab", { name: "Solid" })).toHaveAttribute("aria-selected", "true");
  await settings.getByTestId("background-reset").click();
  await expect(settings.getByTestId("background-selected")).toHaveText("Selected: Nordic Blue");
  await expect(settings.getByRole("radio", { name: "Nordic Blue" })).toHaveAttribute("aria-checked", "true");
  await expect(settings.getByTestId("background-reset")).toBeDisabled();
  await expect(surface).toHaveAttribute("data-background", "nordic-blue");
  saved = ok("/boards/", "PATCH");
  await settings.getByRole("button", { name: "Save" }).click();
  await saved;
  await page.reload();
  await expect(page.getByTestId("board-surface")).toHaveAttribute("data-background", "nordic-blue");
});

test("board settings, background, favourite and search", async () => {
  await page.getByTestId("open-board-settings").click();
  const dialog = page.getByTestId("board-settings");
  await dialog.getByLabel("Board title").fill("Roadmap 2027");
  await dialog.getByLabel("Description").fill("Plans for next year");
  // The Phase 1B palette is still offered (backward compatibility).
  await dialog.getByRole("tab", { name: "Classic" }).click();
  await dialog.getByRole("radio", { name: "Moss" }).click();
  await expect(dialog.getByRole("radio", { name: "Moss" })).toHaveAttribute("aria-checked", "true");
  const saved = ok("/boards/", "PATCH");
  await dialog.getByRole("button", { name: "Save" }).click();
  await saved;
  await expect(page.getByRole("heading", { name: "Roadmap 2027", level: 1 })).toBeVisible();
  await expect(page.getByTestId("board-surface")).toHaveAttribute("data-background", "moss");

  const starred = ok("/favorite", "PUT");
  await page.getByTestId("board-star").click();
  await starred;
  await expect(page.getByTestId("board-star")).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("link", { name: "All boards" }).click();
  const starredSection = page.getByRole("region", { name: "Starred" }).or(page.locator("section[aria-labelledby=starred-boards]"));
  await expect(starredSection.locator('[data-board-title="Roadmap 2027"]')).toBeVisible();
  await screenshot(page, "desktop-workspace-starred.png");

  const search = page.getByLabel("Search boards");
  await search.fill("2027");
  await expect(page.locator('section[aria-labelledby=all-boards] [data-testid="board-tile"]')).toHaveCount(1);
  await search.fill("zzz");
  await expect(page.getByText("No boards match “zzz”.")).toBeVisible();
  await search.fill("");

  const unstarred = ok("/favorite", "DELETE");
  await starredSection.locator('[data-board-title="Roadmap 2027"]').getByTestId("tile-star").click();
  await unstarred;
  await expect(page.locator("section[aria-labelledby=starred-boards]")).toHaveCount(0);
});

test("board archive, restore and permanent deletion with typed confirmation", async () => {
  await page.getByRole("button", { name: "New board" }).click();
  await page.getByLabel("Board title").fill("Temp board");
  await page.getByRole("button", { name: "Create board" }).click();
  await expect(page.getByRole("heading", { name: "Temp board", level: 1 })).toBeVisible();
  await page.getByTestId("open-board-settings").click();
  await page.getByTestId("board-settings").getByRole("button", { name: "Archive board" }).click();
  await expect(page.getByRole("heading", { name: "Ops Team", level: 1 })).toBeVisible();
  await expect(page.locator('[data-testid="board-tile"][data-board-title="Temp board"]')).toHaveCount(0);

  await page.getByTestId("toggle-archived-boards").click();
  const row = page.locator('[data-testid="archived-board"][data-board-title="Temp board"]');
  await row.getByRole("button", { name: "Restore" }).click();
  await expect(row).toHaveCount(0);
  await page.getByTestId("toggle-archived-boards").click();
  await expect(page.locator('[data-testid="board-tile"][data-board-title="Temp board"]')).toBeVisible();

  // Archive again via the API path used by settings, then delete for real.
  await page.locator('[data-testid="board-tile"][data-board-title="Temp board"] a').click();
  await page.getByTestId("open-board-settings").click();
  await page.getByTestId("board-settings").getByRole("button", { name: "Archive board" }).click();
  await page.getByTestId("toggle-archived-boards").click();
  await row.getByRole("button", { name: "Delete permanently" }).click();
  const dialog = page.getByTestId("delete-board-dialog");
  const confirm = dialog.getByRole("button", { name: "Delete permanently" });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel("Board title").fill("temp board");
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel("Board title").fill("Temp board");
  await expect(confirm).toBeEnabled();
  const deleted = page.waitForResponse((r) => r.request().method() === "DELETE" && r.status() === 204);
  await confirm.click();
  await deleted;
  await expect(row).toHaveCount(0);
  await expect(page.getByText("No archived boards.")).toBeVisible();
  await page.getByTestId("toggle-archived-boards").click();
});

test("closing card details keeps the board's scroll position and returns focus to the card", async () => {
  await page.goto(boardUrl.replace(/\/b\/.*$/, ""));
  await page.getByRole("button", { name: "New board" }).click();
  await page.getByLabel("Board title").fill("Wide board");
  await page.getByRole("button", { name: "Create board" }).click();
  await expect(page.getByRole("heading", { name: "Wide board", level: 1 })).toBeVisible();
  await addLists(["L1", "L2", "L3", "L4", "L5", "L6", "L7", "L8", "L9"]);
  await addCards(
    "L9",
    Array.from({ length: 14 }, (_, i) => `Card ${i + 1}`),
  );
  const scroller = page.getByTestId("board-canvas");
  const column = lane(page, "L9").locator("ol");
  await scroller.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  await column.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(200);
  const position = async () => ({
    x: Math.round(await scroller.evaluate((el) => Math.abs(el.scrollLeft))),
    y: Math.round(await column.evaluate((el) => el.scrollTop)),
  });
  const before = await position();
  expect(before.x).toBeGreaterThan(200);
  expect(before.y).toBeGreaterThan(50);
  const last = card(page, "Card 14");

  for (const how of ["Escape", "close button", "browser Back", "keyboard"] as const) {
    if (how === "keyboard") {
      await last.focus();
      await page.keyboard.press("Enter");
    } else {
      await last.click();
    }
    await expect(panel()).toBeVisible();
    await expect(panel().getByRole("heading", { name: "Card 14" })).toBeVisible();
    if (how === "close button") await panel().getByRole("button", { name: "Close" }).click();
    else if (how === "browser Back") await page.goBack();
    else await page.keyboard.press("Escape");
    await expect(panel()).toBeHidden();
    await expect(last, how).toBeFocused();
    expect(await position(), how).toEqual(before);
  }
});

test("boards keep independent backgrounds (example boards in several styles)", async () => {
  const ws = boardUrl.match(/\/w\/([^/]+)/)![1]!;
  const examples: [string, string][] = [
    ["Product roadmap", "ocean-horizon"],
    ["Release plan", "blueprint"],
    ["Design review", "layered-shapes"],
    ["Quarterly goals", "midnight-navy"],
  ];
  for (const [title, background] of examples) {
    const { board } = await apiCall<{ board: { id: string } }>(page, "POST", `/api/workspaces/${ws}/boards`, { title, background });
    const base = `/api/workspaces/${ws}/boards/${board.id}`;
    for (const [name, cards] of [
      ["To do", ["Draft the brief", "Collect feedback", "Plan the review"]],
      ["In progress", ["Write the summary", "Update the timeline"]],
      ["Done", ["Kick-off meeting"]],
    ] as const) {
      const { list } = await apiCall<{ list: { id: string } }>(page, "POST", `${base}/lists`, { title: name });
      for (const c of cards) await apiCall(page, "POST", `${base}/lists/${list.id}/cards`, { title: c });
    }
  }
  await page.goto(boardUrl.replace(/\/b\/.*$/, ""));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Ops Team", level: 1 })).toBeVisible();
  // Each tile shows its own board's background; earlier boards are unchanged.
  for (const [title, background] of [...examples, ["Wide board", "nordic-blue"], ["Roadmap 2027", "moss"]]) {
    await expect(page.locator(`[data-testid="board-tile"][data-board-title="${title}"] .board-surface`).first()).toHaveAttribute(
      "data-background",
      background,
    );
  }
  await screenshot(page, "desktop-workspace-backgrounds.png");
  for (const [title, background] of examples) {
    await page.locator(`[data-testid="board-tile"][data-board-title="${title}"] a`).first().click();
    await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
    await expect(page.getByTestId("board-surface")).toHaveAttribute("data-background", background);
    await expect(page.getByTestId("lane")).toHaveCount(3);
    await screenshot(page, `desktop-background-${background}.png`);
    await page.getByRole("link", { name: "All boards" }).click();
  }
  // The same boards in the dark theme stay readable (dimmed backgrounds).
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("menuitemradio", { name: "Dark" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).toHaveClass(/dark/);
  for (const title of ["Design review", "Release plan"]) {
    await page.locator(`[data-testid="board-tile"][data-board-title="${title}"] a`).first().click();
    await expect(page.getByTestId("lane")).toHaveCount(3);
    await screenshot(page, `desktop-background-${title === "Design review" ? "layered-shapes" : "blueprint"}-dark.png`);
    await page.getByRole("link", { name: "All boards" }).click();
  }
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("menuitemradio", { name: "System" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

test("workspace switching, archive (read-only) and restore", async () => {
  const rail = page.locator("aside");
  await rail.getByRole("link", { name: "Studio" }).click();
  await expect(page.getByRole("heading", { name: "Studio", level: 1 })).toBeVisible();
  await rail.getByRole("link", { name: "Ops Team" }).click();
  await expect(page.getByRole("heading", { name: "Ops Team", level: 1 })).toBeVisible();

  await page.getByTestId("open-workspace-settings").click();
  const archived = ok("/archive");
  await page.getByTestId("workspace-settings").getByRole("button", { name: "Archive workspace" }).click();
  await archived;
  await expect(page.getByText("This workspace is archived.")).toBeVisible();
  await expect(rail.getByTestId("archived-workspaces").getByRole("link", { name: "Ops Team" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New board" })).toHaveCount(0);
  // Read-only board: content visible, no editing controls, no dragging handles.
  await page.goto(boardUrl);
  await expect(page.getByRole("heading", { name: "Roadmap 2027", level: 1 })).toBeVisible();
  await expect(card(page, "Alpha v2")).toBeVisible();
  await expect(page.getByTestId("add-card")).toHaveCount(0);
  await expect(page.getByTestId("list-handle")).toHaveCount(0);
  await card(page, "Alpha v2").click();
  await expect(panel()).toBeVisible();
  await expect(panel().getByRole("button", { name: "Edit title" })).toHaveCount(0);
  await expect(panel().getByTestId("card-actions")).toHaveCount(0);
  await expect(panel().getByTestId("bar-add")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.getByRole("link", { name: "All boards" }).click();
  const restored = ok("/restore");
  await page.getByRole("button", { name: "Restore workspace" }).click();
  await restored;
  await expect(page.getByRole("button", { name: "New board" })).toBeVisible();
  await expect(rail.getByTestId("active-workspaces").getByRole("link", { name: "Ops Team" })).toBeVisible();
});
