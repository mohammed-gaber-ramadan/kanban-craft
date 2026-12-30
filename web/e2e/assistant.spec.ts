// What AI clients ask of a person in the browser (v0.6.0 Part 1): approving one
// change, and looking over an import a client prepared. The client here is a
// real one as far as the server can tell: it speaks MCP over HTTP with a token.
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, BASE_URL } from "./env";
import { apiCall, card, screenshot, signIn } from "./helpers";
import { axe, exported, join, make, noSideways, panelOf } from "./kit";

test.use({ actionTimeout: 10_000 });

type Json = Record<string, unknown>;
async function client(page: Page, name: string, scopes: string[]) {
  const { secret } = await apiCall<{ secret: string }>(page, "POST", "/api/me/tokens", { name, scopes, workspace_ids: null, expires_in_days: 7 });
  let n = 0;
  return async (tool: string, args: Json) => {
    const r = await fetch(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method: "tools/call", params: { name: tool, arguments: args } }),
    });
    const { result } = (await r.json()) as { result: { isError?: boolean; content: { text: string }[] } };
    const text = result.content[0]!.text;
    return { failed: !!result.isError, text, data: (/^\s*\{/.test(text) ? JSON.parse(text) : {}) as Json };
  };
}
function pageOf(text: string, what: "approve" | "import") {
  const url = new RegExp(`/#/${what}/[0-9a-f-]{36}`).exec(text)?.[0];
  if (!url) throw new Error(`Missing ${what} link in MCP reply: ${text}`);
  return url;
}
const MODES = ["light", "dark"] as const;

test("a client asks, the person decides, and it happens once", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Approval team", ["Paint the door"]);
  const door = m.cards["Paint the door"];
  const call = await client(page, "Desk helper", ["write", "boards", "automation", "delete"]);
  await call("add_checklist", { card: door, title: "Steps", items: [{ text: "Sand" }] });

  const gone = { checklist: "Steps", card: door, confirm: true };
  const asked = await call("delete_checklist", gone);
  expect(asked.failed).toBe(true);
  expect(asked.text).toContain("approval_needed");
  const to = pageOf(asked.text, "approve");

  // It waits on Developer integrations, and nowhere else.
  await page.goto(m.board);
  await expect(card(page, "Paint the door")).toBeVisible();
  await expect(page.getByTestId("dev-approvals")).toHaveCount(0);
  await page.goto("/#/integrations");
  await expect(page.getByTestId("dev-approvals")).toContainText("Desk helper");
  await page.getByTestId("dev-approvals").getByRole("link").click();
  const box = page.getByTestId("approve");
  await expect(box).toContainText("Desk helper asks for your approval");
  await expect(box.getByRole("heading")).toContainText("Steps");
  for (const mode of MODES) {
    await page.evaluate((v) => localStorage.setItem("tc-theme", v), mode);
    await page.reload();
    await expect(box).toBeVisible();
    expect(await axe(page), mode).toEqual([]);
    if (mode === "light") await screenshot(page, "assistant-approve.png");
  }
  await page.evaluate(() => localStorage.setItem("tc-theme", "light"));
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 800 });
    await noSideways(page);
  }
  await page.setViewportSize({ width: 1280, height: 860 });

  // Somebody else on the board can't see or answer it.
  const sam = await join(page, browser, m.ws, "Sam Rivera");
  await sam.page.goto(to);
  await expect(sam.page.getByTestId("approve-bad")).toContainText("belongs to another account");
  await sam.close();

  // The model saying so is no approval.
  const id = to.split("/").pop()!;
  expect((await call("delete_checklist", { ...gone, approval_id: id })).failed).toBe(true);
  await page.reload();
  await box.getByTestId("approve-yes").click();
  await expect(box.getByTestId("approve-result")).toContainText("Go back to Desk helper");
  const done = await call("delete_checklist", { ...gone, approval_id: id });
  expect(done.failed, done.text).toBe(false);
  await page.reload();
  await expect(box.getByTestId("approve-result")).toContainText("carried out");

  // Declining is the end of it.
  await call("create_label", { board: m.b, name: "Urgent" });
  const label = { board: m.b, label: "Urgent", confirm: true };
  const again = await call("delete_label", label);
  await page.goto(pageOf(again.text, "approve"));
  await box.getByTestId("approve-no").click();
  await expect(box.getByTestId("approve-result")).toContainText("Nothing was changed");
  expect((await call("delete_label", { ...label, approval_id: pageOf(again.text, "approve").split("/").pop() })).failed).toBe(true);
  // The same request still stays declined. Approve a request for a different label.
  expect((await call("delete_label", label)).text).toContain("approval_declined");
  const kept = await apiCall<{ board: { labels: { name: string }[] } }>(page, "GET", m.B);
  expect(kept.board.labels.some((l) => l.name === "Urgent")).toBe(true);
  const added = await call("create_label", { board: m.b, name: "Disposable" });
  expect(added.failed, added.text).toBe(false);
  const disposable = { ...label, label: "Disposable" };
  const fresh = await call("delete_label", disposable);
  const freshUrl = pageOf(fresh.text, "approve");
  await page.goto(freshUrl);
  await box.getByTestId("approve-yes").click();
  await expect(box.getByTestId("approve-result")).toContainText("Go back to Desk helper");
  const deleted = await call("delete_label", { ...disposable, approval_id: freshUrl.split("/").pop() });
  expect(deleted.failed, deleted.text).toBe(false);
  await page.reload();
  await expect(box.getByTestId("approve-result")).toContainText("carried out");
  const after = await apiCall<{ board: { labels: { name: string }[] } }>(page, "GET", m.B);
  expect(after.board.labels.some((l) => l.name === "Disposable")).toBe(false);
  expect(after.board.labels.some((l) => l.name === "Urgent")).toBe(true);
  await page.goto("/#/integrations");
  await expect(page.getByTestId("dev-endpoint")).toBeVisible();
  await expect(page.getByTestId("dev-approvals")).toHaveCount(0);

  // The card's history says who did it, and through what.
  await call("update_card", { card: door, title: "Paint the red door" });
  await page.goto(m.url("Paint the door"));
  await expect(panelOf(page).getByTestId("via-client").first()).toHaveText("via Desk helper");
});

test("cards a client prepared are looked at and added by the person", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Handoff team", []);
  const call = await client(page, "Sheet helper", ["write", "boards"]);

  const one = await call("start_card_import", { board: m.b, list: "To do", csv_text: "Title,Priority\nBuy paint,High\nBuy brushes,Low\n" });
  expect(one.failed, one.text).toBe(false);
  await page.goto(pageOf(one.text, "import"));
  const box = page.getByTestId("handoff");
  await expect(box).toContainText("Sheet helper prepared this for the board “Website launch”");
  expect(await axe(page)).toEqual([]);
  await screenshot(page, "assistant-import.png");
  await page.setViewportSize({ width: 320, height: 700 });
  await noSideways(page);
  await page.setViewportSize({ width: 1280, height: 860 });
  await box.getByTestId("handoff-open").click();
  const dialog = page.getByTestId("import-csv-dialog");
  await expect(dialog.getByTestId("csv-column-0")).toContainText("Card title");
  await dialog.getByTestId("csv-look").click();
  await expect(dialog.getByTestId("csv-counts")).toHaveText("2 cards are ready.");
  const status = async () => (await call("get_import_status", { import_id: one.data.import_id })).data.status;
  expect(await status()).toBe("waiting_for_person");
  await dialog.getByTestId("csv-add").click();
  await expect.poll(status).toBe("imported");
  await page.goto(m.board);
  await expect(card(page, "Buy paint")).toBeVisible();
  await expect(card(page, "Buy brushes")).toBeVisible();

  // Without a file the person chooses it, and may as well not.
  const two = await call("start_card_import", { board: m.b });
  await page.goto(pageOf(two.text, "import"));
  await expect(box.getByTestId("handoff-open")).toHaveText("Choose a file");
  await box.getByTestId("handoff-decline").click();
  await expect(box.getByTestId("handoff-ended")).toContainText("Nothing was added");
  expect((await call("get_import_status", { import_id: two.data.import_id })).data.status).toBe("declined");
});

test("a workspace import is prepared by a client and becomes a new workspace", async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page, ADMIN);
  const m = await make(page, "Lighthouse team", ["Clean the lamp"]);
  const zip = await exported(page, m.ws, "zip");
  const call = await client(page, "Move helper", ["write", "boards"]);
  const one = await call("start_workspace_import", {});
  expect(one.failed, one.text).toBe(false);
  await page.goto(pageOf(one.text, "import"));
  const box = page.getByTestId("handoff");
  await expect(box).toContainText("It becomes a new workspace");
  await box.getByTestId("handoff-open").click();
  const dialog = page.getByTestId("import-workspace-dialog");
  await dialog.getByTestId("import-file").setInputFiles({ name: "lighthouse.zip", mimeType: "application/zip", buffer: zip });
  await expect(dialog.getByTestId("import-preview")).toBeVisible({ timeout: 20_000 });
  await dialog.getByTestId("import-name").fill("Lighthouse copy");
  await dialog.getByTestId("import-start").click();
  await expect(dialog.getByTestId("import-sentence")).toContainText("1 card was created", { timeout: 30_000 });
  await dialog.getByTestId("import-open").click();
  await expect(dialog).toHaveCount(0);
  const s = (await call("get_import_status", { import_id: one.data.import_id })).data;
  expect(s.status).toBe("imported");
  expect(page.url()).toContain(String(s.workspace_id));
});
