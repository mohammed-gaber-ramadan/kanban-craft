// Pictures of Crafty, of the test of a connection and of the Backups page, for the
// Help Center and the README. Fictional sample data; the answer is written here and
// said by the stand-in for Anthropic, whose notice is hidden. Opt-in:
//   TC_CRAFTY_SHOTS=1 npx playwright test --project=crafty-pictures
// TC_HELP_ONLY=crafty,reports leaves every other picture as it is.
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { ClaudeStandin } from "../../scripts/claude-standin.mjs";
import { company, withPage } from "./company";
import { BACKUP_HOME, BASE_URL, CLAUDE_PORT, ROOT } from "./env";
import { clearToasts } from "./helpers";
import { PASSWORD } from "./kit";
import { day, MAYA, seed, seedMore } from "./sample";

const OUT = path.join(ROOT, "web", "public", "help");
const SIZES = path.join(ROOT, "web", "src", "help", "en", "pictures.json");
const claude = new ClaudeStandin();
test.beforeAll(() => claude.listen(CLAUDE_PORT));
test.afterAll(() => claude.close());

const ONLY = process.env.TC_HELP_ONLY?.split(",");

/** Takes pictures of `page` for the Help Center. */
async function camera(page: Page, browser: Browser) {
  const studio = await (await browser.newContext()).newPage(); // turns PNG into WebP
  return async function pic(name: string, of?: Locator, tall = 2000) {
    if (ONLY && !ONLY.includes(name)) return;
    await clearToasts(page);
    await page.mouse.move(0, 0);
    await page.addStyleTag({ content: "[data-testid=ai-stand-in]{display:none!important}" });
    await page.waitForTimeout(600);
    const view = page.viewportSize()!;
    let clip = { x: 0, y: 0, width: view.width, height: view.height };
    if (of) {
      const b = (await of.boundingBox())!;
      clip = { x: Math.floor(b.x - 8), y: Math.floor(b.y - 8), width: Math.ceil(b.width + 16), height: Math.min(tall, Math.ceil(b.height + 16)) };
    }
    const png = (await page.screenshot({ clip })).toString("base64");
    const webp = await studio.evaluate(async (data) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext("2d")!.drawImage(img, 0, 0);
      return c.toDataURL("image/webp", 0.8).split(",")[1]!;
    }, png);
    writeFileSync(path.join(OUT, `${name}.webp`), Buffer.from(webp, "base64"));
    const sizes: Record<string, number[]> = JSON.parse(readFileSync(SIZES, "utf8"));
    sizes[`${name}.webp`] = [clip.width, clip.height];
    writeFileSync(SIZES, `${JSON.stringify(Object.fromEntries(Object.entries(sizes).sort(([a], [b]) => (a < b ? -1 : 1))), null, 2)}\n`);
  };
}

test("pictures of Crafty and Backups from sample data", async ({ page, browser }) => {
  test.setTimeout(180_000);
  page.on("dialog", (d) => void d.accept());
  const id = page.getByTestId.bind(page);
  const pic = await camera(page, browser);

  const ids = await seed(page, browser);
  await seedMore(page, ids);
  await page.goto("/#/admin/ai");
  await page.reload();
  await id("org-key-input").fill("sk-ant-api03-picture-key-000000000000000-7Kq2");
  await id("org-key-save").click();
  await expect(id("org-hint")).toContainText("7Kq2");
  await id("org-test").click();
  await expect(id("org-works")).toBeVisible();
  await pic("ai-test", id("org-works"));
  await id("org-provider").click();
  await page.getByRole("option", { name: "Claude API (organization)" }).click();
  await id("org-settings").getByRole("checkbox", { name: /^Northwind Studio/ }).check();
  await id("org-default").check();
  await id("org-save").click();
  await expect(id("org-status")).toHaveAttribute("data-on", "true");

  const panel = id("agent-panel");
  await page.goto(`/#/w/${ids.ws}/b/${ids.board}`);
  await id("ask-crafty").click();
  await expect(panel.getByTestId("agent-counts")).toBeVisible();
  await panel.getByTestId("agent-topic-act").click();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await pic("crafty");

  const due = day(3).slice(0, 10);
  const change = { do: "create_card", title: "Call the printer", list: "To do", description: "Ask for the price of **500** flyers.", members: ["me"], priority: "high", due: `${due}T15:00`, checklists: [{ title: "Steps", items: [{ text: "Find the number" }, { text: "Ask for a quote" }, { text: "Compare with last year" }] }] };
  claude.settings.say = `Here is the card. Nothing is on the board until you confirm.\n@@ACTION ${JSON.stringify(change)}\n@@NEXT ["What is due this week?", "Who has room for it?"]`;
  await panel.getByTestId("agent-question").fill("Add a card “Call the printer” to To do: high priority, for me, due at 15:00 in three days, with a checklist of the steps.");
  await panel.getByTestId("agent-question").press("Enter");
  await expect(panel.getByTestId("agent-turn").first()).toHaveAttribute("data-state", "done", { timeout: 15_000 });
  await pic("crafty-confirm", panel);

  await page.setViewportSize({ width: 1280, height: 1500 });
  await page.goto("/#/admin/data");
  await id("backup-every-day").check();
  await id("backup-plan-save").click();
  await id("backup-now").click();
  await expect(id("backup-done")).toBeVisible({ timeout: 30_000 });
  const folder = path.join(BACKUP_HOME, ".data", "backups");
  for (const f of readdirSync(folder)) if (f.endsWith(".dump")) appendFileSync(path.join(folder, f), Buffer.alloc(3_400_000));
  await page.reload();
  await expect(id("backup")).toHaveCount(1);
  await pic("backups", page.getByRole("main"), 860);
});

// The made-up company of bench/demo/across.sql, after the one above.
test("pictures of Crafty across boards", async ({ browser }) => {
  test.setTimeout(120_000);
  await withPage(browser, MAYA, (admin) => company(admin, browser));
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: BASE_URL, deviceScaleFactor: 1.5 });
  const r = await context.request.post("/api/auth/sign-in", { headers: { "X-TC-Request": "1" }, data: { email: "mona@example.test", password: PASSWORD } });
  expect(r.ok()).toBe(true);
  const page = await context.newPage();
  const pic = await camera(page, browser);
  const id = page.getByTestId.bind(page);
  const panel = id("agent-panel");
  await page.goto("/");
  await expect(id("home-projects-sum")).toBeVisible();
  await pic("home");
  // Asked once to learn the short names its cards get, then again to be answered like this.
  const question = "Which projects need management attention, and why?";
  await id("here-question").fill(question);
  await id("here-ask").click();
  await panel.getByTestId("agent-send").click();
  const answered = () => expect(panel.getByTestId("agent-turn").first()).toHaveAttribute("data-state", "done", { timeout: 15_000 });
  await answered();
  const body = (claude.log.at(-1) as { body: { messages: { content: { text: string }[] }[] } }).body;
  const data = JSON.parse(body.messages[0]!.content[0]!.text.replace(/^[^{]*/, "")) as { boards: { ref: string; board: string }[]; cards: { ref: string; title: string }[] };
  const ref = (name: string) => `[${(data.boards.find((b) => b.board === name) ?? data.cards.find((c) => c.title === name))!.ref}]`;
  claude.settings.say = [
    "**Three of your five projects need attention.** Website Redesign comes first: one approval holds up two cards there.",
    "### Needs attention",
    `- **Website Redesign** ${ref("Website Redesign")}: 2 cards are overdue. The new homepage ${ref("Publish the new homepage")} waits for the photos ${ref("Approve the homepage photos")}.`,
    `- **Marketing Campaign** ${ref("Marketing Campaign")}: the flyers ${ref("Print the flyers")} are 4 days late.`,
    `- **Mobile Application** ${ref("Mobile Application")}: the beta ${ref("Ship the beta")} waits for a store review nobody has taken on.`,
    "### My advice",
    "1. Ask Ben to approve the photos today.",
    "2. Find somebody for the store review.",
    '@@NEXT ["What supports this?", "Only the urgent ones"]',
  ].join("\n");
  await panel.getByTestId("agent-new").click();
  await expect(panel.getByTestId("agent-turn")).toHaveCount(0);
  await panel.getByTestId("agent-question").fill(question);
  await panel.getByTestId("agent-question").press("Enter");
  await answered();
  await pic("crafty-across");
  await panel.getByTestId("across-scope").click();
  await panel.getByRole("checkbox", { name: "Product Development" }).first().check();
  await panel.getByTestId("agent-body").evaluate((e) => e.scrollTo(0, 0));
  await pic("crafty-scope", panel);
  await panel.getByTestId("scope-back").click();
  await panel.getByTestId("agent-close").click();
  await id("across-end").click();
  await id("here-reports").click();
  await id("reports-kind").click();
  await page.getByRole("option", { name: "Management summary" }).click();
  await expect(id("report-text")).toContainText("Needs a decision");
  await pic("reports", id("reports"));
  await context.close();
});
