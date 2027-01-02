import path from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { ROOT } from "./env";

export const SCREENSHOTS = process.env.TC_E2E_SCREENSHOTS ?? path.join(ROOT, "docs", "reports", "screenshots");

export function lane(page: Page, title: string): Locator {
  return page.locator(`[data-testid="lane"][data-list-title="${title}"]`);
}

export function card(page: Page, title: string): Locator {
  return page.locator(`[data-testid="card"][data-card-title="${title}"]`);
}

export async function cardTitles(page: Page, listTitle: string): Promise<string[]> {
  return lane(page, listTitle).locator('[data-testid="card"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-card-title") ?? ""));
}

export async function signIn(page: Page, user: { email: string; password: string }) {
  await page.goto("/");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: /^Account:/ })).toBeVisible();
}

/**
 * Opens a dropdown and picks the option with this value (or, with `{ label }`,
 * this text). A menu that was open before stays in the page, hidden, so only
 * the visible list counts.
 */
export async function choose(trigger: Locator, option: string | { label: string }) {
  const list = trigger.page().getByRole("listbox");
  await trigger.click();
  const target =
    typeof option === "string"
      ? list.locator(`[role="option"][data-value="${option}"]`)
      : list.getByRole("option", { name: option.label, exact: true });
  await target.click({ timeout: 10_000 });
  await expect(list).toHaveCount(0);
}

/** Picks something from the Actions menu of the open card. */
export async function cardAction(page: Page, name: "Move…" | "Duplicate…" | "Make template…" | "Archive card") {
  await page.getByTestId("card-panel").getByTestId("card-actions").click();
  await page.getByTestId("card-actions-menu").getByRole("menuitem", { name }).click();
}

export function waitForMove(page: Page) {
  return page.waitForResponse((r) => r.url().includes("/move") && r.request().method() === "POST");
}

/** Mouse drag with small steps so dnd-kit's activation distance and collision detection run. */
export async function mouseDrag(page: Page, source: Locator, target: Locator, opts: { position?: "top" | "center" | "bottom" } = {}) {
  const s = (await source.boundingBox())!;
  const t = (await target.boundingBox())!;
  const ty = opts.position === "top" ? t.y + 4 : opts.position === "bottom" ? t.y + t.height - 4 : t.y + t.height / 2;
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
  await page.mouse.down();
  await page.mouse.move(s.x + s.width / 2 + 8, s.y + s.height / 2 + 8, { steps: 4 });
  await page.mouse.move(t.x + t.width / 2, ty, { steps: 20 });
  await page.waitForTimeout(150);
  await page.mouse.move(t.x + t.width / 2, ty + 1, { steps: 2 });
  await page.mouse.up();
}

/** Real touch events through the Chrome DevTools Protocol: long-press, move, release. */
export async function touchDrag(page: Page, source: Locator, to: { x: number; y: number }) {
  const s = (await source.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const start = { x: s.x + s.width / 2, y: s.y + s.height / 2 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
  await page.waitForTimeout(450); // longer than the 250 ms long-press activation
  const steps = 16;
  for (let i = 1; i <= steps; i++) {
    const p = { x: start.x + ((to.x - start.x) * i) / steps, y: start.y + ((to.y - start.y) * i) / steps };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [p] });
    await page.waitForTimeout(25);
  }
  await page.waitForTimeout(200);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/**
 * Waits until nothing fades or moves any more. A button that has just been
 * switched on is half transparent for 150 ms, longer on a busy computer, and a
 * check for contrast in between measures a colour nobody ends up seeing.
 */
export async function settled(page: Page) {
  await page.evaluate(async () => {
    // Two frames, so that what the last click changed has started.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const moving = () => document.getAnimations().filter((a) => a.playState === "running" && Number.isFinite(Number(a.effect?.getComputedTiming().endTime)));
    const until = Date.now() + 5000;
    while (moving().length && Date.now() < until) await Promise.race([Promise.allSettled(moving().map((a) => a.finished)), new Promise((done) => setTimeout(done, 500))]);
  });
}

/** Coming back to a tab that was in the background, which a test can't do by clicking. */
export const comeBack = (page: Page) => page.evaluate(() => void window.dispatchEvent(new Event("visibilitychange")));

/** Dismisses every notification, so screenshots show only what they are about. */
export async function clearToasts(page: Page) {
  const toasts = page.locator("[data-sonner-toast]");
  for (let i = 0; i < 12 && (await toasts.count()) > 0; i++) {
    // One still sliding in would be missed, and the click would land behind it.
    let before = "";
    for (let n = 0; n < 20; n++) {
      const now = JSON.stringify(await toasts.first().boundingBox({ timeout: 1000 }).catch(() => null));
      if (now === before) break;
      before = now;
      await page.waitForTimeout(50);
    }
    await toasts
      .first()
      .locator("[data-close-button]")
      .click({ force: true, timeout: 1000 })
      .catch(() => {});
    await page.waitForTimeout(120);
  }
  await expect(toasts).toHaveCount(0, { timeout: 5000 });
}

/** A screenshot for the report, taken without leftover notifications. */
export async function screenshot(page: Page, name: string) {
  await clearToasts(page);
  // Let hover/selection transitions (150 ms) finish so the picture shows the settled state.
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SCREENSHOTS, name) });
}

/** What is on the clipboard, read by pasting it into an empty page. */
export async function pasted(page: Page) {
  const scratch = await page.context().newPage();
  await scratch.setContent("<textarea></textarea>");
  await scratch.locator("textarea").click();
  await scratch.keyboard.press("ControlOrMeta+V");
  const text = await scratch.locator("textarea").inputValue();
  await scratch.close();
  return text;
}

/** Copies text the way a person does: selects it on a page and presses Ctrl+C. */
export async function copyText(page: Page, text: string) {
  const scratch = await page.context().newPage();
  await scratch.setContent("<textarea></textarea>");
  await scratch.locator("textarea").fill(text);
  await scratch.locator("textarea").selectText();
  await scratch.keyboard.press("ControlOrMeta+C");
  await scratch.close();
}

/** Calls the API from the page (same origin, session cookie), for test setup. */
export async function apiCall<T = Record<string, unknown>>(page: Page, method: string, url: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ({ method, url, body }) => {
      const r = await fetch(url, {
        method,
        credentials: "same-origin",
        headers: { "X-TC-Request": "1", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${await r.text()}`);
      return r.status === 204 ? null : r.json();
    },
    { method, url, body },
  ) as Promise<T>;
}

/**
 * Opens a workspace by name. Signing in lands on the personal dashboard (home),
 * so tests about a workspace go there explicitly.
 */
export async function openWorkspace(page: Page, name: string) {
  const { workspaces } = await apiCall<{ workspaces: { id: string; name: string }[] }>(page, "GET", "/api/workspaces");
  const ws = workspaces.find((w) => w.name === name);
  if (!ws) throw new Error(`no workspace named ${name}`);
  await page.goto(`/#/w/${ws.id}`);
}
