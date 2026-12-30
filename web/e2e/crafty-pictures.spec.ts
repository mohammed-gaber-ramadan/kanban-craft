// Pictures of Crafty, of the test of a connection and of the Backups page, for the
// Help Center and the README. Fictional sample data; the answer is written here and
// said by the stand-in for Anthropic, whose notice is hidden. Opt-in:
//   TC_CRAFTY_SHOTS=1 npx playwright test --project=crafty-pictures
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { ClaudeStandin } from "../../scripts/claude-standin.mjs";
import { BACKUP_HOME, CLAUDE_PORT, ROOT } from "./env";
import { clearToasts } from "./helpers";
import { day, seed, seedMore } from "./sample";

const OUT = path.join(ROOT, "web", "public", "help");
const SIZES = path.join(ROOT, "web", "src", "help", "en", "pictures.json");
const claude = new ClaudeStandin();
test.beforeAll(() => claude.listen(CLAUDE_PORT));
test.afterAll(() => claude.close());

test("pictures of Crafty and Backups from sample data", async ({ page, browser }) => {
  test.setTimeout(180_000);
  page.on("dialog", (d) => void d.accept());
  const sizes: Record<string, number[]> = JSON.parse(readFileSync(SIZES, "utf8"));
  const studio = await (await browser.newContext()).newPage(); // turns PNG into WebP
  const id = page.getByTestId.bind(page);
  async function pic(name: string, of?: Locator, tall = 2000) {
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
    sizes[`${name}.webp`] = [clip.width, clip.height];
  }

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

  writeFileSync(SIZES, `${JSON.stringify(Object.fromEntries(Object.entries(sizes).sort(([a], [b]) => (a < b ? -1 : 1))), null, 2)}\n`);
});
