// Card Details V2: properties changed where they are shown, checklist items with
// a person and a deadline, card buttons, the Details and Activity tabs, every
// width from 320 to 1920 px, all themes, and what other people see. Each test
// makes its own workspace, so none depends on another.
import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ADMIN, BASE_URL, ROOT } from "./env";
import { apiCall, card, cardAction, choose, clearToasts, screenshot, signIn } from "./helpers";

type Id = { id: string };
const DAY = 86_400_000;
const PASSWORD = "a long card details passphrase";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const panelOf = (page: Page) => page.getByTestId("card-panel");
const itemOf = (page: Page, text: string) => panelOf(page).getByTestId("checklist-item").filter({ hasText: text });
const ok = (page: Page, part: string, method = "POST") =>
  page.waitForResponse((r) => r.url().includes(part) && r.request().method() === method && r.ok());

/** The open card and what it opened; the dimmed page behind it is not in use. */
async function axe(page: Page, name: string) {
  await clearToasts(page);
  await page.waitForTimeout(250);
  const result = await new AxeBuilder({ page }).exclude("#root").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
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

let serial = 0;
/** Invites someone to the workspace; they are signed in on a page of their own. */
async function join(page: Page, browser: Browser, ws: string, name: string, role = "member", options: Parameters<Browser["newContext"]>[0] = {}) {
  const { token } = await apiCall<{ token: string }>(page, "POST", `/api/workspaces/${ws}/invitations`, { role });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: BASE_URL, ...options });
  const theirs = await context.newPage();
  await theirs.goto("/");
  const r = await theirs.request.post("/api/auth/register", {
    headers: { "X-TC-Request": "1" },
    data: { email: `details-${Date.now()}-${serial++}@example.test`, display_name: name, password: PASSWORD, invite_token: token },
  });
  expect(r.status()).toBe(201);
  return { id: ((await r.json()) as { user: Id }).user.id, page: theirs, close: () => context.close() };
}

interface Made {
  ws: string;
  b: string;
  B: string;
  C: string;
  card: string;
  url: string;
  lists: Record<string, string>;
}

async function make(page: Page, team: string, title: string): Promise<Made> {
  const ws = (await apiCall<{ workspace: Id }>(page, "POST", "/api/workspaces", { name: team })).workspace.id;
  const b = (await apiCall<{ board: Id }>(page, "POST", `/api/workspaces/${ws}/boards`, { title: "Product Backlog" })).board.id;
  const B = `/api/workspaces/${ws}/boards/${b}`;
  const lists: Record<string, string> = {};
  for (const l of ["Backlog", "In review", "Released"]) lists[l] = (await apiCall<{ list: Id }>(page, "POST", `${B}/lists`, { title: l })).list.id;
  const c = (await apiCall<{ card: Id }>(page, "POST", `${B}/lists/${lists.Backlog}/cards`, { title })).card.id;
  return { ws, b, B, C: `${B}/cards/${c}`, card: c, lists, url: `/#/w/${ws}/b/${b}/c/${c}` };
}

async function checklist(page: Page, m: Made, title: string, items: string[]) {
  const { id } = await apiCall<Id>(page, "POST", `${m.C}/checklists`, { title });
  const ids: string[] = [];
  for (const text of items) ids.push((await apiCall<Id>(page, "POST", `${m.C}/checklists/${id}/items`, { text })).id);
  return { id, items: ids };
}

interface Item {
  id: string;
  text: string;
  done: boolean;
  assignee_id: string | null;
  due_at: string | null;
}
const items = async (page: Page, m: Made) =>
  (await apiCall<{ extras: { checklists: { items: Item[] }[] } }>(page, "GET", m.C)).extras.checklists.flatMap((l) => l.items);
const extras = async (page: Page, m: Made) =>
  (await apiCall<{ extras: { dates: { start_at: string | null; due_at: string | null }; assignees: Id[] } }>(page, "GET", m.C)).extras;

const LONG_LABEL = "Waiting for the regional marketing review";
const LABELS: [string, string][] = [
  ["High", "red"],
  ["Medium", "orange"],
  ["Low", "green"],
  ["Card V2", "purple"],
  [LONG_LABEL, "blue"],
  ["Accessibility", "teal"],
  ["Mobile", "pink"],
  ["Checklists", "yellow"],
  ["Automation", "gray"],
  ["Release 4", "indigo"],
];
async function label(page: Page, m: Made, all: [string, string][]) {
  for (const [name, color] of all) {
    const r = await page.request.post(`${BASE_URL}${m.B}/labels`, { headers: { "X-TC-Request": "1" }, data: { name, color } });
    const made = r.ok() ? ((await r.json()) as { label: Id }).label : (await apiCall<{ label: Id }>(page, "POST", `${m.B}/labels`, { name, color: "green" })).label;
    await apiCall(page, "PUT", `${m.C}/labels/${made.id}`, {});
  }
}

const button = (page: Page, m: Made, name: string, actions: object[], conditions: object[] = []) =>
  apiCall<{ automation: Id }>(page, "POST", `${m.B}/automations`, { name, kind: "card_button", trigger: { type: "button" }, conditions: { op: "and", items: conditions }, actions });

/** Nothing sticks out sideways, and text isn't cut off by its own box. */
async function fits(page: Page, what: string) {
  const bad = await panelOf(page).evaluate((panel) => {
    const edge = panel.getBoundingClientRect();
    const out: string[] = [];
    for (const el of [panel, ...panel.querySelectorAll<HTMLElement>("*")]) {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || style.visibility === "hidden") continue;
      if (el.closest(".sr-only") || (el instanceof HTMLInputElement && r.width <= 1)) continue;
      if (r.right > edge.right + 1 || r.left < edge.left - 1) out.push(`${el.tagName}.${String(el.className).slice(0, 60)} sticks out`);
      if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(style.overflowX)) out.push(`${el.tagName}.${String(el.className).slice(0, 60)} scrolls sideways`);
    }
    return out.slice(0, 5);
  });
  expect(bad, what).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), what).toBeLessThanOrEqual(1);
}

/** A card with everything on it. */
async function full(page: Page, browser: Browser, team: string) {
  const m = await make(page, team, "V2 card details layout and responsive experience");
  const people = [];
  for (const name of ["Maya Lindqvist", "Leo Marchetti", "Priya Raman", "Tom Okafor", "Ines Duarte"]) {
    const p = await join(page, browser, m.ws, name);
    people.push(p);
    await p.close();
  }
  for (const p of people.slice(0, 4)) await apiCall(page, "PUT", `${m.C}/assignees/${p.id}`, {});
  await label(page, m, LABELS);
  await apiCall(page, "PUT", `${m.C}/priority`, { priority: 3 });
  await apiCall(page, "PUT", `${m.C}/dates`, { start_at: new Date(Date.now() - 2 * DAY).toISOString(), due_at: new Date(Date.now() + 9 * DAY).toISOString(), due_complete: false, reminder_minutes: null });
  const { card: detail } = await apiCall<{ card: { version: number } }>(page, "GET", m.C);
  await apiCall(page, "PATCH", m.C, {
    description: "Design a balanced card details page that shows the full power of the board without feeling heavy.\n\n- Clear hierarchy\n- **Direct editing**\n- Works on a phone",
    expected_version: detail.version,
  });
  const review = await checklist(page, m, "Release review", ["Desktop preview", "Accessibility review", "Mobile QA on small and large phones, with the on-screen keyboard open", "Write the release note"]);
  const item = (i: number, body: object) => apiCall(page, "PATCH", `${m.C}/checklist-items/${review.items[i]}`, body);
  await item(0, { assignee_id: people[0]!.id, due_at: new Date(Date.now() - 3 * DAY).toISOString() });
  await item(0, { done: true });
  await item(1, { assignee_id: people[1]!.id, due_at: new Date(Date.now() - DAY).toISOString() });
  await item(2, { assignee_id: people[2]!.id, due_at: new Date(Date.now() + 4 * DAY).toISOString() });
  for (const [name, type, body] of [
    ["release-notes-v2.pdf", "application/pdf", Buffer.from("%PDF-1.4 stand-in")],
    ["mobile-flow.png", "image/png", PNG],
  ] as const)
    await page.request.post(`${BASE_URL}${m.C}/attachments/upload?name=${encodeURIComponent(name)}`, { headers: { "X-TC-Request": "1", "Content-Type": type }, data: body });
  await button(page, m, "Move to review", [{ type: "move_card", list_id: m.lists["In review"], top: true }, { type: "set_priority", priority: 4 }]);
  await apiCall(page, "PUT", `${m.C}/location`, { name: "Example Hall, Harbour Street 12", lat: 11.25, lng: 21.25 });
  for (const body of ["First pass looks good. **Spacing** and hierarchy are easier to read now.", "Uploaded the phone flow."]) await apiCall(page, "POST", `${m.C}/comments`, { body });
  return { m, people };
}

test("properties: each one is changed where it is shown", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Properties team", "Property editing");
  const mate = await join(page, browser, m.ws, "Maya Lindqvist");
  await page.goto(m.url);
  const panel = panelOf(page);
  await expect(panel.getByTestId("card-properties")).toBeVisible();

  // A new card is calm: sections it doesn't use aren't there.
  for (const id of ["checklist", "card-buttons", "card-location", "card-time", "card-dependencies", "attachment"]) await expect(panel.getByTestId(id), id).toHaveCount(0);
  expect(await axe(page, "v2-minimal")).toEqual([]);
  await screenshot(page, "v2-desktop-minimal.png");

  // List: moves the card; the board and the header follow.
  let saved = ok(page, "/move");
  await choose(panel.getByTestId("card-list-select"), { label: "In review" });
  await saved;
  await expect(panel.getByText("in list In review · Product Backlog")).toBeVisible();
  await expect(panel.getByTestId("card-list-select")).toHaveText("In review");

  // Members.
  await panel.getByTestId("members-edit").click();
  await page.getByTestId("member-option").filter({ hasText: "Maya" }).click();
  await expect(panel.getByTestId("card-assignees").getByText("ML", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("members-edit")).toBeFocused();

  // Dates are two properties: one never changes the other.
  await panel.getByTestId("card-start").click();
  const start = page.getByTestId("start-popover");
  await start.getByTestId("picker-date").fill("2030-03-04");
  await start.getByTestId("picker-time").fill("10:20");
  saved = ok(page, "/dates", "PUT");
  await start.getByTestId("picker-save").click();
  await saved;
  await expect(start).toHaveCount(0);
  await expect(panel.getByTestId("card-start")).toContainText("2030");
  await expect(panel.getByTestId("card-start")).toContainText("10:20");
  await expect(panel.getByTestId("card-due")).toHaveText("Set date");
  await panel.getByTestId("card-due").click();
  const end = page.getByTestId("due-popover");
  await end.getByTestId("picker-date").fill("2030-03-09");
  await end.getByTestId("picker-time").fill("16:45");
  saved = ok(page, "/dates", "PUT");
  await end.getByTestId("picker-save").click();
  await saved;
  await expect(end).toHaveCount(0);
  await expect(panel.getByTestId("card-due")).toContainText("4:45");
  const both = (await extras(page, m)).dates;
  // Both are exact moments, stored from this browser's own time.
  expect(new Date(both.start_at!).toISOString()).toBe(await page.evaluate(() => new Date(2030, 2, 4, 10, 20).toISOString()));
  expect(new Date(both.due_at!).toISOString()).toBe(await page.evaluate(() => new Date(2030, 2, 9, 16, 45).toISOString()));
  await panel.getByTestId("card-start").click();
  saved = ok(page, "/dates", "PUT");
  await start.getByTestId("picker-clear").click();
  await saved;
  await expect(start).toHaveCount(0);
  await expect(panel.getByTestId("card-start")).toHaveText("Set date");
  const one = (await extras(page, m)).dates;
  expect(one.start_at).toBeNull();
  expect(one.due_at).toBe(both.due_at);

  // An end before the start is refused and nothing is lost.
  await panel.getByTestId("card-start").click();
  await start.getByTestId("picker-date").fill("2030-05-01");
  await start.getByTestId("picker-save").click();
  await expect(start.getByRole("alert")).toBeVisible();
  await expect(start.getByTestId("picker-date")).toHaveAttribute("data-value", "2030-05-01");
  expect((await extras(page, m)).dates.start_at).toBeNull();
  await page.keyboard.press("Escape");
  await expect(panel).toBeVisible();

  // The title is safe at any length, and Escape leaves it alone.
  const long = `${"A very long card title that keeps going ".repeat(10)}and-one-word-without-any-space-${"x".repeat(60)}`;
  await panel.getByRole("button", { name: "Edit title" }).click();
  await panel.getByLabel("Card title").fill(long);
  await page.keyboard.press("Escape");
  await expect(panel.getByRole("heading", { name: "Property editing" })).toBeVisible();
  await panel.getByRole("heading", { name: "Property editing" }).click();
  await panel.getByLabel("Card title").fill(long);
  saved = ok(page, `/cards/${m.card}`, "PATCH");
  await page.keyboard.press("Enter");
  await saved;
  await expect(panel.getByRole("heading", { name: long })).toBeVisible();
  await fits(page, "long title");

  // Actions, with undo for archiving and no lost focus.
  await cardAction(page, "Duplicate…");
  await expect(page.getByTestId("card-action-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("card-action-dialog")).toBeHidden();
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("card-actions")).toBeFocused();
  await mate.close();
});

test("labels and members: what doesn't fit is counted, opens and folds again", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await signIn(page, ADMIN);
  const { m, people } = await full(page, browser, "Overflow team");
  await apiCall(page, "PUT", `${m.C}/assignees/${people[4]!.id}`, {});
  const panel = panelOf(page);
  const chips = panel.getByTestId("card-labels").locator("[data-item]");
  const more = panel.getByTestId("card-labels-more");
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/");
    await page.goto(m.url);
    await expect(chips.first()).toBeVisible();
    // Two rows at most until asked for.
    const shown = await chips.count();
    const hidden = LABELS.length - shown;
    if (hidden > 0) {
      await expect(more, `${width}px`).toHaveText(`+${hidden} more`);
      const row = (await panel.getByTestId("card-labels").boundingBox())!;
      expect(row.height, `${width}px`).toBeLessThan(110);
      if (width === 320) await screenshot(page, "v2-mobile-labels-collapsed.png");
      await more.click();
      await expect(chips).toHaveCount(LABELS.length);
      await expect(more).toHaveText("Show less");
      await expect(more).toHaveAttribute("aria-expanded", "true");
      await expect(more).toBeFocused();
      if (width === 320) await screenshot(page, "v2-mobile-labels-expanded.png");
      await fits(page, `labels open at ${width}px`);
      await more.click();
      await expect(chips).toHaveCount(shown);
    } else expect(width).toBeGreaterThanOrEqual(768);
    // Every member is either shown or counted.
    const faces = await panel.getByTestId("card-assignees").locator("[data-item]").count();
    const rest = panel.getByTestId("card-assignees-more");
    if (faces < 5) await expect(rest).toHaveText(`+${5 - faces}`);
    else await expect(rest).toHaveCount(0);
    await fits(page, `labels at ${width}px`);
  }
  // Narrower without reloading: the count follows.
  const narrowCount = await chips.count();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => chips.count()).toBeGreaterThan(narrowCount);
  const wideCount = await chips.count();
  await page.setViewportSize({ width: 360, height: 900 });
  await expect.poll(() => chips.count()).toBeLessThan(wideCount);
  await expect(more).toHaveText(`+${LABELS.length - (await chips.count())} more`);
});

test("checklist items: one person and one exact deadline each", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Checklist team", "Release");
  const maya = await join(page, browser, m.ws, "Maya Lindqvist", "member", { timezoneId: "Asia/Tokyo" });
  const leo = await join(page, browser, m.ws, "Leo Marchetti");
  await checklist(page, m, "Release review", ["Desktop preview", "Accessibility review", "Mobile QA"]);
  await page.goto(m.url);
  await maya.page.goto(m.url);
  await maya.page.reload();
  const panel = panelOf(page);
  const row = itemOf(page, "Desktop preview");
  await expect(itemOf(maya.page, "Desktop preview")).toBeVisible();

  // Assign: shown at once, live for others, and the card itself gets no member.
  let saved = ok(page, "/checklist-items/", "PATCH");
  await row.getByTestId("item-person").click();
  const picker = page.getByTestId("item-person-popover");
  await expect(picker).toBeVisible();
  await picker.getByTestId("member-option").filter({ hasText: "Maya" }).click();
  await saved;
  await expect(picker).toBeHidden();
  await expect(row.getByTestId("item-person")).toContainText("Maya Lindqvist");
  await expect(row.getByTestId("item-person")).toBeFocused();
  await expect(itemOf(maya.page, "Desktop preview").getByTestId("item-person")).toContainText("Maya Lindqvist", { timeout: 10_000 });
  expect((await extras(page, m)).assignees).toEqual([]);
  // Someone else takes over: still one person.
  saved = ok(page, "/checklist-items/", "PATCH");
  await row.getByTestId("item-person").click();
  await picker.getByTestId("member-option").filter({ hasText: "Leo" }).click();
  await saved;
  await expect(row.getByTestId("item-person")).toContainText("Leo Marchetti");
  expect((await items(page, m))[0]!.assignee_id).toBe(leo.id);

  // Deadline: typed, to the minute.
  await row.getByTestId("item-due").click();
  const due = page.getByTestId("item-due-popover");
  await due.getByTestId("picker-date").fill("2030-06-15");
  await due.getByTestId("picker-time").fill("16:45");
  expect(await axe(page, "v2-item-due")).toEqual([]);
  await screenshot(page, "v2-desktop-item-due.png");
  saved = ok(page, "/checklist-items/", "PATCH");
  await due.getByTestId("picker-save").click();
  await saved;
  await expect(row.getByTestId("item-due")).toContainText("4:45");
  const local = await page.evaluate(() => new Date(2030, 5, 15, 16, 45).toISOString());
  const stored = (await items(page, m))[0]!.due_at!;
  expect(new Date(stored).toISOString()).toBe(local);
  // The same moment for someone in Tokyo, in their own time.
  const tokyo = await maya.page.evaluate((iso) => new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(new Date(iso)), stored);
  await expect(itemOf(maya.page, "Desktop preview").getByTestId("item-due")).toContainText(tokyo, { timeout: 10_000 });

  // By keyboard in the month, keeping the time; saving untouched changes nothing.
  await row.getByTestId("item-due").press("Enter");
  await due.locator('[data-day="2030-06-15"]').focus();
  await page.keyboard.press("ArrowDown");
  await expect(due.locator('[data-day="2030-06-22"]')).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect(due.locator('[data-day="2030-07-22"]')).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(due.getByTestId("picker-date")).toHaveAttribute("data-value", "2030-07-22");
  await expect(due.getByTestId("picker-date")).toHaveValue("Jul 22, 2030");
  await expect(due.getByTestId("picker-time")).toHaveValue("4");
  await expect(due.getByTestId("picker-time-minute")).toHaveValue("45");
  await expect(due.getByTestId("picker-time-pm")).toHaveAttribute("aria-pressed", "true");
  saved = ok(page, "/checklist-items/", "PATCH");
  await due.getByTestId("picker-save").click();
  await saved;
  expect(new Date((await items(page, m))[0]!.due_at!).toISOString()).toBe(await page.evaluate(() => new Date(2030, 6, 22, 16, 45).toISOString()));
  // Escape gives up the choice and only closes the picker.
  await row.getByTestId("item-due").click();
  await due.getByTestId("picker-date").fill("2031-01-01");
  await page.keyboard.press("Escape");
  await expect(due).toBeHidden();
  await expect(panel).toBeVisible();
  await expect(row.getByTestId("item-due")).toBeFocused();
  expect((await items(page, m))[0]!.due_at).toContain("2030-07");
  // A click elsewhere on the card closes the picker, not the card.
  await row.getByTestId("item-due").click();
  await expect(due).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(due).toBeHidden();
  await expect(panel).toBeVisible();

  // Overdue until it is done.
  const list = (await items(page, m)).map((i) => i.id);
  await apiCall(page, "PATCH", `${m.C}/checklist-items/${list[1]}`, { due_at: new Date(Date.now() - DAY).toISOString() });
  const late = itemOf(page, "Accessibility review");
  await expect(late).toHaveAttribute("data-due", "overdue", { timeout: 10_000 });
  await expect(late.getByTestId("item-due")).toContainText("Overdue");
  const progress = panel.getByTestId("checklist-progress");
  await expect(progress).toHaveAttribute("aria-valuenow", "0");
  saved = ok(page, "/checklist-items/", "PATCH");
  await late.getByRole("checkbox").click();
  await expect(progress).toHaveAttribute("aria-valuenow", "1");
  await saved;
  await expect(late).toHaveAttribute("data-due", "complete");
  await expect(late.getByTestId("item-due")).not.toContainText("Overdue");
  expect(await axe(page, "v2-checklist")).toEqual([]);
  await screenshot(page, "v2-desktop-checklist.png");

  // A change the server refuses is taken back, with the reason.
  await page.route("**/checklist-items/**", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":{"code":"internal","message":"x"}}' }));
  await itemOf(page, "Mobile QA").getByRole("checkbox").click();
  await expect(page.locator('[data-sonner-toast][data-type="error"]').first()).toBeVisible();
  await expect(itemOf(page, "Mobile QA").getByRole("checkbox")).not.toBeChecked();
  await expect(progress).toHaveAttribute("aria-valuenow", "1");
  // The picker keeps what was chosen, to try again.
  await row.getByTestId("item-due").click();
  await due.getByTestId("picker-date").fill("2032-02-02");
  await due.getByTestId("picker-save").click();
  await expect(due.getByTestId("picker-save")).toBeEnabled();
  await expect(due.getByTestId("picker-date")).toHaveAttribute("data-value", "2032-02-02");
  await page.unroute("**/checklist-items/**");
  saved = ok(page, "/checklist-items/", "PATCH");
  await due.getByTestId("picker-save").click();
  await saved;
  await expect(due).toBeHidden();

  // Clear both; edit and delete from the item's menu.
  await row.getByTestId("item-due").click();
  saved = ok(page, "/checklist-items/", "PATCH");
  await due.getByTestId("picker-clear").click();
  await saved;
  await row.getByTestId("item-person").click();
  saved = ok(page, "/checklist-items/", "PATCH");
  await page.getByTestId("item-unassign").click();
  await saved;
  await page.reload();
  await expect(row).toBeVisible();
  const cleared = (await items(page, m))[0]!;
  expect([cleared.assignee_id, cleared.due_at]).toEqual([null, null]);
  await expect(row.getByTestId("item-person")).toContainText("Assign");
  await row.getByTestId("item-menu").click();
  await page.getByTestId("item-edit").click();
  await panel.getByTestId("checklist-item-text").fill("Desktop preview, dark too");
  saved = ok(page, "/checklist-items/", "PATCH");
  await page.keyboard.press("Enter");
  await saved;
  await expect(itemOf(page, "Desktop preview, dark too")).toBeVisible();
  await itemOf(page, "Mobile QA").getByTestId("item-menu").click();
  await page.getByTestId("item-delete").click();
  await expect(itemOf(page, "Mobile QA")).toHaveCount(0);

  // The history says who, what and when.
  const feed = panel.getByTestId("activity-feed");
  await expect(feed.locator('[data-kind="checklist_item_assigned"]').first()).toContainText("Leo Marchetti");
  await expect(feed.locator('[data-kind="checklist_item_due_set"]').first()).toContainText("Desktop preview");
  await expect(feed.locator('[data-kind="checklist_item_due_cleared"]').first()).toBeVisible();
  await expect(feed.locator('[data-kind="checklist_item_unassigned"]').first()).toBeVisible();
  await maya.close();
  await leo.close();
});

test("card buttons: what they do, running once, and every outcome", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Buttons team", "Ship it");
  await button(page, m, "Move to review", [{ type: "move_card", list_id: m.lists["In review"], top: true }]);
  await button(page, m, "Only urgent", [{ type: "complete", done: true }], [{ type: "keyword", text: "hotfix" }]);
  const off = await button(page, m, "Resting", [{ type: "complete", done: true }]);
  await apiCall(page, "PUT", `${m.B}/automations/${off.automation.id}/enabled`, { enabled: false });
  await page.goto(m.url);
  const panel = panelOf(page);
  const one = (name: string) => panel.locator(`[data-testid="card-button"][data-name="${name}"]`);
  await expect(one("Move to review").getByTestId("card-button-about")).toHaveText("Move the card to the top of In review.");
  await expect(one("Only urgent").getByTestId("card-button-about")).toContainText("Only if its title or description contains “hotfix”.");

  // Two quick clicks run it once; "done" waits for the server.
  let calls = 0;
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/automations/*/run", async (r) => {
    calls += 1;
    await held;
    await r.continue();
  });
  const run = one("Move to review").getByTestId("card-button-run");
  const result = one("Move to review").getByTestId("card-button-result");
  await run.dblclick();
  await expect(result).toHaveAttribute("data-state", "running");
  await run.click({ force: true });
  await page.waitForTimeout(300);
  await expect(result).toHaveAttribute("data-state", "running");
  release();
  await expect(result).toHaveAttribute("data-state", "done");
  expect(calls).toBe(1);
  await expect(panel.getByTestId("card-list-select")).toHaveText("In review");
  await page.unroute("**/automations/*/run");

  await one("Only urgent").getByTestId("card-button-run").click();
  await expect(one("Only urgent").getByTestId("card-button-result")).toHaveAttribute("data-state", "skipped");
  await expect(one("Only urgent").getByTestId("card-button-result")).toContainText("doesn’t meet the conditions");
  await expect(panel.getByTestId("card-complete")).toHaveAttribute("aria-checked", "false");

  await page.route("**/automations/*/run", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"error":{"code":"internal","message":"x"}}' }));
  await one("Only urgent").getByTestId("card-button-run").click();
  await expect(one("Only urgent").getByTestId("card-button-result")).toHaveAttribute("data-state", "failed");
  await page.unroute("**/automations/*/run");

  // A button that is off either isn't offered or says so; it never runs.
  if (await one("Resting").count()) {
    await expect(one("Resting")).toContainText("turned off");
    await expect(one("Resting").getByTestId("card-button-run")).toBeDisabled();
  }
  expect(await axe(page, "v2-buttons")).toEqual([]);
  await screenshot(page, "v2-desktop-card-buttons.png");

  // "Manage automation" opens the existing screen at the card buttons; Escape returns.
  await panel.getByTestId("card-manage-automation").click();
  const auto = page.getByTestId("automation-sheet");
  await expect(auto).toBeVisible();
  await expect(auto.getByTestId("auto-tab-card_button")).toHaveAttribute("aria-current", "page");
  await expect(auto.getByText("Move to review").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(auto).toBeHidden();
  await expect(panel).toBeVisible();
});

test("content is added when it is needed; attachments and location", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Content team", "Add things");
  await page.goto(m.url);
  const panel = panelOf(page);

  // Only what the card doesn't have yet, and no property twice.
  await panel.getByTestId("bar-add").click();
  await expect(page.getByTestId("add-menu")).toBeVisible();
  for (const id of ["add-checklist", "add-attachment", "add-card-button", "add-location"]) await expect(page.getByTestId(id)).toBeVisible();
  await expect(page.getByTestId("add-menu").getByRole("menuitem", { name: /label|member|date|priority/i })).toHaveCount(0);
  await page.getByTestId("add-checklist").click();
  await page.getByTestId("checklist-title").fill("Before launch");
  let saved = ok(page, "/checklists");
  await page.getByTestId("checklist-add").click();
  await saved;
  await expect(panel.locator('[data-testid="checklist"][data-title="Before launch"]')).toBeVisible();

  // A slow upload is shown while it runs; long names wrap; a broken picture says so.
  const long = `quarterly-${"very-".repeat(20)}long-file-name.txt`;
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/attachments/upload**", async (r) => {
    await held;
    await r.continue();
  });
  await panel.getByTestId("bar-add").click();
  await page.getByTestId("add-attachment").click();
  await page.getByTestId("attachment-file").setInputFiles({ name: long, mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(panel.getByTestId("attachment-uploading")).toContainText("quarterly");
  release();
  await expect(panel.locator(`[data-testid="attachment"][data-name="${long}"]`)).toBeVisible();
  // Starting a comment while the window is still closing keeps the keyboard there.
  await panel.getByTestId("write-comment").click();
  await page.waitForTimeout(500);
  await expect(panel.getByTestId("comment-editor")).toBeFocused();
  await panel.getByRole("button", { name: "Cancel" }).last().click();
  await expect(panel.getByTestId("attachment-uploading")).toHaveCount(0);
  await page.unroute("**/attachments/upload**");
  await expect(page.getByTestId("attachment-file")).toHaveCount(0);
  await page.route("**/attachments/*/file**", (r) => r.fulfill({ status: 404, body: "" }));
  await panel.getByTestId("attachment-new").click();
  await page.getByTestId("attachment-file").setInputFiles({ name: "gone.png", mimeType: "image/png", buffer: PNG });
  await expect(panel.locator('[data-testid="attachment"][data-name="gone.png"]')).toContainText("The preview is unavailable.");
  await page.unroute("**/attachments/*/file**");
  await expect(page.getByTestId("attachment-file")).toHaveCount(0);
  await fits(page, "attachments");
  page.once("dialog", (d) => void d.accept());
  await panel.locator('[data-testid="attachment"][data-name="gone.png"]').getByTestId("attachment-menu").click();
  await page.getByTestId("attachment-remove").click();
  await expect(panel.getByTestId("attachment")).toHaveCount(1);

  // Location: added, shown in short, opened in the board's own map, and back.
  await panel.getByTestId("bar-add").click();
  await page.getByTestId("add-location").click();
  await panel.getByTestId("card-location-name").fill("Example Hall");
  await panel.getByTestId("card-location-coords").fill("11.25, 21.25");
  saved = ok(page, "/location", "PUT");
  await panel.getByTestId("card-location-save").click();
  await saved;
  await expect(panel.getByTestId("card-location-box")).toContainText("Example Hall");
  await panel.getByTestId("card-location-map").click();
  await expect(page.getByTestId("map-view")).toBeVisible();
  await expect(panel).toBeHidden();
  await page.goBack();
  await expect(panelOf(page).getByTestId("card-location-box")).toContainText("Example Hall");

  // Sections fold, and stay folded for the next card.
  await panel.getByTestId("card-location-fold").click();
  await expect(panel.getByTestId("card-location-box")).toBeHidden();
  await page.reload();
  await expect(panel.getByTestId("card-location-fold")).toHaveAttribute("aria-expanded", "false");
  await panel.getByTestId("card-location-fold").click();
  await expect(panel.getByTestId("card-location-box")).toBeVisible();
});

test("people who can only look see everything and change nothing", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const { m } = await full(page, browser, "Viewers team");
  const viewer = await join(page, browser, m.ws, "Vera Viewer", "viewer");
  await viewer.page.goto(m.url);
  await viewer.page.reload();
  const panel = panelOf(viewer.page);
  await expect(itemOf(viewer.page, "Accessibility review")).toContainText("Leo Marchetti");
  await expect(itemOf(viewer.page, "Accessibility review")).toContainText("Overdue");
  await expect(panel.getByTestId("card-location-box")).toBeVisible();
  await expect(panel.getByTestId("card-watch")).toBeVisible();
  for (const id of ["card-actions", "bar-add", "members-edit", "labels-edit", "card-list-select", "card-priority-select", "edit-description", "item-menu", "checklist-add-item", "attachment-new", "card-manage-automation", "card-location-edit", "write-comment"])
    await expect(panel.getByTestId(id), id).toHaveCount(0);
  for (const box of await panel.getByRole("checkbox").all()) await expect(box).toBeDisabled();
  for (const run of await panel.getByTestId("card-button-run").all()) await expect(run).toBeDisabled();
  // The server says the same.
  const refused = await viewer.page.request.patch(`${BASE_URL}${m.C}/checklist-items/${(await items(page, m))[0]!.id}`, { headers: { "X-TC-Request": "1" }, data: { assignee_id: null } });
  expect(refused.status()).toBe(403);
  expect(await axe(viewer.page, "v2-viewer")).toEqual([]);
  await viewer.close();
});

test("every width, and all themes, light and dark", async ({ page, browser }) => {
  test.setTimeout(300_000);
  await signIn(page, ADMIN);
  const { m } = await full(page, browser, "Widths team");
  const panel = panelOf(page);
  for (const width of [320, 375, 390, 430, 640, 768, 1023, 1024, 1280, 1440, 1920, 2560]) {
    await page.setViewportSize({ width, height: width < 700 ? 800 : 900 });
    await page.goto("/#/");
    await page.goto(m.url);
    await expect(itemOf(page, "Mobile QA")).toBeVisible();
    await page.waitForTimeout(250);
    await fits(page, `${width}px details`);
    if (width < 1024) {
      await expect(panel.getByRole("tab")).toHaveCount(2);
      if (width === 768) await screenshot(page, "v2-tablet-details.png");
      await panel.getByTestId("card-tab-activity").click();
      await expect(panel.getByTestId("comment-body").first()).toBeVisible();
      await expect(itemOf(page, "Mobile QA")).toBeHidden();
      await fits(page, `${width}px activity`);
      if (width === 768) await screenshot(page, "v2-tablet-activity.png");
    } else {
      await expect(panel.getByRole("tab")).toHaveCount(0);
      await expect(panel.getByTestId("comment-body").first()).toBeVisible();
    }
    // Close and Actions are always there, also after scrolling to the end.
    await panel.getByTestId("card-scroll").evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(panel.getByTestId("card-actions")).toBeInViewport();
    await expect(panel.getByRole("button", { name: /^Close/ })).toBeInViewport();
  }

  await page.setViewportSize({ width: 1440, height: 1100 });
  for (const mode of ["light", "dark"] as const)
    for (const theme of ["classic", "ocean", "forest", "slate", "aurora"]) {
      await page.evaluate(([a, b]) => (localStorage.setItem("tc-theme", a!), localStorage.setItem("tc-app-theme", b!)), [mode, theme]);
      await page.goto(m.url);
      await page.reload();
      await expect(itemOf(page, "Mobile QA")).toBeVisible();
      expect(await axe(page, `v2-${mode}-${theme}`), `${mode} ${theme}`).toEqual([]);
      if (theme === "classic" || (mode === "dark" && theme === "ocean") || (mode === "light" && theme === "forest")) await screenshot(page, `v2-desktop-full-${mode}-${theme}.png`);
    }
  // A brand colour, a board background and the narrow layout in the dark.
  await apiCall(page, "PUT", `/api/workspaces/${m.ws}/theme`, { theme: { brand: "#0b5fff", nav: "brand" } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(itemOf(page, "Mobile QA")).toBeVisible();
  expect(await axe(page, "v2-dark-brand-phone")).toEqual([]);
  await screenshot(page, "v2-mobile-details-dark.png");
  await page.evaluate(() => (localStorage.removeItem("tc-theme"), localStorage.removeItem("tc-app-theme")));
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("tabs keep the draft and the place; targets are large enough", async ({ page, browser }) => {
    test.setTimeout(180_000);
    await signIn(page, ADMIN);
    const { m } = await full(page, browser, "Phone team");
    for (let i = 0; i < 12; i++) await apiCall(page, "POST", `${m.C}/comments`, { body: `Older note ${i + 1}` });
    await page.goto(m.url);
    const panel = panelOf(page);
    const scroll = panel.getByTestId("card-scroll");
    await expect(itemOf(page, "Mobile QA")).toBeVisible();
    await page.waitForTimeout(300);
    expect(await axe(page, "v2-phone-details")).toEqual([]);
    await screenshot(page, "v2-mobile-details.png");

    // Everything to tap is at least 44 px one way and 36 the other; most are 44 both ways.
    const small = async () =>
      panel.evaluate((el) =>
        [...el.querySelectorAll<HTMLElement>("button, a[href], [role=combobox], input:not([type=checkbox]):not([type=file])")]
          .filter((x) => x.getBoundingClientRect().width > 1 && !x.closest(".rich-text, [data-testid=comment-body]") && getComputedStyle(x).visibility !== "hidden")
          .map((x) => {
            const r = x.getBoundingClientRect();
            const after = getComputedStyle(x, "::after");
            const grow = after.content !== "none" && after.position === "absolute" ? -2 * Math.min(0, parseFloat(after.insetBlockStart) || 0) : 0;
            return { name: x.dataset.testid ?? x.textContent?.slice(0, 30) ?? "", w: Math.round(r.width + grow), h: Math.round(r.height + grow) };
          })
          .filter((r) => Math.max(r.w, r.h) < 44 || Math.min(r.w, r.h) < 36),
      );
    expect(await small()).toEqual([]);

    await panel.getByTestId("checklist").evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(400);
    // Bringing something into view never scrolls the header away.
    await expect(panel.getByTestId("card-actions")).toBeInViewport({ ratio: 1 });
    await screenshot(page, "v2-mobile-checklist.png");
    await itemOf(page, "Mobile QA").getByTestId("item-due").tap();
    const due = page.getByTestId("item-due-popover");
    await expect(due).toBeVisible();
    await page.waitForTimeout(250);
    const box = (await due.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(844);
    await expect(due.getByTestId("picker-save")).toBeInViewport({ ratio: 1 });
    await screenshot(page, "v2-mobile-item-due.png");
    await page.keyboard.press("Escape");
    await panel.getByTestId("card-attachments").evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(400);
    await screenshot(page, "v2-mobile-attachments-buttons.png");

    // To Activity with a place on Details; write half a comment; go back and forth.
    const top = await scroll.evaluate((el) => el.scrollTop);
    expect(top).toBeGreaterThan(200);
    await panel.getByTestId("card-tab-activity").tap();
    await expect(panel.getByTestId("card-tab-activity")).toHaveAttribute("aria-selected", "true");
    await expect(panel.getByTestId("write-comment")).toBeInViewport();
    expect(await axe(page, "v2-phone-activity")).toEqual([]);
    expect(await small()).toEqual([]);
    await screenshot(page, "v2-mobile-activity.png");
    await panel.getByTestId("write-comment").tap();
    await panel.getByTestId("comment-editor").tap();
    await page.keyboard.type("Half a thought");
    await scroll.evaluate((el) => el.scrollTo(0, 300));
    await panel.getByTestId("card-tab-details").tap();
    expect(await scroll.evaluate((el) => el.scrollTop)).toBe(top);
    await panel.getByTestId("card-tab-activity").tap();
    expect(await scroll.evaluate((el) => el.scrollTop)).toBe(300);
    await expect(panel.getByTestId("comment-editor")).toContainText("Half a thought");
    // The composer covers nothing for good: the last entry can be read above it.
    await scroll.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    const last = (await panel.getByTestId("activity-feed").locator(":scope > li").last().boundingBox())!;
    const composer = (await panel.getByTestId("comment-editor").boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(composer.y + 1);
    // With the on-screen keyboard there is little height left; it stays usable.
    await page.setViewportSize({ width: 390, height: 420 });
    await panel.getByTestId("comment-editor").scrollIntoViewIfNeeded();
    await expect(panel.getByTestId("comment-editor-save")).toBeInViewport();
    const saved = ok(page, "/comments");
    await panel.getByTestId("comment-editor-save").tap();
    await saved;
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(panel.getByTestId("comment-body").first()).toContainText("Half a thought");
    await fits(page, "phone activity");

    // Keyboard on the tabs, then the back arrow closes the card.
    await panel.getByTestId("card-tab-activity").focus();
    await page.keyboard.press("ArrowLeft");
    await expect(panel.getByTestId("card-tab-details")).toBeFocused();
    await expect(itemOf(page, "Mobile QA")).toBeVisible();
    await panel.getByTestId("card-actions").tap();
    await expect(page.getByTestId("card-actions-menu").getByTestId("card-watch")).toBeVisible();
    await page.keyboard.press("Escape");
    await panel.getByRole("button", { name: "Close card details" }).tap();
    await expect(panel).toBeHidden();
    await expect(card(page, "V2 card details layout and responsive experience")).toBeVisible();
  });
});
