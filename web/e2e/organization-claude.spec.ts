// Organization Claude (v0.6.0 Alpha combined, ADR-0042), in the browser.
// scripts/claude-standin.mjs stands in for Anthropic's Messages API; no real
// API key, credit balance, or account is ever touched.
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { ClaudeStandin } from "../../scripts/claude-standin.mjs";
import { ADMIN, BASE_URL, CLAUDE_PORT } from "./env";
import { apiCall, card, screenshot, signIn } from "./helpers";
import { axe, make, noon, noSideways, PASSWORD, panelOf, type Id } from "./kit";

test.use({ actionTimeout: 10_000 });

const claude = new ClaudeStandin();
const calls = () => claude.log.filter((e) => e.what === "messages");
const KEY = "sk-ant-api03-browser-test-key-0000000000-AAAA";
const NEXT = "sk-ant-api03-browser-test-key-1111111111-BBBB";

test.beforeAll(() => claude.listen(CLAUDE_PORT));
test.afterAll(() => claude.close());
test.beforeEach(() => claude.reset());

interface Person {
  name: string;
  email: string;
  id: string;
  page: Page;
  context: BrowserContext;
}
let serial = 0;
async function person(admin: Page, browser: Browser, ws: string, name: string, role = "member"): Promise<Person> {
  const { token } = await apiCall<{ token: string }>(admin, "POST", `/api/workspaces/${ws}/invitations`, { role });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: BASE_URL });
  const page = await context.newPage();
  page.on("dialog", (d) => void d.accept());
  await page.goto("/");
  const first = name.split(" ")[0]!.toLowerCase();
  const email = `${first}-org-${Date.now()}-${serial++}@example.test`;
  const r = await page.request.post("/api/auth/register", {
    headers: { "X-TC-Request": "1" },
    data: { email, display_name: name, password: PASSWORD, invite_token: token },
  });
  expect(r.status()).toBe(201);
  await page.goto("/");
  return { name, email, id: ((await r.json()) as { user: Id }).user.id, page, context };
}

const panel = (page: Page) => page.getByTestId("agent-panel");
const turns = (page: Page) => panel(page).getByTestId("agent-turn");
const finished = (page: Page, n: number) => expect(turns(page).nth(n)).toHaveAttribute("data-state", "done", { timeout: 15_000 });

async function openAgent(page: Page, board: string) {
  await page.goto("/#/integrations");
  await page.goto(board);
  await page.getByTestId("board-menu").click();
  await page.getByTestId("board-agent").click();
  await expect(panel(page).getByTestId("agent-counts")).toBeVisible();
}

async function askFor(page: Page, text: string) {
  await panel(page).getByTestId("agent-question").fill(text);
  await panel(page).getByTestId("agent-question").press("Enter");
}

test("instance admin configures, tests, replaces, and removes Organization Claude", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await signIn(page, ADMIN);
  page.on("dialog", (d) => void d.accept());
  const m = await make(page, "Org Claude team", ["Launch checklist", "Review launch plan"]);
  await apiCall(page, "PUT", `${m.C("Review launch plan")}/dates`, { start_at: null, due_at: noon(-2), due_complete: false, reminder_minutes: null });
  const alice = await person(page, browser, m.ws, "Alice Claude", "member");
  const bob = await person(page, browser, m.ws, "Bob Claude", "member");
  const wsAdmin = await person(page, browser, m.ws, "Dana Deputy", "admin");

  // Workspace admins and regular members cannot see or mutate provider settings.
  for (const other of [wsAdmin.page, alice.page]) {
    const r = await other.request.get("/api/admin/ai-providers");
    expect(r.status()).toBe(403);
    const w = await other.request.put("/api/admin/ai-providers/claude/key", {
      headers: { "X-TC-Request": "1" },
      data: { key: KEY },
    });
    expect(w.status()).toBe(403);
  }

  // Starts disabled; Claude Desktop helper stays right beside it.
  await page.goto("/#/admin/ai");
  await expect(page.getByTestId("org-claude")).toBeVisible();
  await expect(page.getByTestId("org-status")).toHaveAttribute("data-on", "false");
  await expect(page.getByTestId("org-desktop")).toBeVisible();
  await expect(page.getByTestId("org-desktop-link")).toHaveAttribute("href", "#/integrations");
  await expect(page.getByTestId("org-desktop").getByLabel("example question", { exact: true })).toContainText("brief me on my board");

  // Admin API keys are rejected without contacting Anthropic.
  await page.getByTestId("org-key-input").fill("sk-ant-admin01-rejected-key-00000000000000000");
  await page.getByTestId("org-key-save").click();
  await expect(page.getByTestId("org-key-input")).toHaveValue("");
  await expect(page.getByRole("alert")).toContainText(/Admin/i);
  expect(calls()).toHaveLength(0);

  // Store a Developer API key; still zero outbound calls.
  await page.getByTestId("org-key-input").fill(KEY);
  await page.getByTestId("org-key-save").click();
  await expect(page.getByTestId("org-hint")).toHaveText("••••••••AAAA");
  await expect(page.getByTestId("org-verified")).toHaveText("Not tried yet");
  expect(calls()).toHaveLength(0);

  // Deliberate test connection sends one probe request.
  await page.getByTestId("org-test").click();
  await expect(page.getByTestId("org-works")).toContainText("Claude answered");
  for (const text of ["Claude Haiku 5.5", "Answered in", "Less than $0.01"]) await expect(page.getByTestId("org-works")).toContainText(text);
  await screenshot(page, "org-claude-test.png");
  expect(calls()).toHaveLength(1);
  expect(calls()[0]!.key).toBe("AAAA");

  // Enable Organization Claude for this workspace only.
  await page.getByTestId("org-provider").click();
  await page.getByRole("option", { name: "Claude API (organization)" }).click();
  // The test ids are on the boxes themselves; their names say which is which.
  await page.getByTestId("org-settings").getByRole("checkbox", { name: /^Org Claude team/ }).check();
  await page.getByTestId("org-default").check();
  await page.getByTestId("org-save").click();
  await expect(page.getByTestId("org-status")).toHaveAttribute("data-on", "true");
  await screenshot(page, "org-claude-admin.png");

  // Accessibility & theme checks on admin screen.
  for (const mode of ["light", "dark"] as const) {
    await page.evaluate((v) => localStorage.setItem("tc-theme", v), mode);
    await page.reload();
    await expect(page.getByTestId("org-claude")).toBeVisible();
    expect(await axe(page), `admin ${mode}`).toEqual([]);
  }
  await page.evaluate(() => localStorage.setItem("tc-theme", "light"));
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 760 });
    await page.reload();
    await expect(page.getByTestId("org-claude")).toBeVisible();
    await noSideways(page);
  }
  await page.setViewportSize({ width: 1280, height: 860 });

  // Alice and Bob share the provider without sharing conversations or needing ChatGPT.
  await openAgent(alice.page, m.board);
  await expect(panel(alice.page).getByTestId("agent-using")).toContainText("Organization Claude");
  await panel(alice.page).getByTestId("agent-settings").click();
  await expect(panel(alice.page).getByTestId("agent-org-terms")).toContainText("Claude Haiku 5.5");
  await panel(alice.page).getByTestId("agent-options-back").click();
  await panel(alice.page).getByTestId("agent-brief").click();
  await finished(alice.page, 0);
  await expect(turns(alice.page).first().getByTestId("agent-answer")).toContainText("Claude sees 2 open cards and 1 overdue");
  await expect(turns(alice.page).first().getByTestId("agent-sources").getByTestId("agent-card").first()).toBeVisible();
  await screenshot(alice.page, "org-claude-panel.png");

  // Clicking a card reference opens the card and keeps the conversation.
  const firstCard = turns(alice.page).first().getByTestId("agent-sources").getByTestId("agent-card").first();
  await firstCard.click();
  await expect(panelOf(alice.page)).toBeVisible();
  await alice.page.keyboard.press("Escape");
  await expect(turns(alice.page)).toHaveCount(1);

  // Follow-up stays in Alice's conversation; Bob sees nothing of hers.
  await askFor(alice.page, "Alice private follow-up");
  await finished(alice.page, 1);

  await openAgent(bob.page, m.board);
  await expect(turns(bob.page)).toHaveCount(0);
  await askFor(bob.page, "Bob separate question");
  await finished(bob.page, 0);
  expect(JSON.stringify(calls().at(-1)!)).not.toContain("Alice private follow-up");

  // Usage summary counts questions without storing prompt text.
  await page.goto("/#/admin/ai");
  await page.reload();
  await expect(page.getByTestId("org-usage")).toBeVisible();
  await expect(page.getByTestId("org-table")).toContainText("Alice Claude");
  await expect(page.getByTestId("org-table")).toContainText("Bob Claude");
  const adminBody = await (await page.request.get("/api/admin/ai-providers")).text();
  expect(adminBody).not.toContain(KEY);
  expect(adminBody).not.toContain("Alice private follow-up");
  expect(adminBody).not.toContain("Bob separate question");

  // Replace key keeps working with the new key.
  await page.getByTestId("org-replace").click();
  await page.getByTestId("org-key-input").fill(NEXT);
  await page.getByTestId("org-key-save").click();
  await expect(page.getByTestId("org-hint")).toHaveText("••••••••BBBB");

  // Removing the key disables Organization Claude immediately.
  await page.getByTestId("org-remove").click();
  await expect(page.getByTestId("org-status")).toHaveAttribute("data-on", "false");
  await expect(page.getByTestId("org-key-input")).toBeVisible();

  // Ordinary board work keeps working cleanly.
  await alice.page.goto(m.board);
  await expect(card(alice.page, "Launch checklist")).toBeVisible();

  for (const x of [alice, bob, wsAdmin]) await x.context.close();
});
