// How long a card takes to open, from the click to its contents on screen, for
// an empty card and a very full one (20 labels, 5 checklists with 200 items, 60
// comments). Opt-in, prints figures and checks nothing: timings depend on the
// computer, so compare two builds on the same one.
//   TC_CARD_SPEED=1 npx playwright test --project=card-speed
import { test } from "@playwright/test";
import { ADMIN } from "./env";
import { apiCall } from "./helpers";

type Id = { id: string };

test("card opening time", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto("/");
  await apiCall(page, "POST", "/api/auth/register", { email: ADMIN.email, display_name: "Speed", password: ADMIN.password });
  const ws = (await apiCall<{ workspace: Id }>(page, "POST", "/api/workspaces", { name: "Speed" })).workspace.id;
  const board = (await apiCall<{ board: Id }>(page, "POST", `/api/workspaces/${ws}/boards`, { title: "Speed" })).board.id;
  const at = `/api/workspaces/${ws}/boards/${board}`;
  const list = (await apiCall<{ list: Id }>(page, "POST", `${at}/lists`, { title: "List" })).list.id;
  await apiCall(page, "POST", `${at}/lists/${list}/cards`, { title: "Small" });
  const card = (await apiCall<{ card: Id }>(page, "POST", `${at}/lists/${list}/cards`, { title: "Large" })).card.id;
  for (let i = 0; i < 20; i++) {
    const { label } = await apiCall<{ label: Id }>(page, "POST", `${at}/labels`, { name: `Label ${i}`, color: "green" });
    await apiCall(page, "PUT", `${at}/cards/${card}/labels/${label.id}`, {});
  }
  for (let i = 0; i < 5; i++) {
    const { id } = await apiCall<Id>(page, "POST", `${at}/cards/${card}/checklists`, { title: `Checklist ${i}` });
    for (let j = 0; j < 40; j++) await apiCall(page, "POST", `${at}/cards/${card}/checklists/${id}/items`, { text: `Item ${i}.${j}` });
  }
  for (let i = 0; i < 60; i++) await apiCall(page, "POST", `${at}/cards/${card}/comments`, { body: `Comment **${i}**` });

  for (const [title, items] of [
    ["Small", 0],
    ["Large", 200],
  ] as const) {
    const first: number[] = [];
    const again: number[] = [];
    for (let run = 0; run < 15; run++) {
      const fresh = run % 3 === 0;
      if (fresh) {
        await page.goto("about:blank");
        await page.goto(`/#/w/${ws}/b/${board}`);
        await page.locator('[data-testid="card"]').first().waitFor();
        await page.waitForTimeout(1200);
      }
      const ms = await page.evaluate(
        async ({ title, items }) => {
          const tile = document.querySelector<HTMLElement>(`[data-testid="card"][data-card-title="${title}"]`)!;
          const start = performance.now();
          (tile.querySelector<HTMLElement>("button") ?? tile).click();
          const shown = () => document.querySelector('[data-testid="activity-feed"] li') && document.querySelectorAll('[data-testid="checklist-item"]').length >= items;
          while (!shown()) await new Promise((next) => requestAnimationFrame(next));
          await new Promise((next) => requestAnimationFrame(() => setTimeout(next)));
          return Math.round(performance.now() - start);
        },
        { title, items },
      );
      (fresh ? first : again).push(ms);
      await page.waitForTimeout(400);
      await page.keyboard.press("Escape");
      await page.getByTestId("card-panel").waitFor({ state: "detached" });
      await page.waitForTimeout(300);
    }
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    console.log(`SPEED ${title}: first open ${median(first)} ms [${first.join(" ")}], again ${median(again)} ms [${again.join(" ")}]`);
  }
});
