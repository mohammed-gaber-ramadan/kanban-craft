// ChatGPT: the tunnel's controls on the Developer integrations page, and a
// client that signs in through the approval page, works, and is disconnected.
// The test plays ChatGPT's part by its published rules; this is not ChatGPT.
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, BASE_URL, MEMBER, ROOT } from "./env";
import { apiCall, clearToasts, screenshot, signIn } from "./helpers";

const REDIRECT = "https://chatgpt.com/connector/oauth/browser-test";
const TUNNEL_ID = `tunnel_${"0123456789abcdef".repeat(2)}`;

async function axe(page: Page) {
  await clearToasts(page);
  await page.waitForTimeout(250);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

const wide = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

/** ChatGPT's side of the sign-in, without a browser of its own. */
class Client {
  readonly verifier = randomBytes(32).toString("base64url");
  id = "";
  secrets: { access_token: string; refresh_token: string } = { access_token: "", refresh_token: "" };

  async register() {
    const r = await fetch(`${BASE_URL}/oauth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: [REDIRECT] }) });
    this.id = ((await r.json()) as { client_id: string }).client_id;
    return this;
  }
  address(extra: Record<string, string> = {}) {
    const query = {
      response_type: "code",
      client_id: this.id,
      redirect_uri: REDIRECT,
      scope: "read write boards automation delete",
      state: "s1",
      code_challenge: createHash("sha256").update(this.verifier).digest("base64url"),
      code_challenge_method: "S256",
      resource: `${BASE_URL}/mcp`,
      ...extra,
    };
    return `${BASE_URL}/oauth/authorize?${new URLSearchParams(query)}`;
  }
  async exchange(code: string) {
    const r = await fetch(`${BASE_URL}/oauth/token`, {
      method: "POST",
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: this.id, code, redirect_uri: REDIRECT, code_verifier: this.verifier }),
    });
    this.secrets = (await r.json()) as Client["secrets"];
    return r.status;
  }
  async call(name: string, args: object = {}) {
    const r = await fetch(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.secrets.access_token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "User-Agent": "openai-mcp/1.0.0" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    return { status: r.status, text: await r.text() };
  }
}

test("ChatGPT: approved on Kanban Craft's own page, used, and revoked", async ({ page, browser }) => {
  await signIn(page, ADMIN);
  const make = async (name: string) => {
    const ws = (await apiCall<{ workspace: { id: string } }>(page, "POST", "/api/workspaces", { name })).workspace.id;
    await apiCall(page, "POST", `/api/workspaces/${ws}/boards`, { title: `${name} board` });
    return ws;
  };
  await make("Shared with ChatGPT");
  await make("Kept from ChatGPT");
  let answer = "";
  await page.route("https://chatgpt.com/**", (r) => {
    answer = r.request().url();
    return r.fulfill({ status: 200, contentType: "text/html", body: "<title>ChatGPT</title>Connected" });
  });
  const client = await new Client().register();

  // Saying no gives nothing.
  await page.goto(client.address());
  const form = page.getByTestId("authorize");
  await expect(form.getByRole("heading", { level: 1 })).toHaveText("ChatGPT wants to use Kanban Craft");
  await expect(form).toContainText(ADMIN.email);
  await expect(form.getByTestId("authorize-where")).toContainText("chatgpt.com");
  await form.getByTestId("authorize-deny").click();
  await expect.poll(() => answer).toContain("error=access_denied");
  answer = "";

  // Deleting is asked for, but only ticked by the person.
  await page.goto(client.address());
  await expect(form.getByTestId("scope-write")).toBeChecked();
  await expect(form.getByTestId("scope-delete")).not.toBeChecked();
  await form.getByTestId("scope-boards").uncheck();
  await form.getByTestId("token-some").check();
  await form.getByTestId("authorize-allow").click();
  await expect(form.getByRole("alert")).toHaveText("Choose at least one workspace.");
  await form.getByText("Shared with ChatGPT").click();
  expect(await axe(page)).toEqual([]);
  await screenshot(page, "chatgpt-approval.png");
  await form.getByTestId("authorize-allow").click();
  await expect.poll(() => answer).toContain("code=");
  const back = new URL(answer);
  expect(back.origin + back.pathname).toBe(REDIRECT);
  expect(back.searchParams.get("state")).toBe("s1");
  expect(await client.exchange(back.searchParams.get("code")!)).toBe(200);

  const seen = await client.call("list_workspaces");
  expect(seen.text).toContain("Shared with ChatGPT");
  expect(seen.text).not.toContain("Kept from ChatGPT");
  expect((await client.call("create_board", { workspace: "Shared with ChatGPT", name: "No" })).text).toContain("missing_scope");

  // The page knows, and Revoke ends it at once.
  await page.goto("/#/integrations");
  await expect(page.getByTestId("gpt-signed-in")).toContainText("ChatGPT is signed in, and last used");
  const row = page.locator('[data-testid="token"][data-token-name="ChatGPT"]');
  await expect(row.getByTestId("token-app")).toHaveText("Signed in from ChatGPT");
  await expect(row).toContainText("openai-mcp/1.0.0");
  page.once("dialog", (d) => void d.accept());
  await row.getByTestId("token-revoke").click();
  await expect(page.getByTestId("gpt-signed-in")).toHaveCount(0);
  expect((await client.call("list_workspaces")).status).toBe(401);

  // Signed out: first the sign-in page, then the same request.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const phone = await context.newPage();
  await phone.goto(client.address());
  await phone.getByLabel(/email/i).fill(ADMIN.email);
  await phone.getByLabel(/password/i).first().fill(ADMIN.password);
  await phone.getByRole("button", { name: /sign in/i }).click();
  await expect(phone.getByTestId("authorize-allow")).toBeVisible();
  expect(await wide(phone)).toBeLessThanOrEqual(0);
  expect(await axe(phone)).toEqual([]);
  await screenshot(phone, "chatgpt-approval-mobile-dark.png");

  // A request that isn't right is explained, and goes nowhere.
  await phone.goto(client.address({ redirect_uri: "https://evil.example/" }));
  await expect(phone.getByTestId("authorize-bad")).toContainText("Nothing was allowed");
  await expect(phone.getByTestId("authorize-allow")).toHaveCount(0);
  await context.close();
});

test("ChatGPT: the tunnel is set up, started, repaired, stopped and removed on the page", async ({ page }) => {
  test.skip(process.platform !== "win32", "the tunnel is run on Windows only");
  await signIn(page, ADMIN);
  await page.goto("/#/integrations");
  const section = page.getByTestId("dev-chatgpt");
  await expect(section.getByTestId("gpt-installed")).toBeVisible();
  await expect(section.getByTestId("gpt-start")).toBeDisabled();
  await expect(section.getByTestId("gpt-examples").getByRole("listitem")).toHaveCount(5);
  await expect(section.getByTestId("gpt-unverified")).toBeVisible();

  const save = async (id: string, key: string) => {
    await section.getByTestId("gpt-id").fill(id);
    if (key) await section.getByTestId("gpt-key").fill(key);
    await section.getByTestId("gpt-save").click();
  };
  await save("tunnel_1", "sk-proj-old");
  await expect(section.getByTestId("gpt-form").getByRole("alert")).toContainText("32 letters and digits");
  await save(TUNNEL_ID, "sk-admin-everything");
  await expect(section.getByTestId("gpt-form").getByRole("alert")).toContainText("administrator key");
  await save(TUNNEL_ID, "sk-proj-old");
  await expect(section.getByText("Both are saved")).toBeVisible();
  await expect(section.getByTestId("gpt-key")).toHaveValue("");

  // A key OpenAI doesn't accept is named as the reason.
  await section.getByTestId("gpt-start").click();
  await expect(section.getByTestId("gpt-problem")).toContainText("OpenAI refused the API key", { timeout: 15_000 });
  expect(await axe(page)).toEqual([]);
  // A new one is used at once, without starting again.
  await save(TUNNEL_ID, "sk-proj-good");
  const state = section.getByTestId("gpt-state");
  await expect(state).toHaveText("Connected to OpenAI", { timeout: 15_000 });
  await expect(section.getByTestId("gpt-problem")).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
  const shot = async (name: string) => {
    await clearToasts(page);
    await page.addStyleTag({ content: ".app-header { opacity: 0 !important }" });
    await section.screenshot({ path: path.join(ROOT, "docs", "reports", "screenshots", name) });
  };
  await shot("chatgpt-section.png");
  for (const [width, name] of [
    [768, "chatgpt-section-tablet.png"],
    [390, "chatgpt-section-mobile-dark.png"],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    if (width === 390) await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await expect(state).toHaveText("Connected to OpenAI");
    expect(await wide(page)).toBeLessThanOrEqual(0);
    expect(await axe(page)).toEqual([]);
    await shot(name);
  }

  await section.getByTestId("gpt-stop").click();
  await expect(state).toHaveText("Off");
  await section.getByTestId("gpt-start").click();
  await expect(state).toHaveText("Connected to OpenAI", { timeout: 15_000 });
  page.once("dialog", (d) => void d.accept());
  await section.getByTestId("gpt-forget").click();
  await expect(state).toHaveText("Off");
  await expect(section.getByTestId("gpt-id")).toHaveValue("");
  await expect(section.getByTestId("gpt-start")).toBeDisabled();
});

test("ChatGPT: before the download, on a public server, and for those who can't switch it", async ({ page }) => {
  await signIn(page, ADMIN);
  const section = page.getByTestId("dev-chatgpt");
  const answer = (body: object) => page.route("**/api/chatgpt/tunnel", (r) => r.fulfill({ json: body }));
  const none = { available: true, installed: false, installing: false, install_problem: null, version: "0.0.23", download_bytes: 29_739_647, tunnel_id: null, has_key: false, on: false, state: "off", problem: null, since: "2026-01-01T00:00:00Z", public_url: null };

  await answer({ ...none, install_problem: "checksum" });
  await page.goto("/#/integrations");
  await expect(section.getByTestId("gpt-install")).toBeEnabled();
  await expect(section).toContainText("isn’t the one that was tested");
  expect(await axe(page)).toEqual([]);
  await answer({ ...none, installing: true });
  await page.reload();
  await expect(section.getByTestId("gpt-install")).toHaveText("Downloading…");

  // With a public address there is no tunnel, only that address.
  await answer({ available: false, reason: "server", public_url: "https://boards.example/mcp" });
  await page.reload();
  await expect(section).toContainText("https://boards.example/mcp");
  await expect(section.getByTestId("gpt-start")).toHaveCount(0);
  await expect(section).toContainText("Connection: Server URL");
  for (const [reason, text] of [
    ["elsewhere", "on the computer Kanban Craft runs on"],
    ["server", "public https address"],
    ["admin", "only its administrator can switch on"],
  ]) {
    await answer({ available: false, reason, public_url: null });
    await page.reload();
    await expect(section.getByTestId("gpt-unavailable")).toContainText(text!);
  }
  await page.unroute("**/api/chatgpt/tunnel");

  // Someone who isn't the administrator, for real.
  await apiCall(page, "PUT", "/api/admin/registration", { open_registration: true });
  const other = { ...MEMBER, email: "chatgpt-member@example.test" };
  const context = await page.context().browser()!.newContext();
  const theirs = await context.newPage();
  await theirs.goto(`${BASE_URL}/`);
  await apiCall(theirs, "POST", "/api/auth/register", { email: other.email, display_name: other.name, password: other.password });
  await theirs.goto(`${BASE_URL}/#/integrations`);
  await theirs.reload();
  const unavailable = process.platform === "win32" ? "only its administrator can switch on" : "public https address";
  await expect(theirs.getByTestId("gpt-unavailable")).toContainText(unavailable);
  await expect(theirs.getByTestId("gpt-install")).toHaveCount(0);
  await expect(theirs.getByTestId("gpt-start")).toHaveCount(0);
  await context.close();
  await apiCall(page, "PUT", "/api/admin/registration", { open_registration: false });
});
