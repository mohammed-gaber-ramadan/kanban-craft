// Phase 1A mandatory journey: registration → authentication → workspace → board
// → lists → cards → drag and drop (mouse + keyboard) → persistence after refresh,
// plus rollback, sign-out, registration policy and cross-workspace denial.
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, MEMBER, PART } from "./env";
import { card, cardTitles, lane, mouseDrag, signIn, waitForMove, screenshot as shot } from "./helpers";

test.describe.configure({ mode: "serial" });

let page: Page;
let boardUrl = "";

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
});

test.afterAll(async () => {
  await page.close();
});

async function addItems(composerTestId: string, scope: ReturnType<Page["locator"]> | Page, label: string, titles: string[], urlPart: string) {
  await scope.getByTestId(composerTestId).click();
  const input = scope.getByLabel(label);
  for (const t of titles) {
    const saved = page.waitForResponse((r) => r.url().endsWith(urlPart) && r.request().method() === "POST" && r.status() === 201);
    await input.fill(t);
    await input.press("Enter");
    await saved;
  }
  await input.press("Escape");
}

/** The journey also runs in other parts (scripts/e2e-parts.mjs); one of them takes the pictures. */
const screenshot: typeof shot = async (...args) => {
  if (PART === 1) await shot(...args);
};

test("first run: the first account becomes the administrator", async () => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Set up Kanban Craft" })).toBeVisible();
  await screenshot(page, "desktop-setup.png");
  await page.getByLabel("Your name").fill(ADMIN.name);
  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Create administrator account" }).click();
  await expect(page.getByRole("heading", { name: "Welcome to Kanban Craft" })).toBeVisible();
  // The session cookie is HttpOnly: scripts cannot read it and nothing is in storage.
  const cookies = await page.context().cookies();
  const session = cookies.find((c) => c.name === "tc_session");
  expect(session?.httpOnly).toBe(true);
  expect(session?.sameSite).toBe("Lax");
  expect(await page.evaluate(() => document.cookie)).not.toContain("tc_session");
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toMatch(/session|token/i);
});

test("create workspace, board, lists and cards", async () => {
  await page.getByLabel("Workspace name").fill("Studio");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByRole("heading", { name: "Studio", level: 1 })).toBeVisible();

  await page.getByRole("button", { name: "New board" }).click();
  await page.getByLabel("Board title").fill("Launch");
  await page.getByRole("button", { name: "Create board" }).click();
  await expect(page.getByRole("heading", { name: "Launch", level: 1 })).toBeVisible();
  boardUrl = page.url();

  await addItems("add-list", page, "List title", ["To do", "Doing", "Done"], "/lists");
  await expect(page.getByTestId("lane")).toHaveCount(3);
  await addItems("add-card", lane(page, "To do"), "Card title", ["Brief", "Draft", "Review"], "/cards");
  expect(await cardTitles(page, "To do")).toEqual(["Brief", "Draft", "Review"]);
  await expect(lane(page, "To do").getByText("3 cards")).toBeVisible();
});

test("mouse drag between lists and within a list persists after refresh", async () => {
  let moved = waitForMove(page);
  await mouseDrag(page, card(page, "Draft"), lane(page, "Doing").locator("ol"));
  await expect.poll(() => cardTitles(page, "Doing")).toEqual(["Draft"]);
  expect((await moved).status()).toBe(200);

  await expect(page.getByTestId("board-canvas")).toHaveAttribute("data-dnd-state", "idle");
  moved = waitForMove(page);
  await mouseDrag(page, card(page, "Review"), card(page, "Brief"), { position: "top" });
  expect((await moved).status()).toBe(200);
  await expect.poll(() => cardTitles(page, "To do")).toEqual(["Review", "Brief"]);

  await page.reload();
  await expect(page.getByRole("button", { name: /^Account:/ })).toBeVisible();
  await expect(lane(page, "Doing").getByTestId("card")).toHaveCount(1);
  expect(await cardTitles(page, "To do")).toEqual(["Review", "Brief"]);
  expect(await cardTitles(page, "Doing")).toEqual(["Draft"]);
  await screenshot(page, "desktop-board-light.png");
});

test("keyboard drag and drop moves a card to the next list", async () => {
  const brief = card(page, "Brief");
  await brief.focus();
  await expect(brief).toHaveAttribute("aria-roledescription", "sortable");
  const moved = waitForMove(page);
  await page.keyboard.press("Space");
  await page.waitForTimeout(200);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(300);
  await page.keyboard.press("Space");
  expect((await moved).status()).toBe(200);
  await expect.poll(() => cardTitles(page, "Doing")).toContain("Brief");
  await page.reload();
  await expect(lane(page, "Doing").getByTestId("card")).toHaveCount(2);
  expect(await cardTitles(page, "To do")).toEqual(["Review"]);
  expect((await cardTitles(page, "Doing")).sort()).toEqual(["Brief", "Draft"]);
});

test("a failed move is rolled back with an error message", async () => {
  await page.route("**/move", (route) =>
    route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal_error" } }) }),
  );
  const failed = waitForMove(page);
  await mouseDrag(page, card(page, "Review"), lane(page, "Done").locator("ol"));
  await failed;
  await expect(page.getByText("Couldn't move the card. It was put back.")).toBeVisible();
  await expect(lane(page, "To do").getByTestId("card")).toHaveCount(1);
  expect(await cardTitles(page, "To do")).toEqual(["Review"]);
  expect(await cardTitles(page, "Done")).toEqual([]);
  await page.unroute("**/move");
  await page.reload();
  await expect.poll(() => cardTitles(page, "To do")).toEqual(["Review"]);
});

test("sign out, invalid credentials are rejected, sign in again", async () => {
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByText("Registration on this installation is by invitation only.")).toBeVisible();
  // After sign-out the old session no longer works.
  const me = await page.request.get("/api/me");
  expect(me.status()).toBe(401);

  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Password").fill("not the right password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toHaveText("Email or password is incorrect.");
  await screenshot(page, "desktop-sign-in-error.png");

  await signIn(page, ADMIN);
});

test("registration policy and cross-workspace isolation in the browser", async ({ browser }) => {
  // Registration is invite-only by default; the administrator opens it.
  const anonymous = await browser.newContext();
  const probe = await anonymous.newPage();
  const closed = await probe.request.post("/api/auth/register", {
    headers: { "X-TC-Request": "1" },
    data: { email: MEMBER.email, display_name: MEMBER.name, password: MEMBER.password },
  });
  expect(closed.status()).toBe(403);

  await page.getByRole("button", { name: /^Account:/ }).click();
  const toggled = page.waitForResponse((r) => r.url().endsWith("/admin/registration") && r.status() === 200);
  await page.getByRole("menuitemcheckbox", { name: /Open registration/ }).click();
  await toggled;
  // The answer must not make the page think the server is an older version.
  await expect(page.getByText("Anyone can create an account.")).toBeVisible();
  await expect(page.getByTestId("update-banner")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await probe.goto("/");
  await probe.getByRole("button", { name: "Create account" }).click();
  await probe.getByLabel("Your name").fill(MEMBER.name);
  await probe.getByLabel("Email").fill(MEMBER.email);
  await probe.getByLabel("Password").fill(MEMBER.password);
  await probe.getByRole("button", { name: "Create account" }).click();
  await expect(probe.getByRole("heading", { name: "Welcome to Kanban Craft" })).toBeVisible();
  await probe.getByLabel("Workspace name").fill("Member space");
  await probe.getByRole("button", { name: "Create workspace" }).click();
  await expect(probe.getByRole("heading", { name: "Member space", level: 1 })).toBeVisible();

  // The member opens the administrator's board link: nothing is revealed, and
  // they land on their own home dashboard.
  await probe.goto(boardUrl);
  await expect(probe.getByTestId("dashboard")).toBeVisible();
  await expect(probe.getByRole("heading", { name: /Hello/, level: 1 })).toBeVisible();
  await expect(probe.getByText("Launch")).toHaveCount(0);
  await expect(probe.getByText("Studio")).toHaveCount(0);
  const [, , wsId, , boardId] = new URL(boardUrl).hash.split("/");
  const api = await probe.request.get(`/api/workspaces/${wsId}/boards/${boardId}`);
  expect(api.status()).toBe(404);
  await anonymous.close();

  // Back to invite-only.
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("menuitemcheckbox", { name: /Open registration/ }).click();
  await page.keyboard.press("Escape");
});
