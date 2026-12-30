// The numbered pictures of the Help Center, made from fictional sample data on a
// fresh test database (never real data). Opt-in, see web/src/help/README.md:
//   TC_HELP_SHOTS=1 npx playwright test --project=help-pictures
// Writes web/public/help/*.webp and their sizes to web/src/help/en/pictures.json.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { sql } from "./db";
import { ROOT } from "./env";
import { apiCall, card, clearToasts, lane, signIn } from "./helpers";
import { exported } from "./kit";
import { day, MAYA, SAM, seed, seedMore } from "./sample";

const OUT = path.join(ROOT, "web", "public", "help");
const SIZES = path.join(ROOT, "web", "src", "help", "en", "pictures.json");
const HOME = "http://localhost:8787";
// TC_HELP_ONLY=profile,sessions leaves every other picture as it is.
const ONLY = process.env.TC_HELP_ONLY?.split(",");

test("Help Center pictures from sample data", async ({ page, browser }) => {
  test.setTimeout(240_000);
  mkdirSync(OUT, { recursive: true });
  const sizes: Record<string, number[]> = ONLY ? JSON.parse(readFileSync(SIZES, "utf8")) : {};
  const studio = await (await browser.newContext()).newPage(); // turns PNG into WebP

  /** Takes one picture: `marks` get the numbers 1, 2, 3…; `of` cuts it to that part. */
  async function pic(name: string, marks: Locator[] = [], of?: Locator, tall = 2000) {
    if (ONLY && !ONLY.includes(name)) return;
    await clearToasts(page);
    await page.mouse.move(0, 0);
    await page.evaluate(
      ([here, home]) => {
        const el = document.activeElement as HTMLElement | null;
        if (el && !el.matches("[data-testid=palette-input]")) el.blur();
        // The address people see, not the one of the test server.
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walk.nextNode()) {
          const n = walk.currentNode;
          if (n.nodeValue?.includes(here!)) n.nodeValue = n.nodeValue.replaceAll(here!, home!);
        }
      },
      [new URL(page.url()).origin, HOME],
    );
    await page.waitForTimeout(500);
    const boxes = [];
    for (const [i, m] of marks.entries()) {
      await expect(m, `${name}: number ${i + 1}`).toBeVisible();
      const heading = await m.evaluate((el) => /^H\d$/.test(el.tagName));
      const b = (await m.boundingBox())!;
      // Beside a heading, on the corner of anything else.
      const edge = of ? (await of.boundingBox())!.x : 0;
      boxes.push(heading ? { x: Math.max(edge + 13, b.x - 18), y: b.y + b.height / 2 - 1 } : b);
    }
    await page.evaluate((all) => {
      const layer = document.createElement("div");
      layer.id = "help-marks";
      layer.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none";
      all.forEach((b, i) => {
        const dot = document.createElement("div");
        dot.textContent = String(i + 1);
        const x = Math.max(2, b.x - 12);
        const y = Math.max(2, b.y - 12);
        dot.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:26px;height:26px;border-radius:13px;background:#b91c1c;color:#fff;border:2px solid #fff;box-shadow:0 1px 4px rgb(0 0 0/.5);font:700 14px/22px system-ui;text-align:center;box-sizing:border-box`;
        layer.append(dot);
      });
      document.body.append(layer);
    }, boxes);
    const view = page.viewportSize()!;
    let clip = { x: 0, y: 0, width: view.width, height: view.height };
    if (of) {
      const b = (await of.boundingBox())!;
      const pad = (await of.getAttribute("role")) === "dialog" || (await of.evaluate((el) => el.tagName)) === "MAIN" ? 0 : 16;
      const x = Math.max(0, Math.floor(b.x - pad));
      const y = Math.max(0, Math.floor(b.y - pad));
      clip = { x, y, width: Math.min(view.width, Math.ceil(b.x + b.width + pad)) - x, height: Math.min(view.height, y + tall, Math.ceil(b.y + b.height + pad)) - y };
    }
    const png = (await page.screenshot({ clip })).toString("base64");
    await page.evaluate(() => document.getElementById("help-marks")?.remove());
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
  const W = `/api/workspaces/${ids.ws}`;
  const B = `${W}/boards/${ids.board}`;
  const board = `/#/w/${ids.ws}/b/${ids.board}`;
  const id = page.getByTestId.bind(page);

  // A little more to see: an archived card, deadlines on checklist items, invitations.
  const data = await apiCall<{ board: { lists: { id: string; title: string }[] } }>(page, "GET", B);
  const backlog = data.board.lists.find((l) => l.title === "Backlog")!.id;
  for (const title of ["Old sitemap", "Print brochure"]) {
    const c = await apiCall<{ card: { id: string } }>(page, "POST", `${B}/lists/${backlog}/cards`, { title });
    await apiCall(page, "POST", `${B}/cards/${c.card.id}/archive`);
  }
  const lists = (await apiCall<{ extras: { checklists: { items: { id: string }[] }[] } }>(page, "GET", `${B}/cards/${ids.hero}`)).extras;
  const items = lists.checklists[0]!.items;
  await apiCall(page, "PATCH", `${B}/cards/${ids.hero}/checklist-items/${items[3]!.id}`, { assignee_id: ids.users.leo, due_at: day(1), reminder_minutes: 60 });
  await apiCall(page, "PATCH", `${B}/cards/${ids.hero}/checklist-items/${items[4]!.id}`, { assignee_id: ids.users.priya, due_at: day(5) });
  await apiCall(page, "POST", `${W}/invitations`, { role: "viewer" });

  // The board and its parts.
  await page.goto(board);
  await page.reload();
  await expect(card(page, "Design the new home page").getByTestId("tile-field").first()).toBeVisible();
  await expect(lane(page, "Done").getByTestId("card")).toHaveCount(2);
  await pic("board", [
    page.getByRole("link", { name: "My work" }).first(),
    id("open-search"),
    id("notification-bell"),
    page.getByRole("button", { name: /Maya Chen/ }).first(),
    id("open-board-access"),
    id("view-switcher"),
    id("open-filters"),
    lane(page, "To do").getByTestId("list-menu"),
  ]);

  await id("open-archived").click();
  await expect(page.getByRole("dialog").getByText("Old sitemap")).toBeVisible();
  await pic("archived", [], page.getByRole("dialog"), 420);
  await page.keyboard.press("Escape");

  await id("open-board-access").click();
  const access = id("board-access");
  await expect(access.getByTestId("board-member-row").first()).toBeVisible();
  await pic("access", [access.getByTestId("copy-board-link"), access.getByTestId("visibility-workspace"), access.getByTestId("board-member-row").first()], access);
  await page.keyboard.press("Escape");

  await id("open-insights").click();
  await expect(id("insights-sheet")).toBeVisible();
  await page.waitForTimeout(500);
  await pic("insights", [], id("insights-sheet"), 590);
  await page.keyboard.press("Escape");

  await id("open-fields").click();
  await expect(id("fields-sheet").getByTestId("field-row")).toHaveCount(2);
  await pic("fields", [], id("fields-sheet"), 340);
  await page.keyboard.press("Escape");

  await id("open-extensions").click();
  await expect(id("extensions-sheet").getByTestId("extension").first()).toBeVisible();
  await pic("extensions", [], id("extensions-sheet"), 728);
  await page.keyboard.press("Escape");

  await id("open-automation").click();
  const auto = id("automation-sheet");
  await expect(auto.getByTestId("auto-item").first()).toBeVisible();
  await pic("automation", [auto.locator("[data-testid^=auto-tab-]").first(), auto.getByTestId("auto-item").first(), auto.getByTestId("auto-create")], auto, 420);
  await page.keyboard.press("Escape");

  await id("select-cards").click();
  for (const title of ["Write the launch announcement", "Set up redirects for old URLs", "Build the pricing page"]) await card(page, title).click();
  await expect(id("bulk-count")).toContainText("3");
  await pic("bulk");
  await id("bulk-close").click();

  // An open card, in a taller window so that all of it is there.
  await page.setViewportSize({ width: 1280, height: 1040 });
  await page.goto(`${board}/c/${ids.hero}`);
  const panel = id("card-panel");
  await expect(panel.getByTestId("comment-body").first()).toBeVisible();
  await expect(panel.locator("img").first()).toBeVisible();
  await pic(
    "card",
    [
      panel.getByTestId("card-list-select"),
      panel.getByTestId("card-priority-select"),
      panel.getByRole("region", { name: "Description" }),
      panel.getByRole("region", { name: "Checklist" }).first(),
      panel.getByTestId("bar-add"),
      panel.getByTestId("card-activity-panel"),
      panel.getByTestId("card-actions"),
    ],
    panel,
  );
  const checklist = panel.getByRole("region", { name: "Checklist" }).first();
  await checklist.scrollIntoViewIfNeeded();
  await pic("checklist", [], checklist);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 800 });

  // The views.
  for (const [view, ready] of [
    ["table", id("table-view")],
    ["calendar", id("calendar-view")],
    ["timeline", id("timeline-view")],
    ["dashboard", id("chart-field").first()],
    ["map", id("map-pin").first()],
  ] as const) {
    await page.goto(`${board}?view=${view}`);
    await expect(ready).toBeVisible();
    await pic(view);
  }
  await page.goto(`${board}?p=4,3&sort=due`);
  await expect(id("filter-chip")).toHaveCount(3);
  await id("open-filters").click();
  await expect(id("filter-sheet")).toBeVisible();
  await pic("filters");
  await page.keyboard.press("Escape");
  await page.goto(board);
  await page.keyboard.press("Control+k");
  await id("palette-input").fill("hero");
  await expect(id("command-palette")).toContainText("hero-concept.png");
  await pic("search", [], id("command-palette"), 560);
  await page.keyboard.press("Escape");

  // Home, My work, and the workspace.
  await page.goto("/#/");
  await expect(id("home-recent-boards")).toBeVisible();
  await pic("home");
  await page.goto("/#/my-work");
  await expect(id("work-card").first()).toBeVisible();
  await pic("my-work");
  await page.goto(`/#/w/${ids.ws}`);
  await expect(id("board-tile").first()).toBeVisible();
  await pic("workspace", [
    id("open-members"),
    id("open-workspace-settings"),
    id("open-templates"),
    page.getByRole("button", { name: "New board" }).first(),
    page.getByPlaceholder("Search boards"),
  ]);
  await id("open-templates").click();
  await expect(id("template-item").first()).toBeVisible();
  await pic("templates", [], page.getByRole("dialog"));
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 1280, height: 1400 });
  await page.goto(`/#/w/${ids.ws}/members`);
  await expect(id("member-row").first()).toBeVisible();
  await id("tab-invitations").click();
  await expect(id("invitation-row").first()).toBeVisible();
  await pic("members", [id("tab-members"), id("tab-invitations"), page.locator("#invite-heading")], page.getByRole("main"), 760);

  await page.setViewportSize({ width: 1280, height: 2400 });
  await page.goto(`/#/w/${ids.ws}`);
  await id("open-workspace-settings").click();
  const look = id("workspace-appearance");
  await look.getByTestId("brand-color").first().waitFor();
  await pic("appearance", [look.getByTestId("brand-color"), id("workspace-logo"), look.getByTestId("brand-preview")], look, 928);
  const out = id("workspace-export");
  await out.getByTestId("export-start").click();
  await expect(out.getByTestId("export-ready")).toBeVisible();
  await pic("export", [], out);

  // Old archived cards, in this test database only.
  sql("update cards set archived_at = now() - interval '400 days' where title in ('Old sitemap', 'Print brochure')");
  const old = id("retention");
  await old.getByTestId("retention-archived").check();
  await old.getByTestId("retention-archived-days").fill("365");
  await old.getByTestId("retention-activity").check();
  await old.getByTestId("retention-activity-days").fill("730");
  await expect(old.getByTestId("preview-cards")).toHaveText("2");
  const box = (name: string) => old.locator(".rounded-lg", { has: page.getByTestId(name) }).first();
  await old.getByTestId("retention-save").scrollIntoViewIfNeeded();
  await pic("data-retention", [box("retention-archived"), box("retention-activity"), old.getByTestId("retention-preview"), old.getByTestId("retention-save")], old);
  await page.keyboard.press("Escape");

  // Themes, and the page for AI assistants.
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.getByRole("button", { name: /Maya Chen/ }).first().click();
  await id("open-appearance").click();
  await expect(id("theme-dialog")).toBeVisible();
  await pic("themes", [], id("theme-dialog"));
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 5000 });
  for (const [name, scopes] of [
    ["Claude Code, laptop", ["write"]],
    ["Codex, read only", []],
  ] as const)
    await apiCall(page, "POST", "/api/me/tokens", { name, scopes, expires_in_days: 90, workspace_ids: null });
  // The extension is only there after scripts/build-extension.ps1 has run.
  await page.route("**/downloads/kanban-craft.mcpb", (r) => r.fulfill({ status: 200, contentType: "application/octet-stream", body: "PK" }));
  await page.goto("/#/integrations");
  await expect(id("token")).toHaveCount(2);
  const tokens = id("dev-tokens");
  await pic("tokens", [tokens.getByTestId("token-new"), tokens.getByTestId("token").first(), tokens.getByTestId("token-revoke").first()], tokens);
  await pic("claude-desktop", [], id("dev-desktop"));
  await pic("chatgpt", [], id("dev-chatgpt"), 928);

  // What came with 0.6.0: following up checklist items, linked cards, shared
  // filters, templates of a board, and the two imports.
  await page.unroute("**/downloads/kanban-craft.mcpb");
  await page.setViewportSize({ width: 1280, height: 1040 });
  await page.goto(`${board}/c/${ids.hero}`);
  const todo = panel.getByTestId("checklist-item").filter({ hasText: "Responsive layouts" });
  await todo.scrollIntoViewIfNeeded();
  await todo.getByTestId("item-due").click();
  await expect(id("item-due-popover").getByTestId("item-reminder")).toContainText("1 hour before");
  await pic("item-reminder", [], id("item-due-popover"));
  await page.keyboard.press("Escape");
  await todo.getByTestId("item-menu").click();
  await id("item-convert").click();
  await expect(id("convert-form")).toBeVisible();
  await pic("item-to-card", [], page.locator('[data-slot="popover-content"]', { has: id("convert-form") }));
  await page.keyboard.press("Escape");

  await apiCall(page, "PATCH", `${B}/extensions/dependencies`, { enabled: true });
  const tiles = (await apiCall<{ board: { cards: { id: string; title: string }[] } }>(page, "GET", B)).board.cards;
  const cardId = (title: string) => tiles.find((c) => c.title === title)!.id;
  const waits = (who: string, what: string) => apiCall(page, "PUT", `${B}/cards/${cardId(who)}/blockers/${cardId(what)}`);
  await apiCall(page, "PUT", `${B}/cards/${cardId("Update brand colours")}/dates`, { start_at: day(-6, 9), due_at: day(-4), due_complete: false, reminder_minutes: null });
  await apiCall(page, "PUT", `${B}/cards/${cardId("Write the launch announcement")}/dates`, { start_at: day(5, 9), due_at: day(8), due_complete: false, reminder_minutes: null });
  await waits("Design the new home page", "Update brand colours");
  await waits("Write the launch announcement", "Design the new home page");
  await waits("Plan the newsletter sequence", "Build the pricing page");
  await apiCall(page, "POST", `${B}/cards/${ids.hero}/links`, { kind: "related", card_id: cardId("Collect customer quotes for the home page") });
  await page.reload();
  await panel.getByTestId("card-relations").scrollIntoViewIfNeeded();
  await pic("relationships", [], panel.getByTestId("card-relations"));

  // Time, partly used, and a repeat rule of one's own.
  for (const x of ["time-tracking", "repeating-tasks"]) await apiCall(page, "PATCH", `${B}/extensions/${x}`, { enabled: true });
  await apiCall(page, "PUT", `${B}/cards/${ids.hero}/estimate`, { minutes: 480 });
  for (const [minutes, note, n] of [[90, "First sketches", -2], [120, "Two versions for the review", -1]] as const)
    await apiCall(page, "POST", `${B}/cards/${ids.hero}/time`, { minutes, note, spent_on: day(n).slice(0, 10) });
  await page.reload();
  const time = panel.getByTestId("card-time");
  await time.scrollIntoViewIfNeeded();
  await pic("time", [], time);
  await panel.getByTestId("bar-add").click();
  await id("add-repeat").click();
  await panel.getByTestId("card-repeat-unit").click();
  await page.getByRole("option", { name: "Custom…" }).click();
  const repeat = id("repeat-dialog");
  await repeat.getByTestId("repeat-every").fill("2");
  for (const d of [1, 4]) if ((await repeat.getByTestId(`repeat-day-${d}`).getAttribute("aria-pressed")) === "false") await repeat.getByTestId(`repeat-day-${d}`).click();
  await repeat.getByTestId("repeat-ends-count").check();
  await pic("repeat", [], repeat);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${board}?view=timeline`);
  await expect(id("timeline-line")).toHaveCount(3);
  await pic("dependencies");

  await page.goto(board);
  await id("open-filters").click();
  const sheet = id("filter-sheet");
  await sheet.getByTestId("filter-relation-blocked").click();
  await sheet.getByTestId("saved-filter-name").fill("Waiting for others");
  await sheet.getByTestId("save-filter").click();
  await sheet.getByTestId("saved-filter-menu").click();
  await id("share-filter").click();
  await expect(sheet.getByTestId("filter-shared")).toBeVisible();
  const saved = sheet.locator("section", { has: id("saved-filter-name") });
  await saved.scrollIntoViewIfNeeded();
  await pic("shared-filter", [], saved);
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 1280, height: 1500 });
  await page.goto(board);
  await id("board-menu").click();
  await id("board-save-template").click();
  await id("save-template-dialog").getByTestId("save-template-as-custom").check();
  await pic("save-template", [], id("save-template-dialog"));
  await page.keyboard.press("Escape");

  await id("board-menu").click();
  await id("board-import-csv").click();
  const csv = id("import-csv-dialog");
  const rows = ["Title,Description,List,Priority,Due Date,Owner", "Prepare proposal,Review customer requirements,To do,High,2027-01-15,Maya Chen", "Review design,Approve latest screens,In progress,Medium,2027-01-20,Leo Martins"];
  await csv.getByTestId("csv-file").setInputFiles({ name: "launch-plan.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) });
  await expect(csv.getByTestId("csv-column-0")).toContainText("Card title");
  await expect(csv.getByTestId("csv-column-5")).toContainText("Assignees");
  await pic("import-csv", [], csv);
  await page.keyboard.press("Escape");

  const file = await exported(page, ids.ws, "zip");
  await page.goto("/#/");
  await page.getByRole("button", { name: "New workspace" }).first().click();
  await id("import-workspace").click();
  const load = id("import-workspace-dialog");
  await load.getByTestId("import-file").setInputFiles({ name: "northwind-studio.zip", mimeType: "application/zip", buffer: file });
  await expect(load.getByTestId("import-preview")).toBeVisible({ timeout: 30_000 });
  await pic("import-workspace", [], load);
  await load.getByTestId("import-preview-cancel").click();
  await page.goto("/#/");

  // Your account. Two more devices, and one attempt with a wrong password.
  const DEVICES = [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0",
  ];
  for (const userAgent of DEVICES) {
    const other = await (await browser.newContext({ userAgent })).newPage();
    await other.goto("/");
    if (userAgent === DEVICES[0]) await other.evaluate((email) => fetch("/api/auth/sign-in", { method: "POST", headers: { "Content-Type": "application/json", "X-TC-Request": "1" }, body: JSON.stringify({ email, password: "a wrong passphrase" }) }), MAYA.email);
    await signIn(other, MAYA);
  }
  await apiCall(page, "PUT", "/api/me/profile", { display_name: "Maya Chen", avatar_color: "purple", avatar_initials: null, format_locale: "en-GB", time_zone: "Europe/Berlin" });
  await page.setViewportSize({ width: 1280, height: 1500 });
  await page.goto("/#/account/profile");
  await page.reload();
  await expect(id("format-example")).toBeVisible();
  const main = page.getByRole("main");
  await pic("profile", [page.getByLabel("Display name"), page.getByLabel("Avatar initials"), id("format-locale"), page.getByLabel("Time zone", { exact: true })], main, 1100);
  await page.goto("/#/account/sessions");
  await expect(id("session")).toHaveCount(3);
  const here = id("session").filter({ hasText: "This device" });
  await pic("sessions", [here, id("session-end").first(), id("end-others"), id("end-all")], id("sessions"));
  await page.goto("/#/account/activity");
  await expect(id("log-entry").first()).toBeVisible();
  await pic("security-activity", [], id("security-log"), 760);
  await page.goto("/#/admin/recovery");
  await expect(id("recovery-method")).toContainText("no email server");
  await pic("password-recovery", [], id("admin-recovery"));
  // Deleting an account, as somebody who owns nothing sees it.
  await page.context().clearCookies();
  await signIn(page, SAM);
  await page.goto("/#/account/privacy");
  const bye = id("delete-account");
  await id("delete-start").click();
  await pic("delete-account", [bye.getByRole("heading", { name: "What is deleted" }), bye.getByRole("heading", { name: "What stays" }), id("delete-confirm")], bye);
  await page.context().clearCookies();
  await page.goto("/#/forgot-password");
  await page.reload();
  await expect(id("ask-reset")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 760 });
  await pic("forgot-password");

  writeFileSync(SIZES, `${JSON.stringify(Object.fromEntries(Object.entries(sizes).sort(([a], [b]) => (a < b ? -1 : 1))), null, 2)}\n`);
});
