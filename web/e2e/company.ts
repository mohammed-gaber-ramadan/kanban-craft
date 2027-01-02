// The made-up company of bench/demo/across.sql: three workspaces, six boards
// (one of them private) and four people, for tests and pictures of Crafty
// across boards. docs/testing/crafty-across-acceptance.md says who sees what.
import path from "node:path";
import { expect, type Browser, type Page } from "@playwright/test";
import { sql, sqlFile } from "./db";
import { BASE_URL, ROOT } from "./env";
import { apiCall, signIn } from "./helpers";
import { PASSWORD } from "./kit";

const PEOPLE = { ann: "Ann Archer", mona: "Mona Marsh", ben: "Ben Brooks", vera: "Vera Voss" };
export const WORKSPACES = ["Product Development", "Marketing", "Operations"];

interface Providers {
  model: string;
  revision: number;
  limits: Record<string, number>;
  workspaces: { id: string; allowed: boolean }[];
}
export interface Change {
  allowed?: string[];
  on?: boolean;
  limits?: Record<string, number>;
}

export async function withPage(browser: Browser, who: Parameters<typeof signIn>[1], run: (page: Page) => Promise<void>) {
  const page = await browser.newPage({ baseURL: BASE_URL });
  await signIn(page, who);
  await run(page);
  await page.close();
}

/** The administrator's settings of Organization Claude. */
export async function allow(admin: Page, change: Change) {
  const now = await apiCall<Providers>(admin, "GET", "/api/admin/ai-providers");
  // The administrator isn't in these workspaces, and so doesn't see what they are called.
  const ids = change.allowed?.map((name) => sql(`select id from workspaces where name = '${name}'`));
  await apiCall(admin, "PUT", "/api/admin/ai-providers", {
    provider: change.on === false ? "disabled" : "claude_api",
    default: true,
    model: now.model,
    workspaces: now.workspaces.filter((w) => (ids ? ids.includes(w.id) : w.allowed)).map((w) => w.id),
    limits: { ...now.limits, ...change.limits },
    revision: now.revision,
  });
}

/** Makes the people and their work, and lets Organization Claude (a stand-in) see it. */
export async function company(admin: Page, browser: Browser) {
  const ws = (await apiCall<{ workspace: { id: string } }>(admin, "POST", "/api/workspaces", { name: "Front door" })).workspace.id;
  for (const [who, display_name] of Object.entries(PEOPLE)) {
    const { token } = await apiCall<{ token: string }>(admin, "POST", `/api/workspaces/${ws}/invitations`, { role: "member" });
    const context = await browser.newContext({ baseURL: BASE_URL });
    const r = await context.request.post("/api/auth/register", { headers: { "X-TC-Request": "1" }, data: { email: `${who}@example.test`, display_name, password: PASSWORD, invite_token: token } });
    expect(r.status()).toBe(201);
    await context.close();
  }
  // The front door was only to let them in.
  sql(`delete from workspace_members where workspace_id = '${ws}' and user_id in (select id from users where email ~ '^(ann|mona|ben|vera)@example.test$')`);
  sqlFile(path.join(ROOT, "bench", "demo", "across.sql"));
  await apiCall(admin, "PUT", "/api/admin/ai-providers/claude/key", { key: "sk-ant-api03-browser-test-key-2222222222-CCCC" });
  await allow(admin, { allowed: WORKSPACES });
}
