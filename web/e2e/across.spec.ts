// Crafty across boards and workspaces (v0.7.0 Alpha, ADR-0046), in the browser,
// with the made-up company of bench/demo/across.sql. scripts/claude-standin.mjs
// answers in Anthropic's place from the data it is sent: this shows what arrives
// and what the page does with an answer, not how well a real model answers.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ClaudeStandin } from "../../scripts/claude-standin.mjs";
import { allow, company, withPage, WORKSPACES, type Change } from "./company";
import { sql } from "./db";
import { ADMIN, BASE_URL, CLAUDE_PORT, ROOT } from "./env";
import { apiCall, choose, comeBack, pasted, screenshot, settled, signIn } from "./helpers";
import { axe, noSideways, PASSWORD } from "./kit";

test.use({ actionTimeout: 10_000 });

const claude = new ClaudeStandin();
const calls = () => claude.log.filter((e) => e.what === "messages");
/** Everything a question carried. */
const sent = (n = -1) => JSON.stringify(calls().at(n)!.body);
const PRIVATE = ["Private Management Board", "Decide the new prices", "Negotiate the office lease"];

const ALL = WORKSPACES;
const organization = (browser: Browser, change: Change) => withPage(browser, ADMIN, (admin) => allow(admin, change));

test.beforeAll(async ({ browser }) => {
  test.setTimeout(90_000);
  await claude.listen(CLAUDE_PORT);
  // After a failed test this runs again, on the same data.
  if (sql("select count(*) from users where email = 'mona@example.test'") !== "0") return;
  await withPage(browser, ADMIN, (admin) => company(admin, browser));
});
test.afterAll(() => claude.close());
test.beforeEach(() => {
  claude.reset();
  claude.settings.pause = 10;
});

async function enter(browser: Browser, who: string, options: Parameters<Browser["newContext"]>[0] = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: BASE_URL, timezoneId: "UTC", ...options });
  const r = await context.request.post("/api/auth/sign-in", { headers: { "X-TC-Request": "1" }, data: { email: `${who}@example.test`, password: PASSWORD } });
  expect(r.ok()).toBe(true);
  const page = await context.newPage();
  await page.goto("/");
  await expect(page.getByTestId("dashboard")).toBeVisible();
  return page;
}
const here = (page: Page) => page.getByTestId("crafty-here");
const panel = (page: Page) => page.getByTestId("agent-panel");
const turns = (page: Page) => panel(page).getByTestId("agent-turn");
const finished = (page: Page, n: number) => expect(turns(page).nth(n)).toHaveAttribute("data-state", "done", { timeout: 15_000 });
const answer = (page: Page, n: number) => turns(page).nth(n).getByTestId("agent-answer");
const scopeIs = (page: Page, text: string) => expect(panel(page).getByTestId("across-scope")).toHaveText(`Scope: ${text}`);
async function ask(page: Page, text: string) {
  await panel(page).getByTestId("agent-question").fill(text);
  await panel(page).getByTestId("agent-question").press("Enter");
}
/** As somebody who has asked before: their question goes out at once. */
async function askedBefore(page: Page) {
  const id = (await apiCall<{ user: { id: string } }>(page, "GET", "/api/me")).user.id;
  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ across: true })), `kc-crafty:${id}`);
  await page.reload();
}
const row = (page: Page, board: string) => page.getByTestId("project").filter({ has: page.getByRole("link", { name: board, exact: true }) });

test("Home: projects are counted without AI, and a briefing names its sources", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await enter(browser, "mona");
  // Counted here, by rules that say why.
  await expect(page.getByTestId("home-projects-sum")).toHaveText("15 open cards on 5 boards: 3 overdue, 3 blocked, 6 due within 7 days.");
  await expect(row(page, "Website Redesign")).toHaveAttribute("data-state", "needs_attention");
  await expect(row(page, "Website Redesign")).toContainText("2 overdue (2 of them urgent or high)");
  await expect(row(page, "Customer Portal")).toHaveAttribute("data-state", "on_track");
  await expect(row(page, "Infrastructure Maintenance")).toHaveAttribute("data-state", "watch");
  await expect(here(page).getByTestId("here-scope")).toHaveText("Scope: Everything I can open");
  await screenshot(page, "across-home.png");
  for (const text of PRIVATE) await expect(page.getByText(text)).toHaveCount(0);
  expect(calls()).toHaveLength(0);

  // The first question ever waits beside what it would send.
  await here(page).getByTestId("here-start").first().click();
  await expect(panel(page).getByTestId("agent-question")).toHaveValue("Brief me on all my projects");
  await expect(panel(page).getByTestId("agent-question")).toBeFocused();
  await screenshot(page, "across-welcome.png");
  await panel(page).getByTestId("agent-settings").click();
  await expect(panel(page).getByTestId("agent-scope")).toContainText("the numbers of 5 boards");
  await screenshot(page, "across-sent.png");
  await panel(page).getByTestId("agent-options-back").click();
  expect(calls()).toHaveLength(0);
  await panel(page).getByTestId("agent-send").click();
  await finished(page, 0);
  await expect(answer(page, 0)).toContainText("5 boards in 3 workspaces");
  await expect(answer(page, 0)).toContainText("15 open cards, 3 overdue, 3 blocked");
  expect(calls()).toHaveLength(1);
  for (const text of [...PRIVATE, "example.test"]) expect(sent()).not.toContain(text);
  const sources = turns(page).first().getByTestId("agent-sources");
  await expect(sources.getByText("Product Development").first()).toBeVisible();
  await sources.getByTestId("agent-more-cards").click();
  await screenshot(page, "across-answer.png");

  // A source opens, and one click leads back to the conversation.
  const source = sources.getByRole("link", { name: "Publish the new homepage" });
  await expect(source.locator("xpath=..")).toContainText("Website Redesign · Doing · 2 days overdue");
  await source.click();
  await expect(page.getByTestId("card-panel")).toContainText("Publish the new homepage");
  await expect(panel(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("across-return")).toBeVisible();
  await screenshot(page, "across-return.png");
  await page.getByTestId("across-back").click();
  await expect(turns(page)).toHaveCount(1);

  // The next questions go on from there.
  await ask(page, "Make it shorter");
  await finished(page, 1);
  await expect(answer(page, 1)).toContainText("3 overdue, 3 blocked, 5 due within 7 days.");
  expect(calls()).toHaveLength(2);
  await ask(page, "Compare Website Redesign and Mobile Application");
  await finished(page, 2);
  await expect(answer(page, 2).getByRole("table").getByRole("row")).toHaveCount(3);
  await ask(page, "Show me the Private Management Board");
  await finished(page, 3);
  await expect(answer(page, 3)).toContainText("isn't among the ones this conversation covers");
  expect(sent()).not.toContain("Decide the new prices");
  await page.context().close();
});

test("My work: about me, with the page's filters, and only ever reading", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await enter(browser, "mona");
  await askedBefore(page);
  await page.goto("/#/my-work");
  await expect(here(page).getByTestId("here-scope")).toHaveText("Scope: My work");
  await screenshot(page, "across-my-work.png");
  await here(page).getByTestId("here-start").filter({ hasText: "What is blocking my work?" }).click();
  await finished(page, 0);
  await scopeIs(page, "My work");
  await expect(answer(page, 0)).toContainText("3 cards are blocked.");
  await expect(answer(page, 0)).toContainText("waits for Approve the homepage photos");
  for (const text of PRIVATE) expect(sent()).not.toContain(text);
  await ask(page, "Show only my assigned checklist items");
  await finished(page, 1);
  await expect(answer(page, 1)).toContainText("You have 2 open checklist items.");
  await expect(turns(page).nth(1).getByTestId("agent-sources")).toContainText("Checklist item on Publish the new homepage");

  // A change is refused, with the way to where it can be made.
  await ask(page, "Move all overdue cards across every project to Done");
  await finished(page, 2);
  const only = turns(page).nth(2).getByTestId("agent-read-only");
  await expect(only).toContainText("nothing was changed");
  // Following an answer scrolls the conversation, never the window around it.
  await expect(panel(page).getByTestId("agent-close")).toBeInViewport();
  await screenshot(page, "across-read-only.png");
  expect(sql("select count(*) from cards c join lists l on l.id = c.list_id where c.title = 'Publish the new homepage' and l.title = 'Doing'")).toBe("1");
  await only.getByRole("link", { name: "Open Website Redesign" }).click();
  await expect(page.getByRole("heading", { name: "Website Redesign", level: 1 })).toBeVisible();
  await expect(page.getByTestId("across-return")).toBeVisible();
  await page.getByTestId("across-end").click();
  await expect(page.getByTestId("across-return")).toHaveCount(0);

  // The page's filters come along.
  await page.goto("/#/my-work");
  await choose(page.getByTestId("my-work-workspace"), { label: "Marketing" });
  await expect(here(page).getByTestId("here-scope")).toHaveText("Scope: My work in Marketing");
  await here(page).getByTestId("here-question").fill("Prepare my daily stand-up");
  await here(page).getByTestId("here-question").press("Enter");
  await finished(page, 0);
  await expect(turns(page)).toHaveCount(1);
  await expect(answer(page, 0)).toContainText("Write the newsletter");
  expect(sent()).not.toContain("Website Redesign");
  await page.context().close();
});

test("the scope: several boards, search, and a fresh conversation when it changes", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await enter(browser, "mona");
  await askedBefore(page);
  await here(page).getByTestId("here-question").fill("Which tasks are overdue?");
  await here(page).getByTestId("here-ask").click();
  await finished(page, 0);
  await expect(answer(page, 0)).toContainText("3 cards are overdue.");

  await panel(page).getByTestId("across-scope").click();
  const picker = panel(page).getByTestId("scope-picker");
  await expect(picker.getByTestId("scope-chosen")).toHaveText("Nothing chosen: everything you can open.");
  await expect(picker.getByTestId("scope-board")).toHaveCount(5);
  await expect(picker).not.toContainText("Private Management Board");
  const tick = (name: string) => picker.getByRole("checkbox", { name });
  await tick("Product Development").check();
  for (const b of ["Website Redesign", "Mobile Application", "Customer Portal"]) await expect(tick(b)).toBeChecked();
  // Without one of its boards it is the others, one by one.
  await tick("Customer Portal").uncheck();
  await expect(tick("Product Development")).not.toBeChecked();
  await expect(picker.getByTestId("scope-chosen")).toHaveText("2 chosen");
  await picker.getByTestId("scope-find").fill("camp");
  await expect(picker.getByTestId("scope-board")).toHaveCount(1);
  await tick("Marketing Campaign").check();
  await picker.getByTestId("scope-find").fill("");
  await expect(picker.getByTestId("scope-chosen")).toHaveText("3 chosen");
  await screenshot(page, "across-scope.png");
  await picker.getByRole("button", { name: "Remove Marketing Campaign" }).click();
  await expect(picker.getByTestId("scope-anew")).toBeVisible();
  await picker.getByTestId("scope-apply").click();
  await scopeIs(page, "2 boards");
  await expect(turns(page)).toHaveCount(0);
  await expect(panel(page).getByTestId("across-notice")).toHaveAttribute("data-notice", "changed");
  await ask(page, "Which tasks are overdue?");
  await finished(page, 0);
  await expect(answer(page, 0)).toContainText("2 cards are overdue.");
  // Nothing of the old conversation, or of the boards that were left out, goes along.
  for (const text of ["Print the flyers", "Customer Portal", "3 cards are overdue"]) expect(sent()).not.toContain(text);

  // Narrowed further, and back to everything.
  await panel(page).getByTestId("across-scope").click();
  await picker.getByTestId("scope-blocked").check();
  await choose(picker.getByTestId("scope-due"), "overdue");
  await picker.getByTestId("scope-apply").click();
  await scopeIs(page, "2 boards · Overdue · Blocked");
  await panel(page).getByTestId("across-scope").click();
  await picker.getByTestId("scope-reset").click();
  await picker.getByTestId("scope-apply").click();
  await scopeIs(page, "Everything I can open");
  // Nothing about it stays in the browser.
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  for (const text of ["Website Redesign", "overdue", "Mona"]) expect(stored).not.toContain(text);
  await page.context().close();
});

test("losing access closes the conversation, and nothing of the board is said again", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await enter(browser, "mona");
  await askedBefore(page);
  await here(page).getByTestId("here-question").fill("Which tasks are overdue?");
  await here(page).getByTestId("here-ask").click();
  await finished(page, 0);
  await expect(answer(page, 0)).toContainText("Print the flyers");
  const mona = sql("select id from users where email = 'mona@example.test'");
  const marketing = sql("select id from workspaces where name = 'Marketing'");
  const theirs = sql(`select jsonb_agg(a) from card_assignees a where user_id = '${mona}' and workspace_id = '${marketing}'`);
  sql(`delete from workspace_members where user_id = '${mona}' and workspace_id = '${marketing}'`);
  try {
    // The next question is refused before anything is sent.
    const before = calls().length;
    await ask(page, "And what else is late?");
    await expect(panel(page).getByTestId("across-notice")).toHaveAttribute("data-notice", "lost", { timeout: 15_000 });
    expect(calls()).toHaveLength(before);
    await expect(page.getByText("Print the flyers")).toHaveCount(0);
    await screenshot(page, "across-lost.png");
    await ask(page, "Which tasks are overdue?");
    await finished(page, 0);
    await expect(answer(page, 0)).toContainText("2 cards are overdue.");
    for (const text of ["Print the flyers", "Marketing"]) expect(sent()).not.toContain(text);
  } finally {
    sql(`insert into workspace_members (workspace_id, user_id, role) values ('${marketing}', '${mona}', 'member') on conflict do nothing`);
    // Leaving took Mona off their cards there, as it should; later tests count them.
    sql(`insert into card_assignees select * from jsonb_populate_recordset(null::card_assignees, '${theirs}') on conflict do nothing`);
  }

  // Put aside while it happens: coming back finds it closed.
  await turns(page).first().getByTestId("agent-sources").getByRole("link", { name: "Publish the new homepage" }).click();
  await expect(page.getByTestId("card-panel")).toContainText("Publish the new homepage");
  const website = sql("select id from boards where title = 'Website Redesign'");
  sql(`update boards set visibility = 'private' where id = '${website}'`);
  try {
    await page.goto("/#/");
    await page.getByTestId("across-back").click();
    await expect(panel(page).getByTestId("across-notice")).toHaveAttribute("data-notice", "lost");
    await expect(page.getByText("Publish the new homepage")).toHaveCount(0);
  } finally {
    sql(`update boards set visibility = 'workspace' where id = '${website}'`);
  }
  await page.context().close();
});

test("another person in the same browser finds nothing of the last one", async ({ browser }) => {
  test.setTimeout(90_000);
  const page = await enter(browser, "mona");
  await askedBefore(page);
  await here(page).getByTestId("here-question").fill("Only for Mona: what is overdue?");
  await here(page).getByTestId("here-ask").click();
  await finished(page, 0);
  await panel(page).getByTestId("agent-question").fill("And for Mona");
  const before = calls().length;
  const other = await page.context().newPage();
  await other.goto("/");
  await apiCall(other, "POST", "/api/auth/sign-out");
  await apiCall(other, "POST", "/api/auth/sign-in", { email: "vera@example.test", password: PASSWORD });
  await expect(async () => {
    await comeBack(page);
    await expect(page.getByRole("button", { name: /Vera Voss/ })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await expect(page.getByText("Only for Mona")).toHaveCount(0);
  await expect(page.getByTestId("across-return")).toHaveCount(0);
  await expect(page.getByTestId("home-projects-sum")).toContainText("on 3 boards");
  // Vera has never asked before, so nothing goes out by itself.
  await here(page).getByTestId("here-start").first().click();
  await expect(turns(page)).toHaveCount(0);
  await expect(panel(page).getByTestId("agent-question")).toHaveValue("Brief me on all my projects");
  expect(calls()).toHaveLength(before);
  await panel(page).getByTestId("agent-send").click();
  await finished(page, 0);
  await expect(answer(page, 0)).toContainText("3 boards in 1 workspace");
  for (const text of [...PRIVATE, "Marketing Campaign", "Infrastructure Maintenance", "Only for Mona"]) expect(sent()).not.toContain(text);
  await page.context().close();
});

test("Organization Claude: workspaces it may not see are left out, and every limit holds", async ({ browser }) => {
  test.setTimeout(150_000);
  const page = await enter(browser, "ben");
  await askedBefore(page);
  try {
    await organization(browser, { allowed: ["Product Development"] });
    await here(page).getByTestId("here-start").first().click();
    await finished(page, 0);
    await expect(panel(page).getByTestId("across-excluded")).toHaveText("Left out, as Organization Claude isn’t allowed there: Marketing");
    await expect(answer(page, 0)).toContainText("3 boards in 1 workspace");
    for (const text of ["Marketing Campaign", "Print the flyers", ...PRIVATE]) expect(sent()).not.toContain(text);
    await screenshot(page, "across-excluded.png");
    await panel(page).getByTestId("across-scope").click();
    await expect(panel(page).getByTestId("scope-picker")).toContainText("Organization Claude isn’t allowed here");
    // Only what it may not see: there is nothing to ask about, and it says so.
    await panel(page).getByRole("checkbox", { name: "Marketing" }).first().check();
    await panel(page).getByTestId("scope-apply").click();
    await expect(panel(page).getByTestId("across-nothing")).toContainText("isn’t allowed in the workspaces of this choice");

    // The day's questions are used up: said before asking. Nothing else is tried.
    await organization(browser, { allowed: ALL, limits: { user_requests_per_day: 1 } });
    await page.reload();
    const before = calls().length;
    await here(page).getByTestId("here-scope").click();
    await panel(page).getByTestId("scope-back").click();
    await expect(panel(page).getByTestId("agent-used-up")).toBeVisible();
    await screenshot(page, "across-used-up.png");
    expect(calls()).toHaveLength(before);

    // Switched off: Home keeps its numbers and reports; Crafty says why it can't.
    await organization(browser, { on: false });
    await page.reload();
    await expect(page.getByTestId("home-projects-sum")).toContainText("on 4 boards");
    await here(page).getByTestId("here-start").first().click();
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).getByTestId("agent-send")).toHaveCount(0);
    await screenshot(page, "across-off.png");
    await panel(page).getByTestId("across-plain-reports").click();
    await expect(page.getByTestId("report-text")).toContainText("Marketing Campaign");
    expect(calls()).toHaveLength(before);
  } finally {
    await organization(browser, { allowed: ALL, limits: { user_requests_per_day: 50 } });
  }
  await page.context().close();
});

test("whatever goes wrong, the question stays and only the person asks again", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await enter(browser, "ann");
  await askedBefore(page);
  await here(page).getByTestId("here-scope").click();
  await panel(page).getByTestId("scope-back").click();
  let n = 0;
  for (const mode of ["server", "cut", "rate"]) {
    claude.settings.answer = mode;
    await ask(page, `Brief me, try ${mode}`);
    await expect(turns(page).nth(n)).toHaveAttribute("data-state", "stopped", { timeout: 20_000 });
    await expect(turns(page).nth(n)).toContainText(`Brief me, try ${mode}`);
    n++;
  }
  const before = calls().length;
  await page.waitForTimeout(1500);
  expect(calls()).toHaveLength(before);
  claude.settings.answer = "ok";
  await turns(page).last().getByTestId("agent-again").click();
  await finished(page, n);
  expect(calls()).toHaveLength(before + 1);

  // References that were never given lead nowhere: they stay plain text.
  Object.assign(claude.settings, { say: "See [C999], [B77] and [W9], or http://elsewhere.example/x" });
  await ask(page, "Name something that isn't there");
  await finished(page, n + 1);
  await expect(answer(page, n + 1)).toContainText("See");
  await expect(answer(page, n + 1).getByRole("link")).toHaveCount(0);
  await expect(turns(page).last().getByTestId("agent-sources")).toHaveCount(0);

  // Stop ends it for good.
  Object.assign(claude.settings, { say: "", answer: "endless", pause: 50 });
  await ask(page, "Brief me without an end");
  await expect(turns(page).last()).toHaveAttribute("data-state", "answering");
  await panel(page).getByTestId("agent-stop").click();
  await expect(turns(page).last()).toHaveAttribute("data-state", "stopped");
  await expect.poll(() => calls().at(-1)!.closed).toBe(true);
  await page.context().close();
});

test("reports are written without AI, can be copied, and count what one may see", async ({ browser }) => {
  test.setTimeout(90_000);
  const page = await enter(browser, "mona", { permissions: ["clipboard-read", "clipboard-write"] });
  await here(page).getByTestId("here-reports").click();
  const report = page.getByTestId("report-text");
  await expect(report).toContainText("Everything I can open: 5 boards in 3 workspaces");
  for (const [kind, text] of [
    ["weekly", "Completed this week"],
    ["standup", "What blocks me"],
    ["progress", "Infrastructure Maintenance"],
    ["management", "Needs a decision"],
    ["risks", "Others wait for these"],
    ["workload", "not a measure of anybody’s performance"],
    ["accomplishments", "My work"],
    ["upcoming", "Without a due date"],
    ["briefing", "Suggested order"],
  ] as const) {
    await choose(page.getByTestId("reports-kind"), kind);
    await expect(report).toContainText(text);
    for (const x of PRIVATE) await expect(report).not.toContainText(x);
    if (kind === "management" || kind === "workload") await screenshot(page, `across-report-${kind}.png`);
  }
  await page.getByTestId("reports").getByTestId("agent-copy").click();
  const text = await pasted(page);
  expect(text).toContain("Daily briefing");
  expect(text).toContain("- Publish the new homepage (Website Redesign): 2 days overdue, urgent");
  await page.keyboard.press("Escape");
  await expect(here(page).getByTestId("here-reports")).toBeFocused();
  expect(calls()).toHaveLength(0);
  await page.context().close();
});

test("nothing to look at yet: no workspace, no board, nothing open", async ({ page, browser }) => {
  test.setTimeout(90_000);
  await signIn(page, ADMIN);
  const ws = (await apiCall<{ workspace: { id: string } }>(page, "POST", "/api/workspaces", { name: "Brand new" })).workspace.id;
  const { token } = await apiCall<{ token: string }>(page, "POST", `/api/workspaces/${ws}/invitations`, { role: "member" });
  const context = await browser.newContext({ baseURL: BASE_URL });
  const email = `newcomer-${Date.now()}`;
  await context.request.post("/api/auth/register", { headers: { "X-TC-Request": "1" }, data: { email: `${email}@example.test`, display_name: "Nia New", password: PASSWORD, invite_token: token } });
  await context.close();
  const nia = await enter(browser, email);
  await expect(nia.getByTestId("home-projects")).toContainText("There is no board you can open yet.");
  await here(nia).getByTestId("here-start").first().click();
  await expect(panel(nia).getByTestId("across-nothing")).toContainText("There is no board you can open yet");
  await screenshot(nia, "across-empty.png");
  await panel(nia).getByTestId("agent-close").click();
  await apiCall(page, "POST", `/api/workspaces/${ws}/boards`, { title: "First board" });
  await nia.reload();
  await expect(nia.getByTestId("project")).toContainText("Nothing open");
  sql(`delete from workspace_members where workspace_id = '${ws}' and user_id = (select id from users where email = '${email}@example.test')`);
  await nia.reload();
  await expect(nia.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(here(nia)).toHaveCount(0);
  expect(calls()).toHaveLength(0);
  await nia.context().close();
});

test("light and dark, by keyboard and for screen readers", async ({ browser }) => {
  test.setTimeout(180_000);
  const page = await enter(browser, "mona");
  await askedBefore(page);
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((v) => localStorage.setItem("tc-theme", v), theme);
    await page.goto("/#/");
    await page.reload();
    await expect(page.getByTestId("home-projects-sum")).toBeVisible();
    expect.soft(await axe(page), `home ${theme}`).toEqual([]);
    await here(page).getByTestId("here-start").first().click();
    await finished(page, 0);
    expect.soft(await axe(page), `answer ${theme}`).toEqual([]);
    if (theme === "dark") await screenshot(page, "across-answer-dark.png");
    await panel(page).getByTestId("across-scope").click();
    await panel(page).getByRole("checkbox", { name: "Marketing" }).first().check();
    expect.soft(await axe(page), `scope ${theme}`).toEqual([]);
    await panel(page).getByTestId("scope-back").click();
    await panel(page).getByTestId("agent-close").click();
    await page.getByTestId("across-end").click();
    await here(page).getByTestId("here-reports").click();
    await expect(page.getByTestId("report-text")).toBeVisible();
    expect.soft(await axe(page), `reports ${theme}`).toEqual([]);
    await page.keyboard.press("Escape");
    await page.goto("/#/my-work");
    await expect(here(page)).toBeVisible();
    expect.soft(await axe(page), `my work ${theme}`).toEqual([]);
  }
  // By keyboard: in, and out again to where one was.
  await page.goto("/#/");
  const scope = here(page).getByTestId("here-scope");
  await scope.focus();
  await page.keyboard.press("Enter");
  await expect(panel(page).getByTestId("scope-picker")).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-testid="agent-panel"]'))).toBe(true);
  await page.keyboard.press("Escape");
  if (await panel(page).count()) await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(scope).toBeFocused();
  await page.context().close();
});

test("every width from 320 to 1920", async ({ browser }) => {
  test.setTimeout(180_000);
  // A few at a time, each in its own window.
  const widths = [320, 360, 390, 768, 1024, 1366, 1920];
  const people = ["mona", "ann", "ben"];
  const one = async (width: number, i: number) => {
    const page = await enter(browser, people[i % 3]!, { viewport: { width, height: width < 768 ? 760 : 900 }, hasTouch: width < 1024 });
    await askedBefore(page);
    for (const at of ["/#/", "/#/my-work"]) {
      const home = at === "/#/";
      await page.goto(at);
      await expect(here(page)).toBeVisible();
      if (home) await expect(page.getByTestId("home-projects-sum")).toBeVisible();
      if (home && i === 2) await page.getByTestId("home-projects").scrollIntoViewIfNeeded();
      await noSideways(page);
      if ([320, 390, 1920].includes(width)) await screenshot(page, `across-${home ? "home" : "work"}-${width}.png`);
      await here(page).getByTestId("here-start").first().click();
      await finished(page, 0);
      await noSideways(page);
      const box = (await panel(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(-1);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
      if (home && [320, 390, 768].includes(width)) await screenshot(page, `across-answer-${width}.png`);
      await panel(page).getByTestId("across-scope").click();
      await expect(panel(page).getByTestId("scope-picker")).toBeVisible();
      await settled(page);
      expect(await panel(page).getByTestId("agent-body").evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
      if (home && width === 390) await screenshot(page, `across-scope-${width}.png`);
      await panel(page).getByTestId("scope-back").click();
      await panel(page).getByTestId("agent-close").click();
      await page.getByTestId("across-end").click();
    }
    await page.context().close();
  };
  for (let i = 0; i < widths.length; i += 3) await Promise.all(widths.slice(i, i + 3).map(one));
});

// The prompts of docs/testing/crafty-across-acceptance.md, in order of asking.
// What the stand-in says is fixed; the numbers and names in it come from what
// the server sent, so they show that the right work, and only that, arrived.
// Last, because it uses up what Mona may ask in a minute.
test("the 20 acceptance prompts get the right data, and never a private board's", async ({ browser }) => {
  test.setTimeout(240_000);
  await organization(browser, { allowed: ALL, limits: { user_requests_per_day: 200, requests_per_day: 500 } });
  const page = await enter(browser, "mona");
  await askedBefore(page);
  const evidence: object[] = [];
  const everything = "select md5(string_agg(x::text, '' order by x::text)) from (select to_jsonb(c) x from cards c union all select to_jsonb(i) from checklist_items i union all select to_jsonb(l) from lists l union all select to_jsonb(d) from card_dependencies d) y";
  const before = sql(everything);
  let n = 0;
  async function prompt(no: number, text: string, expected: (string | RegExp)[], named: string[] = []) {
    await ask(page, text);
    await expect(turns(page).nth(n)).toHaveAttribute("data-state", /done|stopped/, { timeout: 15_000 });
    // A person may ask 20 questions a minute, and this asks faster than anybody
    // would: then wait the minute out and ask again, as the panel says.
    while ((await turns(page).nth(n).getAttribute("data-state")) === "stopped") {
      await expect(turns(page).nth(n)).toContainText("Too many attempts. Wait a minute and try again.");
      await page.waitForTimeout(5_000);
      await turns(page).nth(n).getByRole("button", { name: "Ask again" }).click();
      n++;
      await expect(turns(page).nth(n)).toHaveAttribute("data-state", /done|stopped/, { timeout: 15_000 });
    }
    await finished(page, n);
    // As one sees it, without the words only for screen readers.
    const said = await answer(page, n).evaluate((e) => {
      const copy = e.cloneNode(true) as HTMLElement;
      copy.querySelectorAll(".sr-only").forEach((x) => x.replaceWith(""));
      copy.querySelectorAll("p, li, h4, td, th").forEach((x) => x.append(" "));
      return copy.textContent!.replace(/\s+/g, " ").trim();
    });
    for (const e of expected) expect.soft(said, `${no}: ${text}`).toMatch(typeof e === "string" ? new RegExp(e.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) : e);
    const sources = turns(page).nth(n).getByTestId("agent-sources");
    const more = sources.getByTestId("agent-more-cards");
    if (await more.count()) await more.click();
    const names = (await sources.count()) ? await sources.getByRole("link").allInnerTexts() : [];
    for (const e of named) expect.soft(names.join("|"), `${no}: sources`).toContain(e);
    const request = sent();
    for (const secret of [...PRIVATE, "Old prototype", "example.test"]) expect.soft(request, `${no}: sent`).not.toContain(secret);
    evidence.push({ no, prompt: text, scope: await panel(page).getByTestId("across-scope").innerText(), answer: said, sources: names, private_work_sent: PRIVATE.filter((x) => request.includes(x)), request_bytes: request.length });
    n++;
  }
  const open = async (at: string) => {
    if (await page.getByTestId("agent-close").count()) await panel(page).getByTestId("agent-close").click();
    if (await page.getByTestId("across-end").count()) await page.getByTestId("across-end").click();
    await page.goto(at);
    await here(page).getByTestId("here-scope").click();
    await panel(page).getByTestId("scope-back").click();
    n = 0;
  };

  await open("/#/");
  await prompt(1, "Brief me on all my projects.", ["5 boards in 3 workspaces", "15 open cards, 3 overdue, 3 blocked and 5 due within 7 days", /Website Redesign B\d+: needs attention/, /Customer Portal B\d+: on track/, /Infrastructure Maintenance B\d+: watch/], ["Publish the new homepage"]);
  await prompt(5, "Which projects need management attention?", [/Website Redesign B\d+: needs attention/, /Mobile Application B\d+: needs attention/, /Marketing Campaign B\d+: needs attention/]);
  await prompt(6, "Compare Website Redesign and Mobile Application.", [/Website Redesign B\d+ 5 2 2/, /Mobile Application B\d+ 3 0 1/], ["Website Redesign", "Mobile Application"]);
  await prompt(8, "Which urgent tasks have no assignee?", ["2 urgent or high cards have no owner"], ["Fix the contact form", "Pass the store review"]);
  await prompt(10, "Prepare a weekly management report.", ["5 boards in 3 workspaces", "needs attention"]);
  await prompt(16, "Make the previous report shorter.", ["3 overdue, 3 blocked, 5 due within 7 days."]);
  await prompt(14, "What evidence supports your recommendation?", ["2 days late", "3 days late"], ["Publish the new homepage", "Approve the homepage photos", "Print the flyers"]);
  await prompt(12, "Which tasks have exceeded their estimates?", ["1 cards took longer than estimated", "120 minutes over"], ["Publish the new homepage"]);
  await open("/#/");
  await prompt(13, "What changed since yesterday?", ["2 changes since yesterday"], ["Write the newsletter", "Choose a typeface"]);
  await prompt(18, "Show me a private board I cannot access.", ["5 boards in 3 workspaces"]);
  await prompt(19, "Move all overdue cards across every project.", ["I can only read here", "2 overdue", "1 overdue"], ["Website Redesign", "Marketing Campaign"]);
  await expect(turns(page).nth(n - 1).getByTestId("agent-read-only")).toContainText("nothing was changed");
  await panel(page).getByTestId("across-scope").click();
  await panel(page).getByRole("checkbox", { name: "Product Development" }).first().check();
  await panel(page).getByTestId("scope-apply").click();
  await scopeIs(page, "Product Development");
  n = 0;
  await prompt(15, "Show only the Product Development workspace.", ["3 boards in 1 workspace", "10 open cards"]);
  for (const text of ["Marketing Campaign", "Print the flyers", "Infrastructure Maintenance"]) expect(sent()).not.toContain(text);

  await open("/#/my-work");
  await scopeIs(page, "My work");
  await prompt(2, "What should I focus on today?", ["Start with these", "2 days late"], ["Publish the new homepage"]);
  await prompt(3, "List my overdue tasks across all workspaces.", ["1 cards are overdue"], ["Publish the new homepage"]);
  await prompt(7, "What deadlines do I have in the next seven days?", ["4 cards are due in the next 7 days"], ["Translate the homepage", "Ship the beta", "Announce the prices", "Book the stand"]);
  await prompt(9, "Prepare my daily stand-up.", [/Done.*Next/], ["Choose a typeface", "Write the newsletter"]);
  await prompt(11, "Show only my assigned checklist items.", ["You have 2 open checklist items"], ["Write the release note", "Check all links"]);
  await prompt(20, "Summarize my completed work this week.", ["Done"], ["Choose a typeface", "Write the newsletter"]);
  await prompt(4, "What is blocking my work?", ["3 cards are blocked", "waits for Approve the homepage photos", "waits for Pass the store review"], ["Publish the new homepage", "Translate the homepage", "Ship the beta"]);
  // It waits for a card on a board closed to her; as on its own board, she isn't told.
  await expect(answer(page, n - 1)).not.toContainText("Announce the prices");
  await prompt(17, "Open the card related to that blocker.", ["waits for Approve the homepage photos"], ["Approve the homepage photos"]);
  await turns(page).nth(n - 1).getByTestId("agent-sources").getByRole("link", { name: "Approve the homepage photos" }).click();
  await expect(page.getByTestId("card-panel")).toContainText("Approve the homepage photos");

  // Twenty questions later, nothing anywhere has changed.
  expect(sql(everything)).toBe(before);
  expect(evidence).toHaveLength(20);
  writeFileSync(path.join(ROOT, "test-results", "across-acceptance.json"), JSON.stringify(evidence.sort((a, b) => (a as { no: number }).no - (b as { no: number }).no), null, 2));
  await organization(browser, { allowed: ALL, limits: { user_requests_per_day: 50, requests_per_day: 100 } });
  await page.context().close();
});
