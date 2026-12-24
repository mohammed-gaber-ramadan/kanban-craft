// Phase 1C in the browser: members page, invitation links (invite-only
// registration through a link, single use, revocation), private boards with
// board membership, accessibility of the new surfaces, and report screenshots.
import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN, ROOT } from "./env";
import { apiCall, clearToasts, screenshot, signIn, openWorkspace } from "./helpers";

const TEAMMATE = { name: "Taylor Teammate", email: "taylor@example.test", password: "a long team passphrase" };

async function axe(page: Page, name: string) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const out = path.join(ROOT, "test-results", "axe-results.json");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const previous = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : {};
  previous[name] = {
    passes: result.passes.length,
    violations: result.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, targets: v.nodes.map((n) => n.target.join(" ")) })),
  };
  fs.writeFileSync(out, JSON.stringify(previous, null, 2));
  return result.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

async function openMembers(page: Page) {
  await page.getByTestId("open-members").click();
  await expect(page.getByRole("heading", { name: "Members", level: 1 })).toBeVisible();
  await expect(page.getByTestId("member-row").first()).toBeVisible();
}

async function createInvite(page: Page, role: "Admin" | "Member" | "Viewer" = "Member"): Promise<string> {
  await page.getByTestId("tab-invitations").click();
  if (role !== "Member") {
    await page.getByTestId("invite-role").click();
    await page.getByRole("option", { name: role }).click();
  }
  await page.getByTestId("create-invite").click();
  const link = page.getByTestId("invite-link");
  await expect(link).toBeVisible();
  const value = await link.inputValue();
  expect(value).toMatch(/#\/invite\/[A-Za-z0-9_-]{43}$/);
  return value;
}

test("invite a teammate by link, share a private board, revoke a link", async ({ page, browser }) => {
  await signIn(page, ADMIN);
  await openWorkspace(page, "Studio");
  await expect(page.getByRole("heading", { name: "Studio", level: 1 })).toBeVisible();
  const workspaceUrl = page.url();

  // Members page and an invitation link (registration is invite-only).
  await openMembers(page);
  expect(await axe(page, "members-light")).toEqual([]);
  await screenshot(page, "desktop-members.png");
  const link = await createInvite(page);
  await screenshot(page, "desktop-invite-link.png");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.locator('[data-testid="invitation-row"][data-status="pending"]')).toHaveCount(1);
  expect(await axe(page, "invitations-light")).toEqual([]);
  await screenshot(page, "desktop-invitations.png");

  // A new person opens the link signed out, creates an account and joins at once.
  const guestContext = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const guest = await guestContext.newPage();
  await guest.goto(link);
  await expect(guest.getByTestId("invite-summary")).toContainText("Studio");
  await expect(guest.getByRole("heading", { name: "Create your account to join" })).toBeVisible();
  expect(await axe(guest, "invite-sign-up")).toEqual([]);
  await screenshot(guest, "desktop-invite-accept.png");
  await guest.getByLabel("Your name").fill(TEAMMATE.name);
  await guest.getByLabel("Email").fill(TEAMMATE.email);
  await guest.getByLabel("Password").fill(TEAMMATE.password);
  await guest.getByRole("button", { name: "Create account" }).click();
  await expect(guest.getByRole("heading", { name: "Studio", level: 1 })).toBeVisible();
  await expect(guest.getByText("Member", { exact: true }).first()).toBeVisible();

  // The link worked once: opening it again says so.
  await guest.goto(link);
  await expect(guest.getByTestId("invite-summary")).toHaveAttribute("data-status", "accepted");
  await expect(guest.getByTestId("accept-invite")).toHaveCount(0);

  // The teammate appears for the administrator, who makes them a viewer and back.
  await page.reload();
  await page.getByTestId("tab-members").click();
  const row = page.locator(`[data-testid="member-row"][data-email="${TEAMMATE.email}"]`);
  await expect(row).toBeVisible();
  await row.getByTestId("role-select").click();
  await page.getByRole("option", { name: "Viewer" }).click();
  await expect(page.getByText(`${TEAMMATE.name} is now Viewer.`)).toBeVisible();
  await row.getByTestId("role-select").click();
  await page.getByRole("option", { name: "Member" }).click();
  await expect(page.getByText(`${TEAMMATE.name} is now Member.`)).toBeVisible();

  // A private board: invisible to the teammate until shared with them.
  await page.goto(workspaceUrl);
  await page.getByRole("button", { name: "New board" }).click();
  await page.getByLabel("Board title").fill("Confidential");
  await page.getByText("Private", { exact: true }).click();
  await page.getByRole("button", { name: "Create board" }).click();
  await expect(page.getByRole("heading", { name: "Confidential", level: 1 })).toBeVisible();
  await expect(page.getByTestId("board-private")).toBeVisible();
  const boardUrl = page.url();
  const [, , wsId, , boardId] = new URL(boardUrl).hash.split("/");

  await guest.goto(workspaceUrl);
  await expect(guest.getByRole("heading", { name: "Studio", level: 1 })).toBeVisible();
  await expect(guest.locator('[data-board-title="Confidential"]')).toHaveCount(0);
  const hidden = await guest.request.get(`/api/workspaces/${wsId}/boards/${boardId}`);
  expect(hidden.status()).toBe(404);

  await page.getByTestId("open-board-access").click();
  await expect(page.getByTestId("board-access")).toBeVisible();
  await page.getByTestId("add-member-person").click();
  await page.getByRole("option", { name: new RegExp(TEAMMATE.name) }).click();
  await page.getByTestId("add-member-submit").click();
  await expect(page.locator(`[data-testid="board-member-row"][data-email="${TEAMMATE.email}"]`)).toBeVisible();
  // Scan the panel itself, not the transient confirmation notification.
  await clearToasts(page);
  await page.waitForTimeout(300);
  expect(await axe(page, "board-access-light")).toEqual([]);
  await screenshot(page, "desktop-board-access.png");
  await page.keyboard.press("Escape");

  await guest.goto(boardUrl);
  await expect(guest.getByRole("heading", { name: "Confidential", level: 1 })).toBeVisible();
  await expect(guest.getByTestId("board-private")).toBeVisible();

  // Revoking a link makes it unusable.
  await page.goto(workspaceUrl);
  await openMembers(page);
  const second = await createInvite(page, "Viewer");
  await page.getByRole("button", { name: "Done" }).click();
  await page.locator('[data-testid="invitation-row"][data-status="pending"]').getByTestId("revoke-invite").click();
  await expect(page.locator('[data-testid="invitation-row"][data-status="pending"]')).toHaveCount(0);
  const outsider = await browser.newContext();
  const o = await outsider.newPage();
  await o.goto(second);
  await expect(o.getByTestId("invite-summary")).toHaveAttribute("data-status", "revoked");
  await outsider.close();

  // Clean up so later runs start from the same place: the teammate leaves.
  const me = await apiCall<{ user: { id: string } }>(guest, "GET", "/api/me");
  await apiCall(guest, "DELETE", `/api/workspaces/${wsId}/members/${me.user.id}`);
  await guestContext.close();
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test("members page on a phone", async ({ page }) => {
    await signIn(page, ADMIN);
    await openWorkspace(page, "Studio");
    await expect(page.getByRole("heading", { name: "Studio", level: 1 })).toBeVisible();
    await openMembers(page);
    expect(await axe(page, "members-phone")).toEqual([]);
    await screenshot(page, "mobile-members.png");
  });
});
