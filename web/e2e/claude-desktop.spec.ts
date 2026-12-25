// The Claude Desktop extension from the page to a finished checklist: download
// it, unpack it, start its program with the settings its manifest asks for, and
// work through it with the real server. Claude Desktop itself isn't part of
// this; what it does with the file is done here by its published rules.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, BASE_URL, loadEnv, partDb, ROOT } from "./env";
import { apiCall, card, clearToasts, screenshot, signIn } from "./helpers";

type Id = { id: string };
interface Answer {
  id?: number;
  method?: string;
  result?: { tools?: { name: string }[]; isError?: boolean; content?: { text: string }[]; structuredContent?: Record<string, never>; serverInfo?: { name: string }; protocolVersion?: string };
  error?: { message: string };
}

/** The program of the unpacked extension, talking as Claude Desktop does. */
class Extension {
  private readonly child: ChildProcess;
  private next = 1;
  private readonly waiting = new Map<number, (a: Answer) => void>();
  readonly unasked: Answer[] = [];
  log = "";

  constructor(folder: string, settings: Record<string, string>) {
    const manifest = JSON.parse(fs.readFileSync(path.join(folder, "manifest.json"), "utf8"));
    const values: Record<string, string> = { __dirname: folder };
    for (const [key, option] of Object.entries<{ default?: string }>(manifest.user_config)) values[`user_config.${key}`] = settings[key] ?? option.default ?? "";
    const fill = (text: string) => text.replace(/\$\{([^}]+)\}/g, (whole, name: string) => values[name] ?? whole);
    const { command, args, env } = manifest.server.mcp_config;
    this.child = spawn(fill(command), args.map(fill), {
      env: { SystemRoot: process.env.SystemRoot, ...Object.fromEntries(Object.entries<string>(env).map(([k, v]) => [k, fill(v)])) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child.stderr!.on("data", (d) => (this.log += d));
    readline.createInterface({ input: this.child.stdout! }).on("line", (line) => {
      const answer = JSON.parse(line) as Answer;
      const known = answer.id !== undefined && this.waiting.get(answer.id);
      if (known) known(answer);
      else this.unasked.push(answer);
    });
  }

  ask(method: string, params: object = {}): Promise<Answer> {
    const id = this.next++;
    this.child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return new Promise((resolve) => this.waiting.set(id, resolve));
  }

  async start() {
    const hello = await this.ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "0.1.0" } });
    this.child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    return hello;
  }

  async tools() {
    return (await this.ask("tools/list")).result!.tools!.map((t) => t.name);
  }

  async use(name: string, args: object = {}) {
    const { result } = await this.ask("tools/call", { name, arguments: args });
    return { failed: result!.isError ?? false, text: result!.content![0]!.text, data: result!.structuredContent as unknown as Record<string, never> };
  }

  /** Closes the program as Claude Desktop does and returns its exit code. */
  end() {
    return new Promise<number | null>((resolve) => {
      this.child.on("exit", resolve);
      this.child.stdin!.end();
    });
  }
}

async function axe(page: Page) {
  await clearToasts(page);
  await page.waitForTimeout(250);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

/** On the end-to-end database only (start-server.mjs makes sure of its name). */
function sql(statement: string) {
  const env = loadEnv();
  const db = partDb(env.TC_E2E_DATABASE_URL!.split("/").pop()!.split("?")[0]!);
  expect(db).toMatch(/_e2e$/);
  const psql = path.join(process.env.TC_PG_BIN ?? env.TC_PG_BIN ?? path.join(ROOT, ".tools", "pgsql", "bin"), "psql");
  const r = spawnSync(psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", env.TC_PG_PORT ?? "54329", "-U", "postgres", "-d", db, "-c", statement], {
    env: { ...process.env, PGPASSWORD: env.TC_PG_SUPERUSER_PASSWORD },
    encoding: "utf8",
  });
  expect(r.status, r.stderr).toBe(0);
}

const SECTION = "dev-desktop";
const FILE = path.join(ROOT, "dist", "downloads", "kanban-craft.mcpb");

test("Claude Desktop: from the download to a finished checklist, then expired and revoked", async ({ page }) => {
  test.skip(process.platform !== "win32", "the extension is a Windows program");
  test.setTimeout(120_000);
  expect(fs.existsSync(FILE), "scripts/build-extension.ps1 has been run").toBe(true);
  await signIn(page, ADMIN);
  const make = async (name: string) => {
    const ws = (await apiCall<{ workspace: Id }>(page, "POST", "/api/workspaces", { name })).workspace.id;
    const b = (await apiCall<{ board: Id }>(page, "POST", `/api/workspaces/${ws}/boards`, { title: `${name} board` })).board.id;
    for (const title of ["Backlog", "Done"]) await apiCall(page, "POST", `/api/workspaces/${ws}/boards/${b}/lists`, { title });
    return { ws, b };
  };
  const m = await make("Desktop team");
  const other = await make("Private team");

  // 1. A token, with the client's name already filled in.
  await page.goto("/#/integrations");
  await page.reload();
  const section = page.getByTestId(SECTION);
  const token = async (days: string) => {
    await section.getByTestId("desk-token").click();
    const dialog = page.getByTestId("token-dialog");
    await expect(dialog.getByTestId("token-name")).toHaveValue("Claude Desktop");
    await dialog.getByTestId("scope-boards").check();
    await dialog.getByTestId("token-some").check();
    await dialog.getByRole("checkbox", { name: "Desktop team" }).check();
    await dialog.getByTestId("token-name").fill(`Claude Desktop ${days}`);
    await dialog.getByTestId("token-create").click();
    return page.getByTestId("token-secret").inputValue();
  };
  const secret = await token("one");

  // 2. The download is the file that was built.
  const waiting = page.waitForEvent("download");
  await section.getByRole("link", { name: "Download Claude Desktop Extension" }).click();
  const download = await waiting;
  expect(download.suggestedFilename()).toBe("kanban-craft.mcpb");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "kc-extension-"));
  const saved = path.join(folder, "kanban-craft.mcpb");
  await download.saveAs(saved);
  expect(fs.readFileSync(saved).equals(fs.readFileSync(FILE))).toBe(true);

  // 3. and 4. Unpacked, and started with the address and token from the page.
  const unpacked = path.join(folder, "unpacked");
  fs.mkdirSync(unpacked);
  expect(spawnSync(path.join(process.env.SystemRoot!, "System32", "tar.exe"), ["-xf", saved, "-C", unpacked]).status).toBe(0);
  expect(fs.readdirSync(unpacked).sort()).toEqual(["LICENSE", "icon.png", "manifest.json", "server"]);
  // This test server has another port than usual, so the page gives the address.
  await expect(section).toContainText("Enter this server address");
  const address = (await section.getByLabel("server address", { exact: true }).innerText()).trim();
  expect(address).toBe(`${BASE_URL}/mcp`);
  const claude = new Extension(unpacked, { server_url: address, access_token: secret });
  const hello = await claude.start();
  expect(hello.result!.serverInfo!.name).toBe("kanban-craft");
  const tools = await claude.tools();
  // All but what this token doesn't allow.
  const listed = JSON.parse(fs.readFileSync(path.join(unpacked, "manifest.json"), "utf8")).tools.map((t: { name: string }) => t.name) as string[];
  expect(listed).toHaveLength(51);
  expect(tools.every((t) => listed.includes(t))).toBe(true);
  expect(listed.filter((t) => !tools.includes(t)).every((t) => t.startsWith("delete_"))).toBe(true);

  // 5. The examples on the page: boards, cards, assignments, checklists.
  await page.goto(`/#/w/${m.ws}/b/${m.b}`);
  await expect(page.getByTestId("board-toolbar")).toBeVisible();
  expect((await claude.use("list_boards")).text).toContain("Desktop team board");
  const made = await claude.use("create_card", { board: m.b, list: "Backlog", title: "Contact form", description: "Made from *Claude Desktop*" });
  expect(made.failed, made.text).toBe(false);
  // On the board of somebody watching, without a reload.
  await expect(card(page, "Contact form")).toBeVisible();
  const id = JSON.parse(made.text).id as string;
  const C = `/api/workspaces/${m.ws}/boards/${m.b}/cards/${id}`;
  const assigned = await claude.use("update_card", { card: id, add_members: ["me"], due: "2030-03-01T17:00:00+02:00" });
  expect(assigned.failed, assigned.text).toBe(false);
  const list = await claude.use("add_checklist", { card: id, title: "Before launch", items: [{ text: "Try it on a phone" }, { text: "Check the spelling" }] });
  expect(list.failed, list.text).toBe(false);
  type Extras = { extras: { dates: { due_at: string }; assignees: Id[]; checklists: { title: string; items: { id: string; text: string; done: boolean }[] }[] } };
  const saved1 = (await apiCall<Extras>(page, "GET", C)).extras;
  expect(new Date(saved1.dates.due_at).toISOString()).toBe("2030-03-01T15:00:00.000Z");
  expect(saved1.assignees).toHaveLength(1);
  expect(saved1.checklists[0]!.items.map((i) => i.text)).toEqual(["Try it on a phone", "Check the spelling"]);
  const ticked = await claude.use("update_checklist_items", { card: id, items: [{ item: "Try it on a phone", done: true }] });
  expect(ticked.failed, ticked.text).toBe(false);
  expect((await apiCall<Extras>(page, "GET", C)).extras.checklists[0]!.items.map((i) => i.done)).toEqual([true, false]);

  // What the token doesn't allow stays closed.
  const gone = await claude.use("delete_checklist", { checklist: "Before launch", card: id, confirm: true });
  expect(gone.failed).toBe(true);
  expect(gone.text).toContain("missing_scope");
  expect((await claude.use("get_board", { board: other.b })).failed).toBe(true);
  expect((await claude.use("list_workspaces")).text).not.toContain("Private team");

  // The token list says who used it.
  await page.goto("/#/integrations");
  await page.reload();
  const row = (name: string) => page.locator(`[data-testid="token"][data-token-name="${name}"]`);
  await expect(row("Claude Desktop one")).toContainText("claude-ai/0.1.0 kanban-craft-extension/");

  // Expired in the middle of a session: said in words, and nothing more is read.
  sql("update access_tokens set created_at = now() - interval '2 days', expires_at = now() - interval '1 minute' where name = 'Claude Desktop one'");
  const expired = await claude.use("list_boards");
  expect(expired.failed).toBe(true);
  expect(expired.text).toContain("revoked or expired");
  expect(expired.text).toContain("Settings, Plugins, Kanban Craft");
  expect(await claude.end()).toBe(0);
  expect(claude.log).not.toContain(secret);

  // Revoked: the same, at once.
  const second = await token("two");
  const again = new Extension(unpacked, { server_url: BASE_URL, access_token: `  ${second}\n` });
  await again.start();
  expect((await again.use("list_boards")).text).toContain("Desktop team board");
  page.once("dialog", (d) => void d.accept());
  await row("Claude Desktop two").getByTestId("token-revoke").click();
  await expect(page.getByTestId("token-list")).toHaveCount(0);
  expect((await again.use("list_boards")).text).toContain("revoked or expired");
  // Started with it later: one tool that says what is wrong, not a broken extension.
  expect(await again.end()).toBe(0);
  const later = new Extension(unpacked, { server_url: BASE_URL, access_token: second });
  await later.start();
  expect(await later.tools()).toEqual(["check_kanban_craft_connection"]);
  expect(await later.end()).toBe(0);
});

test("Claude Desktop: the section on every screen, and without the file", async ({ page }) => {
  await signIn(page, ADMIN);
  // The program is only built on Windows; elsewhere this test needs a stand-in.
  if (!fs.existsSync(FILE)) await page.route("**/downloads/kanban-craft.mcpb", (r) => r.fulfill({ status: 200, contentType: "application/octet-stream", body: "PK" }));
  await page.goto("/#/integrations");
  const section = page.getByTestId(SECTION);
  await expect(section.getByTestId("desk-download")).toBeVisible();
  await expect(section.getByTestId("desk-examples").getByRole("listitem")).toHaveCount(4);
  const example = section.getByTestId("desk-examples").getByRole("listitem").first();
  await example.getByRole("button").click();
  await expect(page.getByText("Copied.")).toBeVisible();
  for (const question of ["“Kanban Craft isn’t answering”", "“This access token isn’t valid”"]) {
    await section.getByText(question).focus();
    await page.keyboard.press("Enter");
  }
  await expect(section).toContainText("Claude’s tools come back by themselves");
  expect(await axe(page)).toEqual([]);
  const shot = async (name: string) => {
    await clearToasts(page);
    // Without the bar that stays in place while the page moves.
    await page.addStyleTag({ content: ".app-header { opacity: 0 !important }" });
    await section.screenshot({ path: path.join(ROOT, "docs", "reports", "screenshots", name) });
  };
  await shot("claude-desktop-section.png");

  for (const [width, name] of [
    [768, "claude-desktop-section-tablet.png"],
    [390, "claude-desktop-section-mobile-dark.png"],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    if (width === 390) await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await expect(section.getByTestId("desk-download")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    expect(await axe(page)).toEqual([]);
    await shot(name);
  }

  // The app's page instead of the file: no button that would download a page.
  await page.route("**/downloads/kanban-craft.mcpb", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "" }));
  await page.reload();
  await expect(section.getByTestId("desk-missing")).toBeVisible();
  await expect(section.getByTestId("desk-download")).toHaveCount(0);
  await screenshot(page, "claude-desktop-missing.png");
});
