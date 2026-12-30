// "My account", recovery, deleting an account and data retention (v0.5.0), with
// people and workspaces made for these tests only. Emails go to a small mail
// server in this file: nothing leaves this computer.
import { execFile } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { ADMIN, BASE_URL, loadEnv, MAIL_PORT, partDb, ROOT } from "./env";
import { sql } from "./db";
import { apiCall, choose, clearToasts, screenshot, signIn } from "./helpers";

type Id = { id: string };
interface Person {
  name: string;
  email: string;
  password: string;
}
const FIRST = "a first long passphrase";
const SECOND = "a second long passphrase";

const env = loadEnv();
/** The administrator's commands, as the server's own program offers them. */
async function command(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const release = path.join(process.env.CARGO_TARGET_DIR ?? path.join(ROOT, "target"), "release", process.platform === "win32" ? "kanban-craft.exe" : "kanban-craft");
  try {
    const { stdout, stderr } = await promisify(execFile)(process.env.TC_E2E_EXE ?? release, args, {
      cwd: ROOT,
      env: {
        ...process.env,
        TC_ENV: "test",
        TC_BIND: new URL(BASE_URL).host,
        TC_ALLOWED_ORIGINS: BASE_URL,
        TC_DATABASE_URL: partDb(env.TC_E2E_DATABASE_URL ?? ""),
        TC_DATABASE_OWNER_URL: partDb(env.TC_E2E_DATABASE_OWNER_URL ?? ""),
        TC_COOKIE_SECURE: "false",
      },
    });
    return { code: 0, out: stdout, err: stderr };
  } catch (e) {
    const x = e as { code: number; stdout: string; stderr: string };
    return { code: x.code, out: x.stdout, err: x.stderr };
  }
}

/** Just enough of SMTP to receive a message. */
const mails: string[] = [];
const mail = net.createServer((s) => {
  let data = false;
  let text = "";
  s.setEncoding("utf8");
  s.on("error", () => {});
  s.write("220 test\r\n");
  s.on("data", (chunk: string) => {
    text += chunk;
    for (;;) {
      const end = text.indexOf(data ? "\r\n.\r\n" : "\r\n");
      if (end < 0) return;
      const part = text.slice(0, end);
      text = text.slice(end + (data ? 5 : 2));
      if (data) {
        mails.push(part);
        data = false;
        s.write("250 ok\r\n");
      } else if (/^DATA/i.test(part)) {
        data = true;
        s.write("354 go on\r\n");
      } else if (/^QUIT/i.test(part)) s.end("221 bye\r\n");
      else s.write("250 ok\r\n");
    }
  });
});
test.beforeAll(() => new Promise<void>((done) => void mail.listen(MAIL_PORT, "127.0.0.1", done)));
test.afterAll(() => new Promise<void>((done) => void mail.close(() => done())));

/** The link in the newest message to somebody, put together again where the email wrapped it. */
async function mailedLink(to: string): Promise<string> {
  const find = () => mails.filter((m) => m.includes(to)).at(-1);
  await expect.poll(find, { timeout: 10_000 }).toBeTruthy();
  const text = find()!.replace(/=\r\n/g, "").replace(/=3D/g, "=");
  return /http\S+#\/reset-password\/[\w-]+/.exec(text)![0];
}

let n = 0;
/** Somebody new, in a workspace of the person whose page this is. */
async function invite(browser: Browser, owner: Page, ws: string, name: string): Promise<Person & Id & { page: Page; context: BrowserContext }> {
  const { token } = await apiCall<{ token: string }>(owner, "POST", `/api/workspaces/${ws}/invitations`, { role: "member" });
  const who = { name, email: `${name.split(" ")[0]!.toLowerCase()}.${++n}@example.test`, password: FIRST };
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  await page.goto("/");
  const r = await apiCall<{ user: Id }>(page, "POST", "/api/auth/register", { email: who.email, display_name: who.name, password: who.password, invite_token: token });
  await page.reload();
  await expect(page.getByRole("button", { name: /^Account:/ })).toBeVisible();
  return { ...who, id: r.user.id, page, context };
}

const newWorkspace = async (page: Page, name: string) => (await apiCall<{ workspace: Id }>(page, "POST", "/api/workspaces", { name })).workspace.id;

async function newCard(page: Page, ws: string, title: string) {
  const board = (await apiCall<{ board: Id }>(page, "POST", `/api/workspaces/${ws}/boards`, { title: "Plans" })).board.id;
  const b = `/api/workspaces/${ws}/boards/${board}`;
  const list = (await apiCall<{ list: Id }>(page, "POST", `${b}/lists`, { title: "Next" })).list.id;
  const card = (await apiCall<{ card: Id & { version: number } }>(page, "POST", `${b}/lists/${list}/cards`, { title })).card;
  return { b, board, card: card.id, version: card.version };
}

async function axe(page: Page) {
  await clearToasts(page);
  await page.waitForTimeout(250);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((x) => x.target.join(" ")).join(", ")}`);
}
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const signedOut = (page: Page) => expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
/** Opens an address as if from outside: also when the page shows the same one already. */
async function visit(page: Page, url: string) {
  await page.goto(url);
  await page.reload();
}

test("recovery: a link by email sets a new password, once", async ({ page, browser }) => {
  await signIn(page, ADMIN);
  const ws = await newWorkspace(page, "Recovery");
  const ann = await invite(browser, page, ws, "Ann Archer");

  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto("/");
  await visitor.getByTestId("forgot-password").click();
  await expect(visitor.getByRole("heading", { name: "Set a new password" })).toBeVisible();
  expect(await axe(visitor)).toEqual([]);
  const ask = async (email: string) => {
    await visit(visitor, "/#/forgot-password");
    await visitor.getByLabel("Email").fill(email);
    await visitor.getByTestId("ask-reset").click();
    await expect(visitor.getByTestId("recovery-sent")).toContainText("If an account exists for this email address");
    return visitor.getByTestId("recovery-sent").innerText();
  };
  // The same answer for an address nobody has.
  const unknown = await ask("nobody.here@example.test");
  expect(await ask(ann.email)).toBe(unknown);
  await screenshot(visitor, "recovery-sent.png");
  const first = await mailedLink(ann.email);
  expect(mails.some((m) => m.includes("nobody.here@"))).toBe(false);

  // Asking again: only the newest link works.
  mails.length = 0;
  await ask(ann.email);
  const link = await mailedLink(ann.email);
  expect(link).not.toBe(first);
  await visit(visitor, first);
  await expect(visitor.getByTestId("recovery-superseded")).toContainText("A newer link was made");

  await visit(visitor, link);
  await expect(visitor.getByTestId("recovery-valid")).toBeVisible();
  await visitor.getByTestId("new-password").fill(SECOND);
  await visitor.getByTestId("new-password-again").fill("a second wrong");
  await expect(visitor.getByText("The two new passwords are not the same.")).toBeVisible();
  await expect(visitor.getByTestId("save-reset")).toBeDisabled();
  await visitor.getByRole("button", { name: "Show what is typed in “New password again”" }).click();
  await expect(visitor.getByTestId("new-password-again")).toHaveAttribute("type", "text");
  await visitor.getByTestId("new-password-again").fill(SECOND);
  await expect(visitor.getByTestId("revoke-integrations")).toBeChecked();
  expect(await axe(visitor)).toEqual([]);
  await screenshot(visitor, "recovery-new-password.png");
  await visitor.getByTestId("save-reset").click();
  await expect(visitor.getByTestId("recovery-done")).toBeVisible();
  expect(visitor.url()).not.toContain(link.split("/").pop()!);

  // Signed out where she was signed in, without reloading there.
  await signedOut(ann.page);
  await visitor.getByTestId("back-to-sign-in").click();
  await signIn(visitor, { email: ann.email, password: SECOND });
  await visit(visitor, link);
  await expect(visitor.getByTestId("recovery-used")).toContainText("used already");
  await visit(visitor, "/#/reset-password/not-a-real-link");
  await expect(visitor.getByTestId("recovery-unknown")).toBeVisible();

  // One that ran out.
  mails.length = 0;
  await ask(ann.email);
  const late = await mailedLink(ann.email);
  sql(`update password_resets set created_at = now() - interval '1 hour', expires_at = now() - interval '1 minute' where used_at is null and superseded_at is null and user_id = '${ann.id}'`);
  await visit(visitor, late);
  await expect(visitor.getByTestId("recovery-expired")).toContainText("expired");
  expect(await axe(visitor)).toEqual([]);
  await ann.context.close();
  await visitor.context().close();
});

test("recovery: without email, the administrator makes the link on the server's computer", async ({ page, browser }) => {
  await signIn(page, ADMIN);
  const ws = await newWorkspace(page, "Recovery by hand");
  const bob = await invite(browser, page, ws, "Bob Baker");
  // How the page reads on an installation without an email server.
  await bob.page.route("**/api/instance", async (r) => {
    const response = await r.fetch();
    await r.fulfill({ response, json: { ...(await response.json()), password_reset: "administrator" } });
  });
  await visit(bob.page, "/#/forgot-password");
  await expect(bob.page.getByText("This installation doesn’t send email", { exact: false })).toBeVisible();
  await bob.page.getByLabel("Email").fill(bob.email);
  await bob.page.getByTestId("ask-reset").click();
  await expect(bob.page.getByTestId("recovery-sent")).toContainText("Ask the person who runs Kanban Craft");

  const made = await command("reset-link", "--email", bob.email);
  expect(made.code, made.err).toBe(0);
  const link = /http\S+#\/reset-password\/[\w-]+/.exec(made.out)![0];
  expect(link.startsWith(BASE_URL)).toBe(true);
  expect((await command("reset-link", "--email", "nobody.here@example.test")).code).toBe(3);
  expect((await command("reset-link")).code).toBe(2);
  await visit(bob.page, link);
  await bob.page.getByTestId("new-password").fill(SECOND);
  await bob.page.getByTestId("new-password-again").fill(SECOND);
  await bob.page.getByTestId("save-reset").click();
  await expect(bob.page.getByTestId("recovery-done")).toBeVisible();
  await signIn(bob.page, { email: bob.email, password: SECOND });
  await bob.context.close();
});

test("password: changing it checks the old one and signs the other devices out", async ({ page, browser }) => {
  await signIn(page, ADMIN);
  const ws = await newWorkspace(page, "Passwords");
  const cleo = await invite(browser, page, ws, "Cleo Clark");
  const phone = await (await browser.newContext()).newPage();
  await signIn(phone, cleo);

  const p = cleo.page;
  await p.getByRole("button", { name: /^Account:/ }).click();
  await p.getByTestId("open-account").click();
  await p.getByTestId("section-security").click();
  const form = p.getByTestId("change-password");
  await form.getByTestId("current-password").fill("not my password at all");
  await form.getByTestId("new-password").fill(SECOND);
  await form.getByTestId("new-password-again").fill(SECOND);
  await form.getByTestId("save-password").click();
  await expect(form.getByText("That is not your current password.")).toBeVisible();
  // Leaving now would lose what was typed.
  p.once("dialog", (d) => void d.dismiss());
  await p.getByTestId("section-sessions").click();
  await expect(form).toBeVisible();
  await form.getByTestId("current-password").fill(FIRST);
  await form.getByTestId("save-password").click();
  await expect(p.getByText("Password changed. Your other devices were signed out.")).toBeVisible();
  await expect(form.getByTestId("current-password")).toHaveValue("");
  await signedOut(phone);
  await p.reload();
  await expect(form.getByText("Last changed")).toBeVisible();
  expect(await axe(p)).toEqual([]);
  await screenshot(p, "account-security.png");
  await signIn(phone, { ...cleo, password: SECOND });
  await phone.context().close();
  await cleo.context.close();
});

test("profile: name, avatar, formats and time zone apply everywhere, and stored dates stay", async ({ page, browser }) => {
  await signIn(page, ADMIN);
  const ws = await newWorkspace(page, "Profiles");
  const dana = await invite(browser, page, ws, "Dana Diaz");
  const { b, card, board } = await newCard(page, ws, "Launch");
  // 23:30 UTC is the next day in many zones.
  const due = "2030-06-15T23:30:00.000Z";
  await apiCall(page, "PUT", `${b}/cards/${card}/dates`, { start_at: null, due_at: due, due_complete: false, reminder_minutes: null });
  const stored = () => sql(`select due_at at time zone 'UTC' from cards where id = '${card}'`);
  const before = stored();

  const p = dana.page;
  await p.goto("/#/account/profile");
  await expect(p.getByTestId("profile-email")).toHaveText(dana.email);
  await expect(p.getByTestId("save-profile")).toBeDisabled();
  await p.getByLabel("Display name").fill("Dana Díaz");
  await p.getByLabel("Avatar initials").fill("DZ");
  await p.getByTestId("color-purple").check();
  await expect(p.getByTestId("avatar-preview").locator("[data-avatar=purple]")).toHaveText("DZ");
  await choose(p.getByTestId("format-locale"), { label: "German (Germany)" });
  await p.getByTestId("time-zone").fill("kiritimati");
  await p.getByRole("option", { name: "Pacific/Kiritimati (UTC+14)" }).click();
  await expect(p.getByTestId("time-zone")).toHaveValue("Pacific/Kiritimati (UTC+14)");
  await expect(p.getByTestId("format-example")).toContainText("12.345,67");
  expect(await axe(p)).toEqual([]);
  await p.getByTestId("save-profile").click();
  await expect(p.getByText("Profile saved.")).toBeVisible();
  await p.evaluate(() => scrollTo(0, 0));
  await screenshot(p, "account-profile.png");
  await expect(p.getByRole("button", { name: /^Account: Dana Díaz/ })).toContainText("DZ");

  // 15 June 23:30 UTC is 16 June, 13:30 there, written the German way.
  await p.goto(`/#/w/${ws}/b/${board}`);
  await expect(p.getByTestId("card").first()).toContainText("16. Juni 2030");
  // Others see the new name and avatar.
  await page.goto(`/#/w/${ws}/members`);
  await expect(page.getByText("Dana Díaz", { exact: true })).toBeVisible();
  await expect(page.locator("[data-avatar=purple]").first()).toHaveText("DZ");
  // For everyone else, and in the database, nothing moved.
  expect(stored()).toBe(before);
  const shown = await page.evaluate((at) => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }), due);
  await page.goto(`/#/w/${ws}/b/${board}`);
  await expect(page.getByTestId("card").first()).toContainText(shown);

  // Back to how it was.
  await p.goto("/#/account/profile");
  await choose(p.getByTestId("format-locale"), { label: "Automatic" });
  await p.getByTestId("time-zone").fill("same as");
  await p.getByRole("option", { name: /^Same as this device/ }).click();
  await p.getByLabel("Avatar initials").fill("");
  await p.getByTestId("color-auto").check();
  await p.getByTestId("save-profile").click();
  await expect(p.getByTestId("save-profile")).toBeDisabled();
  expect(sql(`select num_nonnulls(avatar_color, avatar_initials, format_locale, time_zone) from users where id = '${dana.id}'`)).toBe("0");
  await dana.context.close();
});

test("devices: both are listed, one is signed out from the other, then everywhere", async ({ page, browser }) => {
  await signIn(page, ADMIN);
  const ws = await newWorkspace(page, "Devices");
  const eli = await invite(browser, page, ws, "Eli Evans");
  const other = await (
    await browser.newContext({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" })
  ).newPage();
  await signIn(other, eli);

  const p = eli.page;
  await p.goto("/#/account/sessions");
  const rows = p.getByTestId("session");
  await expect(rows).toHaveCount(2);
  await expect(p.locator('[data-testid="session"][data-current="true"]')).toContainText("This device");
  const phone = rows.filter({ hasText: "Safari on iPhone" });
  await expect(phone).toContainText("last active");
  expect(await axe(p)).toEqual([]);
  await screenshot(p, "account-sessions.png");
  await phone.getByTestId("session-end").click();
  await expect(rows).toHaveCount(1);
  // The other one is told at once; this one goes on, and so does everybody else.
  await signedOut(other);
  await expect(p.getByText("You are not signed in anywhere else.")).toBeVisible();
  await expect(p.getByTestId("end-others")).toBeDisabled();

  await signIn(other, eli);
  await p.getByTestId("sessions-refresh").click();
  await expect(rows).toHaveCount(2);
  p.once("dialog", (d) => void d.accept());
  await p.getByTestId("end-others").click();
  await expect(rows).toHaveCount(1);
  await signedOut(other);

  await signIn(other, eli);
  p.once("dialog", (d) => void d.accept());
  await p.getByTestId("end-all").click();
  await signedOut(p);
  await signedOut(other);
  await page.reload();
  await expect(page.getByRole("button", { name: /^Account:/ })).toBeVisible();
  await other.context().close();
  await eli.context.close();
});

test("security activity: one's own, filtered, and everybody's for the administrator", async ({ page, browser }) => {
  await signIn(page, ADMIN);
  const ws = await newWorkspace(page, "Activity");
  const fay = await invite(browser, page, ws, "Fay Foster");
  const wrong = await (await browser.newContext()).newPage();
  await wrong.goto("/");
  await wrong.getByLabel("Email").fill(fay.email);
  await wrong.getByLabel("Password").fill("not the right password");
  await wrong.getByRole("button", { name: "Sign in" }).click();
  await expect(wrong.getByRole("alert")).toBeVisible();
  await wrong.context().close();

  const p = fay.page;
  await p.goto("/#/account/activity");
  const mine = p.getByTestId("log-entry");
  await expect(mine.first()).toHaveAttribute("data-outcome", "failure");
  await expect(mine.first()).toContainText("Someone tried to sign in with a wrong password");
  await expect(mine.first()).toContainText("Failed");
  await expect(p.getByTestId("log-entries")).toContainText("Account created");
  expect(await p.getByTestId("log-entries").innerText()).not.toContain(ADMIN.email);
  await choose(p.getByTestId("log-group"), "integrations");
  await expect(p.getByText("Nothing matches these filters.")).toBeVisible();
  await p.getByTestId("log-clear").click();
  await expect(mine.first()).toBeVisible();
  expect(await axe(p)).toEqual([]);
  await screenshot(p, "account-activity.png");
  // The administrator's page isn't theirs.
  await p.goto("/#/admin");
  await expect(p.getByTestId("admin-only")).toBeVisible();
  expect(await p.evaluate(() => fetch("/api/admin/security-events", { headers: { "X-TC-Request": "1" } }).then((r) => r.status))).toBe(403);

  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByTestId("open-admin").click();
  const all = page.getByTestId("log-entry");
  await expect(all.first()).toContainText(fay.email);
  // Older pages follow the newest, without repeating or skipping any.
  sql(`insert into security_events (id, at, kind, user_id, actor_id) select gen_random_uuid(), now() - interval '2 days', 'sign_in', '${fay.id}', '${fay.id}' from generate_series(1, 35)`);
  await page.reload();
  await expect(all).toHaveCount(30);
  const total = Number(sql("select count(*) from security_events"));
  for (let have = 30; have < total; have += 30) {
    await page.getByTestId("log-more").click();
    await expect(all).toHaveCount(Math.min(have + 30, total));
  }
  await expect(page.getByTestId("log-more")).toHaveCount(0);
  await choose(page.getByTestId("log-group"), "account");
  await expect(all.first()).toHaveAttribute("data-kind", "account_created");
  expect(new Set(await all.evaluateAll((els) => els.map((e) => e.getAttribute("data-kind"))))).toEqual(new Set(["account_created"]));
  await page.getByTestId("log-clear").click();
  await expect(all.first()).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await screenshot(page, "admin-security-activity.png");
  // How long it is kept.
  await page.getByTestId("log-days").fill("5");
  await expect(page.getByTestId("save-log-days")).toBeDisabled();
  await page.getByTestId("log-days").fill("200");
  await page.getByTestId("save-log-days").click();
  await expect(page.getByTestId("security-log")).toContainText("Entries are deleted after 200 days.");
  await page.getByTestId("log-days").fill("180");
  page.once("dialog", (d) => void d.accept());
  await page.getByTestId("save-log-days").click();
  await expect(page.getByTestId("security-log")).toContainText("Entries are deleted after 180 days.");
  await page.getByTestId("section-recovery").click();
  await expect(page.getByTestId("recovery-method")).toContainText("By email");
  await page.getByTestId("section-data").click();
  await expect(page.getByTestId("admin-backups")).toBeVisible();
  await expect(page.getByTestId("admin-retention")).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/powershell|\.ps1/i);
  await fay.context.close();
});

test("deleting an account: blocked while others depend on it, then gone, with shared work kept", async ({ page, browser }) => {
  await signIn(page, ADMIN);
  const home = await newWorkspace(page, "Shared home");
  const gil = await invite(browser, page, home, "Gil Garcia");
  const g = gil.page;
  // Gil's own workspace with somebody in it, and one just for Gil.
  const team = await newWorkspace(g, "Gil’s team");
  await newWorkspace(g, "Gil alone");
  const hana = await invite(browser, g, team, "Hana Hall");
  const { b, board, card } = await newCard(g, team, "Written by Gil");
  await apiCall(g, "POST", `${b}/cards/${card}/comments`, { body: "Gil Garcia was here" });

  await g.goto("/#/account/privacy");
  await expect(g.getByTestId("privacy-counts")).toContainText("Workspaces you are in");
  await g.getByTestId("delete-start").click();
  await expect(g.getByTestId("delete-blocked")).toContainText("Gil’s team");
  await expect(g.getByTestId("delete-blocked")).not.toContainText("Gil alone");
  await expect(g.getByTestId("delete-confirm")).toHaveCount(0);
  expect(await axe(g)).toEqual([]);
  await screenshot(g, "account-delete-blocked.png");
  await g.getByTestId("delete-transfer").click();
  await expect(g).toHaveURL(new RegExp(`/w/${team}/members$`));
  await expect(g.getByText("Hana Hall", { exact: true })).toBeVisible();
  await apiCall(g, "POST", `/api/workspaces/${team}/transfer-ownership`, { user_id: hana.id, confirm_name: "Gil’s team" });

  await g.goto("/#/account/privacy");
  await g.getByTestId("delete-start").click();
  await expect(g.getByTestId("delete-workspaces")).toContainText("Gil alone");
  await expect(g.getByTestId("delete-blocked")).toHaveCount(0);
  const go = g.getByTestId("delete-confirm");
  await expect(go).toBeDisabled();
  await g.getByTestId("delete-password").fill("not my password at all");
  await g.getByTestId("delete-agree").check();
  await expect(go).toBeDisabled();
  await g.getByTestId("delete-workspace").check();
  await expect(go).toBeEnabled();
  expect(await axe(g)).toEqual([]);
  await screenshot(g, "account-delete.png");
  g.once("dialog", (d) => void d.accept());
  await go.click();
  await expect(g.getByText("That is not your current password.")).toBeVisible();
  await g.getByTestId("delete-password").fill(FIRST);
  g.once("dialog", (d) => void d.accept());
  await go.click();
  await signedOut(g);
  await g.getByLabel("Email").fill(gil.email);
  await g.getByLabel("Password").fill(FIRST);
  await g.getByRole("button", { name: "Sign in" }).click();
  await expect(g.getByRole("alert")).toBeVisible();

  // Hana still has the card and the comment; the name typed in it is as it was.
  const h = hana.page;
  await h.goto(`/#/w/${team}/b/${board}/c/${card}`);
  await expect(h.getByTestId("card-panel")).toContainText("Gil Garcia was here");
  await expect(h.getByTestId("card-panel")).toContainText("Former member");
  expect(sql(`select count(*) from users where email = '${gil.email}'`)).toBe("0");
  await gil.context.close();
  await hana.context.close();
});

test("deleting an account: the only administrator can’t leave", async ({ page }) => {
  await signIn(page, ADMIN);
  await page.goto("/#/account/privacy");
  await page.getByTestId("delete-start").click();
  await expect(page.getByTestId("delete-last-admin")).toContainText("make-admin");
  await expect(page.getByTestId("delete-confirm")).toHaveCount(0);
});

test("data retention: off at first, shown before it is agreed to, and only for managers", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN);
  const ws = await newWorkspace(page, "Tidy");
  const ivy = await invite(browser, page, ws, "Ivy Ingram");
  const { b, card, version } = await newCard(page, ws, "Old card");
  const list = (await apiCall<{ list: Id }>(page, "POST", `${b}/lists`, { title: "Later" })).list.id;
  const kept = (await apiCall<{ card: Id }>(page, "POST", `${b}/lists/${list}/cards`, { title: "Fresh card" })).card.id;
  await apiCall(page, "POST", `${b}/cards/${card}/archive`, { expected_version: version });
  sql(`update cards set archived_at = now() - interval '100 days' where id = '${card}'`);

  await page.goto(`/#/w/${ws}`);
  await page.getByTestId("open-workspace-settings").click();
  const section = page.getByTestId("retention");
  await expect(section).toContainText("Automatic deletion is off");
  await expect(section.getByTestId("retention-save")).toHaveCount(0);
  await section.getByTestId("retention-archived").check();
  await section.getByTestId("retention-archived-days").fill("3");
  await expect(section.getByRole("alert")).toContainText("From 7 to 3650 days");
  await section.getByTestId("retention-archived-days").fill("90");
  await expect(section.getByTestId("preview-cards")).toHaveText("1");
  await expect(section.getByTestId("retention-save")).toBeDisabled();
  await section.getByTestId("retention-agree").check();
  // Another number means another look, and agreeing again.
  await section.getByTestId("retention-archived-days").fill("365");
  await expect(section.getByTestId("preview-cards")).toHaveText("0");
  await expect(section.getByTestId("retention-agree")).not.toBeChecked();
  await section.getByTestId("retention-archived-days").fill("90");
  await expect(section.getByTestId("preview-cards")).toHaveText("1");
  await section.getByTestId("retention-agree").check();
  expect(await axe(page)).toEqual([]);
  await section.scrollIntoViewIfNeeded();
  await screenshot(page, "workspace-retention.png");
  await section.getByTestId("retention-save").click();
  await expect(section.getByTestId("retention-status")).toContainText("On. Next time:");
  // Nothing goes on the first day.
  expect(sql(`select count(*) from cards where id = '${card}'`)).toBe("1");

  sql(`update workspace_retention set next_run_at = now() where workspace_id = '${ws}'`);
  sql("select tc_retention_due()");
  await expect.poll(() => sql(`select count(*) from cards where id = '${card}'`), { timeout: 60_000, intervals: [1000] }).toBe("0");
  expect(sql(`select count(*) from cards where id = '${kept}'`)).toBe("1");
  await expect.poll(() => sql(`select last_success_at is not null from workspace_retention where workspace_id = '${ws}'`)).toBe("t");
  await page.reload();
  await page.getByTestId("open-workspace-settings").click();
  await expect(section.getByTestId("retention-status")).toContainText("cards 1");
  await section.getByTestId("retention-archived").uncheck();
  await section.getByTestId("retention-save").click();
  await expect(section.getByTestId("retention-status")).toContainText("Automatic deletion is off");

  // Members can't see or change it.
  await ivy.page.goto(`/#/w/${ws}`);
  await expect(ivy.page.getByRole("heading", { name: "Tidy", level: 1 })).toBeVisible();
  await expect(ivy.page.getByTestId("open-workspace-settings")).toHaveCount(0);
  await ivy.context.close();
});

test("every page fits phones and tablets, in light and dark, with the keyboard", async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page, ADMIN);
  const pages = ["account/profile", "account/security", "account/sessions", "account/activity", "account/privacy", "admin/activity", "admin/recovery", "admin/data"];
  for (const [width, height] of [
    [360, 740],
    [820, 1180],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: width === 360 ? "dark" : "light", reducedMotion: "reduce" });
    for (const at of pages) {
      await page.goto(`/#/${at}`);
      await expect(page.getByTestId("settings-pages").locator("section").first()).toBeVisible();
      await expect(page.getByTestId("settings-pages").locator('[data-slot="skeleton"]')).toHaveCount(0);
      expect(await overflow(page), `${at} at ${width}`).toBeLessThanOrEqual(0);
      expect(await axe(page), `${at} at ${width}`).toEqual([]);
      if (width === 360 && at === "account/profile") await screenshot(page, "account-profile-phone.png");
    }
  }
  // The sections can be reached and used without a mouse.
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("/#/account/profile");
  await page.getByTestId("section-profile").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("section-security")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("change-password")).toBeVisible();
  await expect(page.getByTestId("section-security")).toHaveAttribute("aria-current", "page");
});
