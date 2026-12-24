// Screenshots for the public README, made from fictional sample data on a fresh
// test database (never real data). Opt-in: run with TC_README_SHOTS=1
//   npx playwright test --project=readme
// Writes docs/images/*.png.
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ROOT } from "./env";
import { apiCall, card, clearToasts, lane } from "./helpers";

const OUT = path.join(ROOT, "docs", "images");
const PASSWORD = "a long sample-data passphrase";
const PEOPLE = {
  maya: { name: "Maya Chen", email: "maya@example.com" },
  leo: { name: "Leo Martins", email: "leo@example.com" },
  priya: { name: "Priya Shah", email: "priya@example.com" },
  sam: { name: "Sam Okafor", email: "sam@example.com" },
};

interface Ids {
  ws: string;
  board: string;
  hero: string;
  users: Record<keyof typeof PEOPLE, string>;
}

const day = (offset: number, hour = 17) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

async function shot(page: Page, name: string) {
  await clearToasts(page);
  await page.mouse.move(0, 0);
  // No leftover focus ring from an earlier click (an open palette keeps its own).
  await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (el && !el.closest("[role=dialog]")) el.blur();
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, name) });
}

async function join(
  browser: Browser,
  token: string,
  who: { name: string; email: string },
) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const p = await ctx.newPage();
  await p.goto("/");
  const r = await apiCall<{ user: { id: string } }>(
    p,
    "POST",
    "/api/auth/register",
    {
      email: who.email,
      display_name: who.name,
      password: PASSWORD,
      invite_token: token,
    },
  );
  return { page: p, id: r.user.id };
}

async function seed(page: Page, browser: Browser): Promise<Ids> {
  await page.goto("/");
  const first = await apiCall<{
    user: { id: string };
    workspace?: { id: string };
  }>(page, "POST", "/api/auth/register", {
    email: PEOPLE.maya.email,
    display_name: PEOPLE.maya.name,
    password: PASSWORD,
  });
  const ws = (
    await apiCall<{ workspace: { id: string } }>(
      page,
      "POST",
      "/api/workspaces",
      { name: "Northwind Studio" },
    )
  ).workspace.id;
  const W = `/api/workspaces/${ws}`;

  // The team joins through invitation links.
  const people: Partial<
    Record<keyof typeof PEOPLE, { page: Page; id: string }>
  > = {};
  for (const key of ["leo", "priya", "sam"] as const) {
    const inv = await apiCall<{ token: string }>(
      page,
      "POST",
      `${W}/invitations`,
      { role: "member" },
    );
    people[key] = await join(browser, inv.token, PEOPLE[key]);
  }
  const users = {
    maya: first.user.id,
    leo: people.leo!.id,
    priya: people.priya!.id,
    sam: people.sam!.id,
  };

  // Other boards of the workspace.
  for (const [title, background] of [
    ["Q1 marketing plan", "forest-green"],
    ["Hiring", "deep-burgundy"],
    ["Customer feedback", "graphite"],
  ] as const) {
    const b = await apiCall<{ board: { id: string } }>(
      page,
      "POST",
      `${W}/boards`,
      { title, background },
    );
    for (const list of ["To do", "Doing", "Done"])
      await apiCall(page, "POST", `${W}/boards/${b.board.id}/lists`, {
        title: list,
      });
  }

  // The main board.
  const board = (
    await apiCall<{ board: { id: string } }>(page, "POST", `${W}/boards`, {
      title: "Website relaunch",
      background: "ocean-horizon",
    })
  ).board.id;
  const B = `${W}/boards/${board}`;
  await apiCall(page, "PUT", `${B}/favorite`);
  const lists: Record<string, string> = {};
  for (const title of ["Backlog", "To do", "In progress", "Review", "Done"]) {
    lists[title] = (
      await apiCall<{ list: { id: string } }>(page, "POST", `${B}/lists`, {
        title,
      })
    ).list.id;
  }
  const labels: Record<string, string> = {};
  for (const [name, color] of [
    ["Design", "purple"],
    ["Content", "blue"],
    ["Engineering", "green"],
    ["Research", "yellow"],
    ["High priority", "red"],
  ] as const) {
    labels[name] = (
      await apiCall<{ label: { id: string } }>(page, "POST", `${B}/labels`, {
        name,
        color,
      })
    ).label.id;
  }

  interface Spec {
    list: string;
    title: string;
    labels?: string[];
    people?: (keyof typeof PEOPLE)[];
    due?: number;
    done?: boolean;
    checklist?: [string, boolean][];
    description?: string;
    priority?: number;
  }
  const cards: Spec[] = [
    {
      list: "Backlog",
      title: "Collect customer quotes for the home page",
      labels: ["Content", "Research"],
    },
    {
      list: "Backlog",
      title: "Compare analytics tools",
      labels: ["Research"],
      people: ["priya"],
    },
    {
      list: "Backlog",
      title: "Accessibility audit of the old site",
      labels: ["Engineering"],
      description: "Keyboard, contrast, screen readers.",
      priority: 2,
    },
    {
      list: "To do",
      title: "Write the launch announcement",
      labels: ["Content"],
      people: ["priya"],
      due: 6,
      priority: 3,
    },
    {
      list: "To do",
      title: "Set up redirects for old URLs",
      labels: ["Engineering"],
      people: ["sam"],
      due: 9,
      priority: 2,
    },
    {
      list: "To do",
      title: "Plan the newsletter sequence",
      labels: ["Content"],
      checklist: [
        ["Welcome email", false],
        ["Feature tour", false],
        ["Customer story", false],
      ],
    },
    {
      list: "In progress",
      title: "Design the new home page",
      labels: ["Design", "High priority"],
      people: ["maya", "leo"],
      due: 2,
      priority: 4,
      checklist: [
        ["Wireframes", true],
        ["Hero copy", true],
        ["Visual design", true],
        ["Responsive layouts", false],
        ["Accessibility review", false],
      ],
      description:
        "## Goal\nA calmer, faster home page that explains the product in **one screen**.\n\n## Scope\n- New hero with a short demo\n- Three feature highlights\n- Customer quotes\n\nKeep it ++accessible++: contrast first, motion optional.",
    },
    {
      list: "In progress",
      title: "Build the pricing page",
      labels: ["Engineering"],
      people: ["sam"],
      due: 4,
      priority: 3,
      checklist: [
        ["Plan comparison table", true],
        ["Monthly / yearly switch", false],
        ["FAQ section", false],
        ["Analytics events", false],
      ],
    },
    {
      list: "Review",
      title: "Update brand colours",
      labels: ["Design"],
      people: ["leo", "maya"],
      due: 1,
      priority: 1,
    },
    {
      list: "Review",
      title: "Product screenshots",
      labels: ["Design", "Content"],
      people: ["leo", "priya"],
    },
    {
      list: "Done",
      title: "Choose a hosting provider",
      labels: ["Engineering", "Research"],
      people: ["sam"],
      due: -4,
      done: true,
    },
    {
      list: "Done",
      title: "Kick-off meeting notes",
      labels: ["Content"],
      people: ["maya"],
      due: -9,
      done: true,
    },
  ];

  let hero = "";
  for (const c of cards) {
    const created = (
      await apiCall<{ card: { id: string; version: number } }>(
        page,
        "POST",
        `${B}/lists/${lists[c.list]}/cards`,
        { title: c.title },
      )
    ).card;
    const C = `${B}/cards/${created.id}`;
    // First, while the card is at its first version (other changes bump it).
    if (c.description)
      await apiCall(page, "PATCH", C, {
        description: c.description,
        expected_version: created.version,
      });
    for (const l of c.labels ?? [])
      await apiCall(page, "PUT", `${C}/labels/${labels[l]}`);
    for (const p of c.people ?? [])
      await apiCall(page, "PUT", `${C}/assignees/${users[p]}`);
    if (c.due !== undefined) {
      await apiCall(page, "PUT", `${C}/dates`, {
        start_at: null,
        due_at: day(c.due),
        due_complete: c.done ?? false,
        reminder_minutes: c.done ? null : 1440,
      });
    }
    if (c.checklist) {
      const list = await apiCall<{ id: string }>(
        page,
        "POST",
        `${C}/checklists`,
        { title: "Checklist" },
      );
      for (const [text, done] of c.checklist) {
        const item = await apiCall<{ id: string }>(
          page,
          "POST",
          `${C}/checklists/${list.id}/items`,
          { text },
        );
        if (done)
          await apiCall(page, "PATCH", `${C}/checklist-items/${item.id}`, {
            done: true,
          });
      }
    }
    if (c.priority)
      await apiCall(page, "PUT", `${C}/priority`, { priority: c.priority });
    if (c.title === "Design the new home page") hero = created.id;
  }

  // The hero card: an image attachment, a link, and a short conversation.
  const H = `${B}/cards/${hero}`;
  await page.evaluate(async (url) => {
    const canvas = document.createElement("canvas");
    canvas.width = 960;
    canvas.height = 540;
    const g = canvas.getContext("2d")!;
    const grad = g.createLinearGradient(0, 0, 960, 540);
    grad.addColorStop(0, "#1e3a8a");
    grad.addColorStop(1, "#0ea5e9");
    g.fillStyle = grad;
    g.fillRect(0, 0, 960, 540);
    g.fillStyle = "rgba(255,255,255,0.92)";
    g.fillRect(80, 150, 520, 46);
    g.fillRect(80, 216, 380, 28);
    g.fillRect(80, 290, 160, 52);
    g.fillStyle = "rgba(255,255,255,0.25)";
    g.fillRect(640, 110, 240, 320);
    const blob = await new Promise<Blob>((r) =>
      canvas.toBlob((b) => r(b!), "image/png"),
    );
    const res = await fetch(
      `${url}/attachments/upload?name=${encodeURIComponent("hero-concept.png")}`,
      {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-TC-Request": "1", "Content-Type": "image/png" },
        body: blob,
      },
    );
    if (!res.ok) throw new Error(`upload ${res.status}`);
  }, H);
  await apiCall(page, "POST", `${H}/attachments`, {
    url: "https://example.com/design-specs",
    name: "Design specs",
  });
  const leoComment = await apiCall<{ id: string }>(
    people.leo!.page,
    "POST",
    `${H}/comments`,
    {
      body: `First visual pass is ready. @[Maya Chen](user:${users.maya}) could you review the hero?`,
    },
  );
  await apiCall(page, "POST", `${H}/comments`, {
    body: "Looks great. Let's go with option **B** and keep the short demo.",
    parent_id: leoComment.id,
  });
  await apiCall(people.priya!.page, "POST", `${H}/comments`, {
    body: "I'll have the hero copy final by Thursday.",
  });

  for (const p of Object.values(people)) await p!.page.context().close();
  return { ws, board, hero, users };
}

test("README screenshots from sample data", async ({ page, browser }) => {
  test.skip(
    process.env.TC_README_SHOTS !== "1",
    "opt-in: set TC_README_SHOTS=1",
  );
  test.setTimeout(180_000);
  const ids = await seed(page, browser);
  const boardUrl = `/#/w/${ids.ws}/b/${ids.board}`;

  // 1. The board. (The page was loaded before the first account existed.)
  await page.goto(boardUrl);
  await page.reload();
  await expect(card(page, "Design the new home page")).toBeVisible();
  await expect(lane(page, "Done").getByTestId("card")).toHaveCount(2);
  await shot(page, "board.png");

  // 2. Card details.
  await card(page, "Design the new home page").click();
  const panel = page.getByTestId("card-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("comment-body").first()).toBeVisible();
  await expect(panel.locator("img").first()).toBeVisible();
  await shot(page, "card-details.png");
  await page.keyboard.press("Escape");

  // 3. Workspace overview.
  await page.goto(`/#/w/${ids.ws}`);
  await expect(
    page.getByRole("heading", { name: "Northwind Studio", level: 1 }),
  ).toBeVisible();
  await shot(page, "workspace.png");

  const state = await page.context().storageState();

  // 4. Dark theme.
  const dark = await browser.newContext({
    storageState: state,
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
  });
  await dark.addInitScript(() => localStorage.setItem("tc-theme", "dark"));
  const darkPage = await dark.newPage();
  await darkPage.goto(boardUrl);
  await expect(card(darkPage, "Design the new home page")).toBeVisible();
  await shot(darkPage, "board-dark.png");
  await dark.close();

  // 5. Phone.
  const phone = await browser.newContext({
    storageState: state,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const phonePage = await phone.newPage();
  await phonePage.goto(boardUrl);
  await expect(
    card(phonePage, "Collect customer quotes for the home page"),
  ).toBeVisible();
  await shot(phonePage, "phone-board.png");
  await phonePage.goto(`${boardUrl}/c/${ids.hero}`);
  await expect(phonePage.getByTestId("card-panel")).toBeVisible();
  const wide = await phonePage
    .getByTestId("card-panel")
    .evaluate(
      (el) =>
        [el, ...el.querySelectorAll("*")].filter(
          (x) =>
            x.getBoundingClientRect().right > window.innerWidth + 1 &&
            x.getBoundingClientRect().width > 0,
        ).length,
    );
  expect(wide, "card details fit the phone").toBe(0);
  await shot(phonePage, "phone-card.png");
  await phone.close();

  // 6. v0.2.0 views on the same sample board.
  await page.goto(`${boardUrl}?view=table`);
  await expect(page.getByTestId("table-view")).toBeVisible();
  await shot(page, "table.png");
  await page.goto(`${boardUrl}?view=calendar`);
  await expect(page.getByTestId("calendar-view")).toBeVisible();
  await shot(page, "calendar.png");
  await page.goto(boardUrl);
  await page.getByTestId("open-insights").click();
  await expect(page.getByTestId("insights-sheet")).toBeVisible();
  await shot(page, "insights.png");
  await page.keyboard.press("Escape");
  await page.goto(`${boardUrl}?p=4,3&sort=due`);
  await expect(page.getByTestId("filter-chip")).toHaveCount(3); // two priorities and the sort
  await shot(page, "filtered-board.png");
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-input").fill("home page");
  await expect(page.locator('[data-item^="sc-"]').first()).toBeVisible();
  await shot(page, "command-palette.png");
  await page.keyboard.press("Escape");
  await page.goto("/");
  await expect(page.getByTestId("home-recent-boards")).toBeVisible();
  await shot(page, "dashboard.png");
  await page.goto("/#/my-work");
  await expect(page.getByTestId("work-card").first()).toBeVisible();
  await shot(page, "my-work.png");

  // 7. v0.3.0: custom fields, places, an automation and the new views.
  const B = `/api/workspaces/${ids.ws}/boards/${ids.board}`;
  const tiles = (
    await apiCall<{ board: { cards: { id: string; title: string }[] } }>(page, "GET", B)
  ).board.cards;
  const idOf = (t: string) => tiles.find((c) => c.title === t)!.id;
  const stage = (
    await apiCall<{ field: { id: string; options: { id: string; label: string }[] } }>(page, "POST", `${B}/fields`, {
      name: "Stage",
      kind: "dropdown",
      show_on_card: true,
      options: [
        { id: "draft", label: "Draft", color: "sky" },
        { id: "review", label: "In review", color: "yellow" },
        { id: "final", label: "Final", color: "green" },
      ],
    })
  ).field;
  const effort = (
    await apiCall<{ field: { id: string } }>(page, "POST", `${B}/fields`, { name: "Effort (points)", kind: "number", show_on_card: true })
  ).field;
  const values: [string, string, number][] = [
    ["Design the new home page", "review", 8],
    ["Build the pricing page", "draft", 5],
    ["Update brand colours", "final", 2],
    ["Write the launch announcement", "draft", 3],
    ["Set up redirects for old URLs", "draft", 2],
    ["Product screenshots", "review", 3],
  ];
  for (const [title, option, points] of values) {
    await apiCall(page, "PUT", `${B}/cards/${idOf(title)}/fields/${stage.id}`, { value: option });
    await apiCall(page, "PUT", `${B}/cards/${idOf(title)}/fields/${effort.id}`, { value: points });
  }
  const places: [string, string, number, number][] = [
    ["Kick-off meeting notes", "Lisbon studio", 38.72, -9.14],
    ["Design the new home page", "Berlin office", 52.52, 13.4],
    ["Product screenshots", "Photo studio, Amsterdam", 52.37, 4.9],
    ["Choose a hosting provider", "Data centre, Frankfurt", 50.11, 8.68],
  ];
  for (const [title, name, lat, lng] of places)
    await apiCall(page, "PUT", `${B}/cards/${idOf(title)}/location`, { name, lat, lng });
  for (const title of ["Design the new home page", "Build the pricing page", "Plan the newsletter sequence"])
    await apiCall(page, "PUT", `${B}/cards/${idOf(title)}/dates`, {
      start_at: day(title === "Plan the newsletter sequence" ? 3 : -3, 9),
      due_at: day(title === "Plan the newsletter sequence" ? 12 : title === "Build the pricing page" ? 4 : 2),
      due_complete: false,
      reminder_minutes: null,
    });
  const doneList = (
    await apiCall<{ board: { lists: { id: string; title: string }[] } }>(page, "GET", B)
  ).board.lists.find((l) => l.title === "Done")!.id;
  await apiCall(page, "POST", `${B}/automations`, {
    name: "Finish cards in Done",
    kind: "rule",
    trigger: { type: "card_moved", to_list_id: doneList },
    conditions: { op: "and", items: [] },
    actions: [
      { type: "complete", done: true },
      { type: "comment", text: "Finished: {card.title}" },
    ],
  });
  await apiCall(page, "POST", `${B}/automations`, {
    name: "Weekly board summary",
    kind: "scheduled",
    trigger: { type: "schedule" },
    schedule: { freq: "weekly", time: "16:00", weekdays: [5], tz: "UTC" },
    conditions: { op: "and", items: [] },
    actions: [{ type: "report", to: "me" }],
  });

  await page.goto(`${boardUrl}?view=timeline`);
  await expect(page.getByTestId("timeline-view")).toBeVisible();
  await shot(page, "timeline.png");
  await page.goto(`${boardUrl}?view=dashboard`);
  await expect(page.getByTestId("chart-field").first()).toBeVisible();
  await shot(page, "board-dashboard.png");
  await page.goto(`${boardUrl}?view=map`);
  await expect(page.getByTestId("map-pin")).toHaveCount(4);
  await shot(page, "map.png");
  await page.goto(boardUrl);
  await expect(card(page, "Design the new home page").getByTestId("tile-field").first()).toBeVisible();
  await page.getByTestId("open-automation").click();
  await expect(page.getByTestId("automation-sheet").getByTestId("auto-item").first()).toBeVisible();
  await shot(page, "automation.png");
  await page.keyboard.press("Escape");
  await page.goto(`/#/w/${ids.ws}`);
  await page.getByTestId("open-templates").click();
  await expect(page.getByTestId("template-item").first()).toBeVisible();
  await shot(page, "templates.png");
  await page.keyboard.press("Escape");

  // 8. App themes: the same board in Forest (light) and Aurora (dark).
  for (const [theme, mode, file] of [["forest", "light", "theme-forest.png"], ["aurora", "dark", "theme-aurora-dark.png"]] as const) {
    const ctx = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 1440, height: 900 }, colorScheme: mode });
    await ctx.addInitScript(([t, m]) => {
      localStorage.setItem("tc-app-theme", t);
      localStorage.setItem("tc-theme", m);
    }, [theme, mode]);
    const p = await ctx.newPage();
    await p.goto(boardUrl);
    await expect(p.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(card(p, "Design the new home page")).toBeVisible();
    await shot(p, file);
    await ctx.close();
  }
});
