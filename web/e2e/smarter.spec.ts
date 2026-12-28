// v0.6.0 "Smarter Kanban", used as people use it: checklist items that tell the
// person responsible, items that become cards, linked cards with a preview, what
// waits for what, and the lines on the Timeline. Each test makes its own
// workspace with made-up people, so none depends on another.
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, BASE_URL } from "./env";
import { apiCall, card, choose, screenshot, signIn } from "./helpers";
import { axe, join, make, noon, noSideways, ok, panelOf, type Id } from "./kit";

test.use({ actionTimeout: 10_000 });

test("a checklist item tells its person, leads to itself, reminds, and becomes a card", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Follow-up team", ["Payment integration"]);
  const sam = await join(page, browser, m.ws, "Sam Rivera");
  const { id: list } = await apiCall<Id>(page, "POST", `${m.C("Payment integration")}/checklists`, { title: "Before launch" });
  // Enough above it that the item has to be scrolled to.
  for (let i = 1; i <= 24; i++) await apiCall(page, "POST", `${m.C("Payment integration")}/checklists/${list}/items`, { text: `Step ${i}` });
  const { id: item } = await apiCall<Id>(page, "POST", `${m.C("Payment integration")}/checklists/${list}/items`, { text: "Review payment requirements" });

  await page.goto(m.url("Payment integration"));
  const row = panelOf(page).locator(`[data-item-id="${item}"]`);
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  await row.getByTestId("item-person").click();
  let saved = ok(page, "/checklist-items/", "PATCH");
  await page.getByTestId("item-person-popover").getByText("Sam Rivera").click();
  await saved;

  // Sam's bell: who, what, where; choosing it shows the item itself.
  await expect(sam.page.getByTestId("notification-bell")).toHaveAccessibleName(/1/, { timeout: 15_000 });
  await sam.page.getByTestId("notification-bell").click();
  const note = sam.page.getByTestId("notification").first();
  await expect(note).toContainText("assigned you “Review payment requirements” in Payment integration");
  await expect(note).toContainText("Website launch");
  await note.click();
  const theirs = panelOf(sam.page).locator(`[data-item-id="${item}"]`);
  await expect(theirs).toHaveAttribute("data-found", "");
  await expect(theirs).toBeInViewport();
  expect(sam.page.url()).toContain(m.cards["Payment integration"]!);
  await screenshot(sam.page, "smarter-item-found.png");
  await expect(theirs).not.toHaveAttribute("data-found", "", { timeout: 10_000 });

  // A deadline with a reminder, in the picker that was there before.
  await row.getByTestId("item-due").click();
  const due = page.getByTestId("item-due-popover");
  await expect(due.getByTestId("item-reminder")).toContainText("None");
  await apiCall(page, "PATCH", `${m.C("Payment integration")}/checklist-items/${item}`, { due_at: noon(3), reminder_minutes: 60 });
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(row.getByTestId("item-reminder-mark")).toBeVisible();
  await row.getByTestId("item-due").click();
  await expect(due.getByTestId("item-reminder")).toContainText("1 hour before");
  saved = ok(page, "/checklist-items/", "PATCH");
  await choose(due.getByTestId("item-reminder"), { label: "1 week before" });
  await due.getByRole("button", { name: "Save" }).click();
  await saved;

  // It grew: now it is a card of its own, and the item is a link to it.
  await row.getByTestId("item-menu").click();
  await page.getByTestId("item-convert").click();
  const form = page.getByTestId("convert-form");
  await expect(form.getByTestId("convert-title")).toHaveValue("Review payment requirements");
  await expect(form.getByTestId("convert-person")).toBeChecked();
  await expect(form).toContainText("The item stays in this checklist as a link to the card.");
  expect(await axe(page, '[data-testid="item-convert-popover"]')).toEqual([]);
  await screenshot(page, "smarter-convert.png");
  await choose(form.getByTestId("convert-list"), { label: "Doing" });
  saved = ok(page, `/checklist-items/${item}/card`);
  await form.getByTestId("convert-save").dblclick();
  await saved;
  await expect(row.getByTestId("item-card")).toBeVisible();
  const { board } = await apiCall<{ board: { cards: { title: string; assignees?: Id[]; due_at?: string }[] } }>(page, "GET", m.B);
  const made = board.cards.filter((c) => c.title === "Review payment requirements");
  expect(made).toHaveLength(1);
  expect(made[0]!.due_at).toBeTruthy();

  // Finishing the card ticks the item.
  await row.getByTestId("item-card").getByRole("button").click();
  await expect(panelOf(page)).toContainText("Review payment requirements");
  await expect(panelOf(page).getByTestId("relation-item_of")).toContainText("Payment integration");
  saved = ok(page, "/dates", "PUT");
  await panelOf(page).getByTestId("card-complete").click();
  await saved;
  await panelOf(page).getByTestId("relation-item_of").getByTestId("relation-open").click();
  await page.getByTestId("card-preview-open").click();
  await expect(panelOf(page).getByTestId("checklist-progress")).toHaveAccessibleName("1 of 25 items done");

  // Fewer notices, when somebody wants fewer.
  await sam.page.keyboard.press("Escape");
  await sam.page.getByTestId("notification-bell").click();
  saved = ok(sam.page, "/notifications/preferences", "PUT");
  await sam.page.getByTestId("notify-items").click();
  await saved;
  await sam.close();
});

test("cards are linked, looked at and unlinked; a private board stays private", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Links team", ["Develop landing page", "Approve design", "Landing page (again)", "Write copy"]);
  const sam = await join(page, browser, m.ws, "Sam Rivera");
  await apiCall(page, "PATCH", `${m.B}/extensions/dependencies`, { enabled: true });
  await apiCall(page, "PUT", `${m.C("Approve design")}/dates`, { start_at: null, due_at: noon(6), due_complete: false, reminder_minutes: null });
  await apiCall(page, "PUT", `${m.C("Develop landing page")}/dates`, { start_at: noon(1), due_at: noon(4), due_complete: false, reminder_minutes: null });
  await apiCall(page, "PUT", `${m.C("Develop landing page")}/assignees/${sam.id}`, {});
  const secret = (await apiCall<{ board: Id }>(page, "POST", `/api/workspaces/${m.ws}/boards`, { title: "Salaries" })).board.id;
  const S = `/api/workspaces/${m.ws}/boards/${secret}`;
  const sl = (await apiCall<{ list: Id }>(page, "POST", `${S}/lists`, { title: "Private" })).list.id;
  await apiCall(page, "POST", `${S}/lists/${sl}/cards`, { title: "Secret budget plan" });
  await apiCall(page, "PATCH", S, { visibility: "private", expected_version: 1 });

  await page.goto(m.url("Develop landing page"));
  const panel = panelOf(page);
  await expect(panel).toBeVisible();
  // Nothing about links on a card that has none.
  await expect(panel.getByTestId("card-relations")).toHaveCount(0);

  const link = async (relation: string, words: string, title: string) => {
    await panel.getByTestId("bar-add").click();
    await page.getByTestId("add-link").click();
    const form = page.getByTestId("link-card-form");
    if (relation) await choose(form.getByTestId("link-relation"), { label: relation });
    await form.getByTestId("link-search").fill(words);
    const saved = page.waitForResponse((r) => /\/(links|blockers\/)/.test(r.url()) && r.request().method() !== "GET" && r.ok(), { timeout: 15_000 });
    await form.getByTestId("link-option").filter({ hasText: title }).click();
    await saved;
    await expect(form).toHaveCount(0);
  };
  // The keyboard gets there too: the search has the focus, and Escape closes.
  await panel.getByTestId("bar-add").click();
  await page.getByTestId("add-link").click();
  await expect(page.getByTestId("link-search")).toBeFocused();
  await expect(page.getByTestId("link-option").filter({ hasText: "Develop landing page" })).toHaveCount(0);
  expect(await axe(page, '[data-testid="link-card-form"]')).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("link-card-form")).toHaveCount(0);

  await link("", "copy", "Write copy");
  await link("is blocked by", "approve", "Approve design");
  await link("has a duplicate", "again", "Landing page (again)");
  await link("", "secret", "Secret budget plan");
  await expect(panel.getByTestId("relation-blocked_by")).toContainText("Approve design");
  await expect(panel.getByTestId("relation-conflict")).toContainText("It is due after this card is.");
  await expect(panel.getByTestId("relations-blocked")).toBeVisible();
  await expect(panel.getByTestId("relation-related").getByTestId("relation-card")).toHaveCount(2);
  await panel.getByTestId("card-relations").scrollIntoViewIfNeeded();
  await screenshot(page, "smarter-relationships.png");

  // Sam sees the links, but not that there is a card on a board they can't open.
  await sam.page.goto(m.url("Develop landing page"));
  await expect(panelOf(sam.page).getByTestId("relation-related")).toContainText("Write copy");
  await expect(panelOf(sam.page)).not.toContainText("Secret budget plan");

  // A look at a card without leaving this one.
  const row = panel.getByTestId("relation-blocked_by").getByTestId("relation-open");
  await row.focus();
  await page.keyboard.press("Enter");
  const preview = page.getByTestId("card-preview");
  await expect(preview).toContainText("Approve design");
  await expect(preview).toContainText("To do");
  expect(await axe(page, '[data-testid="card-preview"]')).toEqual([]);
  await screenshot(page, "smarter-preview.png");
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(row).toBeFocused();
  await expect(panel).toBeVisible();

  // Completing work that still waits asks first.
  page.once("dialog", (d) => {
    expect(d.message()).toContain("“Approve design”");
    void d.dismiss();
  });
  await panel.getByTestId("card-complete").click();
  await expect(panel.getByTestId("relations-blocked")).toBeVisible();

  // The blocker is done: the waiting card is free, and Sam hears about it.
  await apiCall(page, "PUT", `${m.C("Approve design")}/dates`, { start_at: null, due_at: noon(6), due_complete: true, reminder_minutes: null });
  await expect(panel.getByTestId("relations-blocked")).toHaveCount(0, { timeout: 15_000 });
  await sam.page.keyboard.press("Escape");
  await sam.page.getByTestId("notification-bell").click();
  await expect(sam.page.getByTestId("notification").filter({ hasText: "“Approve design” is complete. You can now continue “Develop landing page”." })).toHaveCount(1, { timeout: 15_000 });

  // The other side of a link shows it as well, and a link can go again.
  await panel.getByTestId("relation-has_duplicate").getByTestId("relation-open").click();
  await page.getByTestId("card-preview-open").click();
  await expect(panel.getByTestId("relation-duplicate_of")).toContainText("Develop landing page");
  const gone = ok(page, "/links", "DELETE");
  await panel.getByTestId("relation-remove").click();
  await gone;
  await expect(panel.getByTestId("card-relations")).toHaveCount(0);
  await sam.close();
});

test("the Timeline shows what waits for what, when asked", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Timeline team", ["Design", "Build", "Test", "Someday", "Announce"]);
  await page.goto(`${m.board}?view=timeline`);
  const plan: [string, number, number][] = [["Design", 0, 3], ["Build", 5, 9], ["Test", 7, 11], ["Announce", 14, 15]];
  for (const [c, from, to] of plan) await apiCall(page, "PUT", `${m.C(c)}/dates`, { start_at: noon(from), due_at: noon(to), due_complete: false, reminder_minutes: null });
  // Without the extension there is nothing to switch on.
  await expect(page.getByTestId("timeline-view")).toBeVisible();
  await expect(page.getByTestId("timeline-show-deps")).toHaveCount(0);
  await apiCall(page, "PATCH", `${m.B}/extensions/dependencies`, { enabled: true });
  const waits = (a: string, b: string) => apiCall(page, "PUT", `${m.C(a)}/blockers/${m.cards[b]}`);
  await waits("Build", "Design");
  await waits("Test", "Build");
  await waits("Announce", "Someday");
  await page.reload();
  await expect(page.getByTestId("timeline-lines")).toHaveCount(0);
  await page.getByTestId("timeline-show-deps").click();
  await expect(page.getByTestId("timeline-line")).toHaveCount(2);
  await expect(page.locator('[data-testid="timeline-line"][data-conflict="start"]')).toHaveCount(1);

  // A line starts at the end of one bar and arrives at the start of the other.
  const bar = async (title: string) => (await page.getByTestId("timeline-bar").filter({ hasText: title }).boundingBox())!;
  const [d, b] = [await bar("Design"), await bar("Build")];
  const line = (await page.locator('[data-testid="timeline-line"]:not([data-conflict])').boundingBox())!;
  expect(Math.abs(line.x - (d.x + d.width))).toBeLessThanOrEqual(3);
  expect(Math.abs(line.x + line.width - b.x)).toBeLessThanOrEqual(8);
  expect(Math.abs(line.y - (d.y + d.height / 2))).toBeLessThanOrEqual(4);

  // In words, with the card that has no dates; choosing one points out its lines.
  await page.getByTestId("timeline-deps-toggle").click();
  await expect(page.getByTestId("timeline-dep")).toHaveCount(3);
  await expect(page.getByTestId("timeline-deps")).toContainText("Announce waits for Someday (no dates)");
  await expect(page.getByTestId("timeline-dep").first()).toContainText("It starts before the card it waits for is due.");
  await page.getByTestId("timeline-dep").filter({ hasText: "Test waits for Build" }).click();
  await expect(page.locator('[data-testid="timeline-line"][data-active]')).toHaveCount(1);
  expect(await axe(page, '[data-testid="timeline-view"]')).toEqual([]);
  await screenshot(page, "smarter-timeline.png");

  // Dates that fit after all: the line isn't red any more.
  await apiCall(page, "PUT", `${m.C("Test")}/dates`, { start_at: noon(10), due_at: noon(12), due_complete: false, reminder_minutes: null });
  await expect(page.locator('[data-testid="timeline-line"][data-conflict]')).toHaveCount(0, { timeout: 15_000 });
  for (const scale of ["Days", "Months"]) {
    await page.getByRole("button", { name: scale, exact: true }).click();
    await expect(page.getByTestId("timeline-line")).toHaveCount(2);
  }
  // Remembered on this device; never on the board itself.
  await page.goto(m.board);
  await expect(card(page, "Build")).toBeVisible();
  await expect(page.getByTestId("timeline-lines")).toHaveCount(0);
});

test("on a phone: linking, the preview and converting fit and work by touch", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Phone team", ["Order the flyers", "Choose a printer"]);
  await apiCall(page, "PATCH", `${m.B}/extensions/dependencies`, { enabled: true });
  const { id: list } = await apiCall<Id>(page, "POST", `${m.C("Order the flyers")}/checklists`, { title: "Steps" });
  await apiCall(page, "POST", `${m.C("Order the flyers")}/checklists/${list}/items`, { text: "Ask three printers for a price and compare what they offer" });
  for (const width of [320, 390]) {
    const p = await join(page, browser, m.ws, `Phone ${width}`, { viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
    await p.page.goto(m.url("Order the flyers"));
    const panel = panelOf(p.page);
    if (width === 320) {
      await panel.getByTestId("bar-add").tap();
      await p.page.getByTestId("add-link").tap();
      await choose(p.page.getByTestId("link-relation"), { label: "is blocked by" });
      await p.page.getByTestId("link-search").fill("printer");
      await noSideways(p.page);
      await p.page.getByTestId("link-option").first().tap();
    }
    const open = panel.getByTestId("relation-open");
    await open.scrollIntoViewIfNeeded();
    expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(43);
    await open.tap();
    const sheet = p.page.getByTestId("card-preview");
    await expect(sheet).toContainText("Choose a printer");
    await noSideways(p.page);
    await screenshot(p.page, `smarter-phone-preview-${width}.png`);
    await p.page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await panel.getByTestId("item-menu").tap();
    await p.page.getByTestId("item-convert").tap();
    await expect(p.page.getByTestId("convert-form")).toBeVisible();
    await noSideways(p.page);
    await screenshot(p.page, `smarter-phone-convert-${width}.png`);
    await p.close();
  }
});

test("search finds comments, attachments and checklist items, and opens the card right there", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Search team", ["Autumn catalogue", "Printer contract"]);
  const C = m.C("Autumn catalogue");
  const first = await apiCall<Id>(page, "POST", `${C}/comments`, { body: "The **photographer** needs two more days for the walnut table" });
  await apiCall(page, "POST", `${C}/comments`, { body: "Then we move the walnut pages to the end", parent_id: first.id });
  for (let i = 0; i < 20; i++) await apiCall(page, "POST", `${C}/comments`, { body: `Weekly note ${i + 1}: nothing new from the studio.` });
  const { id: list } = await apiCall<Id>(page, "POST", `${C}/checklists`, { title: "Photos" });
  const item = await apiCall<Id>(page, "POST", `${C}/checklists/${list}/items`, { text: "Retouch the walnut chairs" });
  await apiCall(page, "POST", `${C}/checklists/${list}/items`, { text: "Pack the props" });
  const file = await apiCall<Id>(page, "POST", `${m.C("Printer contract")}/attachments`, { name: "Walnut-Contract.pdf", url: "https://files.example.test/contract" });

  await page.goto(m.board);
  await expect(card(page, "Autumn catalogue")).toBeVisible();
  const find = async (p: Page, q: string) => {
    await p.keyboard.press("Control+k");
    await p.getByTestId("palette-input").fill(q);
  };
  await find(page, "walnut");
  const palette = page.getByTestId("command-palette");
  const comment = palette.locator(`[data-item="in-comment-${first.id}"]`);
  await expect(comment).toContainText("photographer needs two more days for the walnut table");
  await expect(comment.locator("mark")).toHaveText("walnut");
  await expect(comment.getByTestId("palette-where")).toHaveText("Autumn catalogue · Website launch · Search team");
  await expect(palette.locator(`[data-item="in-item-${item.id}"]`)).toContainText("Photos");
  await expect(palette.locator(`[data-item="in-attachment-${file.id}"]`)).toContainText("Link");
  await expect(palette.getByText("Checklist items", { exact: true })).toBeVisible();
  expect(await axe(page, '[data-testid="command-palette"]')).toEqual([]);
  await screenshot(page, "smarter-search.png");

  // The comment, far down the history, is brought into view and pointed out.
  await comment.click();
  const shown = panelOf(page).locator(`[data-comment-id="${first.id}"]`);
  await expect(shown).toHaveAttribute("data-found", "");
  await expect(shown).toBeInViewport();
  // By keyboard, to a checklist item in the same open card.
  await find(page, "retouch");
  await expect(palette.locator(`[data-item="in-item-${item.id}"]`)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(panelOf(page).locator(`[data-item-id="${item.id}"]`)).toHaveAttribute("data-found", "");
  // And an attachment in another card.
  await find(page, "contract.pdf");
  await palette.locator(`[data-item="in-attachment-${file.id}"]`).click();
  await expect(panelOf(page).locator(`[data-attachment-id="${file.id}"]`)).toHaveAttribute("data-found", "");

  // Someone the board is closed to finds nothing, and learns nothing.
  const lee = await join(page, browser, m.ws, "Lee Park", { viewport: { width: 320, height: 700 } });
  await lee.page.goto(m.board);
  await expect(card(lee.page, "Autumn catalogue")).toBeVisible();
  await find(lee.page, "walnut");
  await expect(lee.page.locator('[data-item^="in-"]').first()).toBeVisible();
  await noSideways(lee.page);
  await screenshot(lee.page, "smarter-phone-search-320.png");
  const { board } = await apiCall<{ board: { version: number } }>(page, "GET", m.B);
  await apiCall(page, "PATCH", m.B, { visibility: "private", expected_version: board.version });
  await lee.page.goto("/");
  await lee.page.reload();
  // The shortcut works once the page is there.
  await expect(lee.page.getByRole("heading", { name: "Hello, Lee" })).toBeVisible();
  await find(lee.page, "walnut");
  await expect(lee.page.getByText("Nothing found for “walnut”.")).toBeVisible();
  await expect(lee.page.locator('[data-item^="in-"]')).toHaveCount(0);
  await lee.close();
});

test("cards are filtered by how they relate, and a filter is shared with the board", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Filter team", ["Design", "Build", "Build again", "Lunch"]);
  await page.goto(m.board);
  await page.getByTestId("open-filters").click();
  const sheet = page.getByTestId("filter-sheet");
  await expect(sheet.getByTestId("filter-count")).toBeVisible();
  // A board without linked cards doesn't mention them.
  await expect(sheet.getByText("Relationships")).toHaveCount(0);

  await apiCall(page, "PATCH", `${m.B}/extensions/dependencies`, { enabled: true });
  await apiCall(page, "PUT", `${m.C("Build")}/blockers/${m.cards["Design"]}`);
  await apiCall(page, "POST", `${m.C("Build again")}/links`, { kind: "duplicate_of", card_id: m.cards["Build"] });
  await apiCall(page, "PUT", `${m.C("Build")}/priority`, { priority: 3 });
  const shown = (p: Page) => p.getByTestId("card").evaluateAll((els) => els.map((e) => e.getAttribute("data-card-title")).sort());
  for (const [relation, titles] of [
    ["blocked", ["Build"]],
    ["blocking", ["Design"]],
    ["duplicate", ["Build again"]],
    ["any", ["Build", "Build again", "Design"]],
    ["none", ["Lunch"]],
  ] as const) {
    await sheet.getByTestId(`filter-relation-${relation}`).click();
    await expect.poll(() => shown(page)).toEqual(titles);
    await sheet.getByTestId(`filter-relation-${relation}`).click();
  }
  // Combined with a priority, saved, and shared.
  await sheet.getByTestId("filter-relation-blocked").click();
  await sheet.getByTestId("filter-priority-high").click();
  await sheet.getByTestId("saved-filter-name").fill("Stuck and important");
  await sheet.getByTestId("save-filter").click();
  const mine = sheet.locator('[data-testid="saved-filter"][data-name="Stuck and important"]');
  await mine.getByTestId("saved-filter-menu").click();
  await page.getByTestId("share-filter").click();
  await expect(mine.getByTestId("filter-shared")).toHaveText("Shared with everyone on this board");
  await mine.scrollIntoViewIfNeeded();
  expect(await axe(page, '[data-testid="filter-sheet"]')).toEqual([]);
  await screenshot(page, "smarter-shared-filter.png");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("filter-chip").filter({ hasText: "Blocked" })).toBeVisible();
  // The same cards in every view.
  await page.getByTestId("view-table").click();
  await expect(page.getByTestId("table-view")).toContainText("Build");
  await expect(page.getByTestId("table-view")).not.toContainText("Lunch");

  // Someone else on the board uses it, can't change it, and keeps a copy.
  const kim = await join(page, browser, m.ws, "Kim Novak", { viewport: { width: 375, height: 800 }, hasTouch: true });
  await kim.page.goto(m.board);
  await kim.page.getByTestId("open-filters").click();
  const theirs = kim.page.locator('[data-testid="saved-filter"][data-name="Stuck and important"]');
  await expect(theirs.getByTestId("filter-shared")).toContainText("Shared by");
  await theirs.getByTestId("apply-saved-filter").click();
  await expect.poll(() => shown(kim.page)).toEqual(["Build"]);
  await theirs.getByTestId("saved-filter-menu").click();
  await expect(kim.page.getByTestId("remove-filter")).toHaveCount(0);
  await expect(kim.page.getByTestId("unshare-filter")).toHaveCount(0);
  await kim.page.getByTestId("copy-filter").click();
  await expect(theirs).toHaveCount(2);
  await noSideways(kim.page);

  // No longer shared: Kim keeps only the copy.
  await page.getByTestId("open-filters").click();
  await mine.getByTestId("saved-filter-menu").click();
  await page.getByTestId("unshare-filter").click();
  await expect(mine.getByTestId("filter-shared")).toHaveCount(0);
  await kim.page.reload();
  await kim.page.getByTestId("open-filters").click();
  await expect(theirs).toHaveCount(1);
  await expect(theirs.getByTestId("filter-shared")).toHaveCount(0);
  await kim.close();

  // Dependencies switched off: nothing is "blocked", and the filter lets go.
  await apiCall(page, "PATCH", `${m.B}/extensions/dependencies`, { enabled: false });
  await page.reload();
  await expect(page.getByTestId("filter-chip").filter({ hasText: "Blocked" })).toHaveCount(0);
  await expect(page.getByTestId("filter-chip")).toHaveCount(1);
});

test("a board becomes a template: what goes in is chosen, looked at first, and used again", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Template team", ["Write the brief", "Check the figures"]);
  const brief = m.C("Write the brief");
  await apiCall(page, "PUT", `${brief}/priority`, { priority: 3 });
  const { id: list } = await apiCall<Id>(page, "POST", `${brief}/checklists`, { title: "Before sending" });
  for (const text of ["Spelling", "Pictures"]) await apiCall(page, "POST", `${brief}/checklists/${list}/items`, { text });
  await apiCall(page, "POST", `${brief}/comments`, { body: "Only between us: the budget is tight." });
  await apiCall(page, "PUT", `${brief}/dates`, { due_at: noon(3) });
  const kim = await join(page, browser, m.ws, "Kim Novak");
  await apiCall(page, "PUT", `${brief}/assignees/${kim.id}`);

  await page.goto(m.board);
  await page.getByTestId("board-menu").click();
  await screenshot(page, "smarter-board-menu.png");
  await page.getByTestId("board-save-template").click();
  const dialog = page.getByTestId("save-template-dialog");
  await expect(dialog.getByTestId("save-template-name")).toHaveValue("Website launch");
  // Simple first: the many ticks appear only on request, and private things start unticked.
  await expect(dialog.getByTestId("save-template-parts")).toHaveCount(0);
  await dialog.getByTestId("save-template-as-custom").check();
  await expect(dialog.getByTestId("save-template-checklists")).toBeChecked();
  for (const asked of ["assignees", "dates", "attachments"]) await expect(dialog.getByTestId(`save-template-${asked}`)).not.toBeChecked();
  expect(await axe(page, '[data-testid="save-template-dialog"]')).toEqual([]);
  await screenshot(page, "smarter-save-template.png");
  await dialog.getByTestId("save-template-assignees").check();
  await dialog.getByTestId("save-template-dates").check();
  await dialog.getByTestId("save-template-name").fill("Launch plan");
  await dialog.getByTestId("save-template-description").fill("How we launch a website");
  await dialog.getByTestId("save-template-shared").check();
  let saved = ok(page, "/templates");
  await dialog.getByTestId("save-template-save").click();
  await saved;
  await expect(dialog).toBeHidden();

  // A colleague finds it in the gallery and looks before making anything.
  await kim.page.goto(`/#/w/${m.ws}`);
  await kim.page.getByTestId("open-templates").click();
  const gallery = kim.page.getByTestId("templates-dialog");
  const item = gallery.locator('[data-template-name="Launch plan"]');
  await item.getByTestId("template-preview").click();
  const pane = gallery.getByTestId("template-preview-pane");
  await expect(pane.getByTestId("template-picture-list")).toHaveCount(3);
  await expect(pane.getByTestId("template-picture-list").first()).toContainText("Write the brief");
  await expect(pane.getByTestId("template-counts")).toHaveText("3 lists · 2 cards");
  await expect(pane).toContainText("1 checklist, 2 items in all");
  await expect(pane).toContainText("Assigned members, Dates");
  await expect(pane).not.toContainText("budget");
  expect(await axe(kim.page, '[data-testid="templates-dialog"]')).toEqual([]);
  await screenshot(kim.page, "smarter-template-preview.png");
  // Back leads to where the look began.
  await gallery.getByTestId("template-back").click();
  await expect(item.locator(":focus")).toHaveCount(1);
  await item.getByTestId("template-preview").click();
  await pane.getByTestId("template-preview-use").click();
  await gallery.getByTestId("template-use-title").fill("Shop launch");
  await expect(gallery.getByTestId("template-with-dates")).toBeChecked();
  await gallery.getByTestId("template-with-assignees").uncheck();
  saved = ok(kim.page, "/use");
  await gallery.getByTestId("template-use-create").click();
  await saved;
  await expect(kim.page.getByRole("heading", { name: "Shop launch" })).toBeVisible();
  await expect(card(kim.page, "Write the brief")).toBeVisible();
  await card(kim.page, "Write the brief").click();
  const copy = panelOf(kim.page);
  await expect(copy.getByText("Spelling", { exact: true })).toBeVisible();
  await expect(copy.getByText("Only between us")).toHaveCount(0);
  const [, board2, card2] = /b\/([^/]+)\/c\/(.+)$/.exec(kim.page.url())!;
  const { extras } = await apiCall<{ extras: { assignees: Id[]; dates: { due_at: string | null } } }>(kim.page, "GET", `/api/workspaces/${m.ws}/boards/${board2}/cards/${card2}`);
  expect(extras.assignees).toEqual([]);
  expect(extras.dates.due_at).not.toBeNull();

  // The template is a snapshot: deleting nothing and changing the board leaves it alone.
  await apiCall(page, "POST", `${m.B}/lists`, { title: "Later" });
  await page.goto(`/#/w/${m.ws}`);
  await page.getByTestId("open-templates").click();
  await page.locator('[data-template-name="Launch plan"]').getByTestId("template-preview").click();
  await expect(page.getByTestId("template-picture-list")).toHaveCount(3);
  await kim.close();
});

test("a card is copied with exactly what was chosen, and opened from the message", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Copy team", ["Monthly report", "Collect figures", "Plain"]);
  const from = m.C("Monthly report");
  const { id: list } = await apiCall<Id>(page, "POST", `${from}/checklists`, { title: "Steps" });
  const { id: item } = await apiCall<Id>(page, "POST", `${from}/checklists/${list}/items`, { text: "Add the chart" });
  await apiCall(page, "PATCH", `${from}/checklist-items/${item}`, { done: true });
  await apiCall(page, "PUT", `${from}/dates`, { due_at: noon(4) });
  await apiCall(page, "POST", `${from}/links`, { kind: "related", card_id: m.cards["Collect figures"] });

  await page.goto(m.url("Monthly report"));
  const panel = panelOf(page);
  await expect(panel.getByText("Add the chart", { exact: true })).toBeVisible();
  await panel.getByTestId("card-actions").click();
  await page.getByTestId("card-duplicate").click();
  const form = page.getByTestId("duplicate-form");
  await expect(form.getByTestId("duplicate-hint")).toHaveText("The copy gets: Checklists. Comments and history stay here.");
  await form.getByText("Choose what to copy").click();
  // Only what this card has.
  await expect(form.getByRole("checkbox")).toHaveCount(4);
  await form.getByTestId("duplicate-dates").check();
  await form.getByTestId("duplicate-relations").check();
  await expect(form.getByTestId("duplicate-hint")).toContainText("Checklists, Dates and reminders, and Links to other cards");
  expect(await axe(page, '[data-testid="card-action-dialog"]')).toEqual([]);
  await screenshot(page, "smarter-duplicate-card.png");
  await form.getByLabel("Title of the copy").fill("Report for March");
  await form.getByRole("button", { name: "Duplicate" }).click();
  await page.getByRole("button", { name: "Open card" }).click();
  await expect(panel.getByRole("heading", { name: "Report for March" })).toBeVisible();
  await expect(panel.getByText("Add the chart", { exact: true })).toBeVisible();
  await expect(panel.getByText("Collect figures")).toBeVisible();
  await expect(panel.getByTestId("checklist-item").getByRole("checkbox").first()).not.toBeChecked();

  // A card with only a title asks nothing.
  await page.goto(m.url("Plain"));
  await expect(panel.getByRole("heading", { name: "Plain" })).toBeVisible();
  await panel.getByTestId("card-actions").click();
  await page.getByTestId("card-duplicate").click();
  await expect(form.getByTestId("duplicate-options")).toHaveCount(0);
  await expect(form.getByTestId("duplicate-hint")).toHaveText("The copy gets the title only.");
});

test("on a phone: the board menu, saving a template and its preview fit", async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ viewport: { width: 320, height: 700 }, hasTouch: true, baseURL: BASE_URL });
  const page = await context.newPage();
  await signIn(page, ADMIN);
  const m = await make(page, "Pocket templates", ["Pack", "Travel"]);
  await page.goto(m.board);
  await expect(card(page, "Pack")).toBeVisible();
  await expect(page.getByTestId("open-archived")).toBeHidden();
  await noSideways(page);
  await page.getByTestId("board-menu").tap();
  await page.getByTestId("board-menu-archived").tap();
  await expect(page.getByTestId("archived-sheet")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByTestId("board-menu").tap();
  await page.getByTestId("board-save-template").tap();
  const dialog = page.getByTestId("save-template-dialog");
  await dialog.getByTestId("save-template-as-custom").tap();
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await screenshot(page, "smarter-phone-save-template.png");
  await dialog.getByTestId("save-template-name").fill("Trip");
  await dialog.getByTestId("save-template-save").tap();
  await expect(dialog).toBeHidden();
  await page.goto(`/#/w/${m.ws}`);
  await page.getByTestId("open-templates").tap();
  await page.locator('[data-template-name="Trip"]').getByTestId("template-preview").tap();
  const gallery = page.getByTestId("templates-dialog");
  await expect(gallery.getByTestId("template-counts")).toHaveText("3 lists · 2 cards");
  expect(await gallery.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await screenshot(page, "smarter-phone-template-preview.png");
  await context.close();
});
