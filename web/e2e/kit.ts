// What the tests of the v0.6.0 features share: a workspace with made-up people
// and cards, and the checks for accessibility and narrow screens.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Browser, type Page } from "@playwright/test";
import { BASE_URL } from "./env";
import { apiCall, clearToasts } from "./helpers";

export type Id = { id: string };
export const DAY = 86_400_000;
export const PASSWORD = "a long smarter cards passphrase";
export const panelOf = (page: Page) => page.getByTestId("card-panel");
export const ok = (page: Page, part: string, method = "POST") => page.waitForResponse((r) => r.url().includes(part) && r.request().method() === method && r.ok(), { timeout: 15_000 });
export const noon = (days: number) => {
  const d = new Date(Date.now() + days * DAY);
  d.setHours(12, 0, 0, 0);
  return d.toISOString();
};

/** The finished export of a workspace, as someone would download it. */
export async function exported(page: Page, ws: string, format: "zip" | "json") {
  const { id } = await apiCall<Id>(page, "POST", `/api/workspaces/${ws}/exports`, { format });
  await expect
    .poll(async () => (await apiCall<{ exports: { id: string; status: string }[] }>(page, "GET", `/api/workspaces/${ws}/exports`)).exports.find((e) => e.id === id)?.status, { timeout: 30_000 })
    .toBe("done");
  const r = await page.request.get(`/api/workspaces/${ws}/exports/${id}/file`);
  expect(r.ok()).toBe(true);
  return Buffer.from(await r.body());
}

let serial = 0;
export async function join(page: Page, browser: Browser, ws: string, name: string, options: Parameters<Browser["newContext"]>[0] = {}) {
  const { token } = await apiCall<{ token: string }>(page, "POST", `/api/workspaces/${ws}/invitations`, { role: "member" });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, baseURL: BASE_URL, ...options });
  const theirs = await context.newPage();
  await theirs.goto("/");
  const r = await theirs.request.post("/api/auth/register", {
    headers: { "X-TC-Request": "1" },
    data: { email: `smarter-${Date.now()}-${serial++}@example.test`, display_name: name, password: PASSWORD, invite_token: token },
  });
  expect(r.status()).toBe(201);
  await theirs.goto("/");
  return { id: ((await r.json()) as { user: Id }).user.id, page: theirs, close: () => context.close() };
}

export async function make(page: Page, team: string, cards: string[]) {
  const ws = (await apiCall<{ workspace: Id }>(page, "POST", "/api/workspaces", { name: team })).workspace.id;
  const b = (await apiCall<{ board: Id }>(page, "POST", `/api/workspaces/${ws}/boards`, { title: "Website launch" })).board.id;
  const B = `/api/workspaces/${ws}/boards/${b}`;
  const lists: Record<string, string> = {};
  for (const l of ["To do", "Doing", "Done"]) lists[l] = (await apiCall<{ list: Id }>(page, "POST", `${B}/lists`, { title: l })).list.id;
  const ids: Record<string, string> = {};
  for (const c of cards) ids[c] = (await apiCall<{ card: Id }>(page, "POST", `${B}/lists/${lists["To do"]}/cards`, { title: c })).card.id;
  return { ws, b, B, lists, cards: ids, C: (c: string) => `${B}/cards/${ids[c]}`, url: (c: string) => `/#/w/${ws}/b/${b}/c/${ids[c]}`, board: `/#/w/${ws}/b/${b}` };
}

export async function axe(page: Page, include?: string) {
  await clearToasts(page);
  await page.waitForTimeout(250);
  let a = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]);
  if (include) a = a.include(include);
  return (await a.analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

export const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
