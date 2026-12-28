// Fictional sample data for the pictures of the README and the Help Center:
// Northwind Studio, its four people, and their board "Website relaunch".
import type { Browser, Page } from "@playwright/test";
import { apiCall } from "./helpers";

const PASSWORD = "a long sample-data passphrase";
const PEOPLE = {
  maya: { name: "Maya Chen", email: "maya@example.com" },
  leo: { name: "Leo Martins", email: "leo@example.com" },
  priya: { name: "Priya Shah", email: "priya@example.com" },
  sam: { name: "Sam Okafor", email: "sam@example.com" },
};

export const MAYA = { ...PEOPLE.maya, password: PASSWORD };
export const SAM = { ...PEOPLE.sam, password: PASSWORD };

export interface Ids {
  ws: string;
  board: string;
  hero: string;
  users: Record<keyof typeof PEOPLE, string>;
}

export const day = (offset: number, hour = 17) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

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

export async function seed(page: Page, browser: Browser): Promise<Ids> {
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

/** Custom fields, places, start dates and two automations on the sample board. */
export async function seedMore(page: Page, ids: Ids) {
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
}
