import { describe, expect, it } from "vitest";
import type { Card } from "./api";
import { activeFilterCount, createdAt, dueCategory, EMPTY_FILTERS, filterQuery, hasRelation, matchCard, parseView, serializeView, sortCards, visibleCards } from "./filters";

const A = "0190f0a0-0000-7000-8000-000000000001";
const B = "0190f0a0-0000-7000-8000-000000000002";
const L1 = "0190f0a0-0000-7000-8000-0000000000a1";

const card = (over: Partial<Card>): Card => ({ id: "0190f0a0-1111-7000-8000-000000000000", list_id: "l", title: "Task", position: "V", version: 1, ...over });
const now = new Date(2026, 11, 23, 12, 0, 0); // Wednesday 23 Dec 2026, noon
const at = (y: number, m: number, d: number, h = 17) => new Date(y, m, d, h).toISOString();

describe("filters in the address", () => {
  it("round-trips every filter, the view sort and the view", () => {
    const s = { ...EMPTY_FILTERS, q: "launch", members: [A], unassigned: true, labels: [L1], priorities: [3, 4], due: ["overdue", "week"] as const, mine: true, status: "open" as const, relations: ["blocked" as const, "none" as const], sort: "due" as const, view: "table" as const };
    const text = serializeView({ ...s, due: [...s.due] });
    expect(parseView(text)).toEqual({ ...s, due: ["overdue", "week"], priorities: [4, 3] });
    expect(serializeView(parseView(""))).toBe("");
  });

  it("ignores anything malformed", () => {
    const s = parseView("?m=not-an-id," + A + "&p=9,2,x&d=someday,none&sort=random&view=gantt&s=maybe");
    expect(s.members).toEqual([A]);
    expect(s.priorities).toEqual([2]);
    expect(s.due).toEqual(["none"]);
    expect([s.sort, s.view, s.status]).toEqual(["manual", "board", null]);
  });

  it("counts active filter groups and stores only filters for saved filters", () => {
    const s = parseView(`?q=x&m=${A}&u=1&sort=title&view=calendar`);
    expect(activeFilterCount(s)).toBe(2);
    expect(filterQuery(s)).toBe(`q=x&m=${A}&u=1`);
  });
});

describe("matching cards", () => {
  it("filters by how cards relate, with or without dependencies on the board", () => {
    const cards = { free: card({}), waits: card({ blockers: 1 }), holds: card({ blocking: 2 }), linked: card({ related: 1 }), copy: card({ duplicate: true }), original: card({ duplicates: 1 }) };
    const shown = (relations: Parameters<typeof hasRelation>[1][], dependencies = true) =>
      Object.entries(cards)
        .filter(([, c]) => matchCard(c, { ...EMPTY_FILTERS, relations }, { me: null, dependencies }))
        .map(([k]) => k);
    expect(shown(["blocked"])).toEqual(["waits"]);
    expect(shown(["blocking", "duplicate"])).toEqual(["holds", "copy"]);
    expect(shown(["related"])).toEqual(["linked"]);
    expect(shown(["any"])).toEqual(["waits", "holds", "linked", "copy", "original"]);
    expect(shown(["none"])).toEqual(["free"]);
    // The extension is off: old dependencies no longer count.
    expect(shown(["any"], false)).toEqual(["linked", "copy", "original"]);
    expect(shown(["none"], false)).toEqual(["free", "waits", "holds"]);
    // Together with the other filters.
    expect(matchCard(card({ blockers: 1, priority: 4 }), { ...EMPTY_FILTERS, relations: ["blocked"], priorities: [3] }, { me: null, dependencies: true })).toBe(false);
    expect(parseView("?r=blocked,nonsense").relations).toEqual(["blocked"]);
  });

  it("combines groups with AND and values within a group with OR", () => {
    const f = { ...EMPTY_FILTERS, members: [A], unassigned: true, priorities: [4] };
    expect(matchCard(card({ assignees: [A], priority: 4 }), f, { me: null })).toBe(true);
    expect(matchCard(card({ assignees: [], priority: 4 }), f, { me: null })).toBe(true);
    expect(matchCard(card({ assignees: [B], priority: 4 }), f, { me: null })).toBe(false);
    expect(matchCard(card({ assignees: [A], priority: 3 }), f, { me: null })).toBe(false);
  });

  it("finds keywords in titles here and in descriptions via the server", () => {
    const f = { ...EMPTY_FILTERS, q: "Budget" };
    expect(matchCard(card({ title: "Q1 budget" }), f, { me: null })).toBe(true);
    const c = card({ title: "Plan" });
    expect(matchCard(c, f, { me: null })).toBe(false);
    expect(matchCard(c, f, { me: null, textMatches: new Set([c.id]) })).toBe(true);
  });

  it("handles my cards, no priority, status and labels", () => {
    expect(matchCard(card({ assignees: [A] }), { ...EMPTY_FILTERS, mine: true }, { me: A })).toBe(true);
    expect(matchCard(card({}), { ...EMPTY_FILTERS, mine: true }, { me: A })).toBe(false);
    expect(matchCard(card({}), { ...EMPTY_FILTERS, priorities: [0] }, { me: null })).toBe(true);
    expect(matchCard(card({ due_complete: true }), { ...EMPTY_FILTERS, status: "open" }, { me: null })).toBe(false);
    expect(matchCard(card({ labels: [L1] }), { ...EMPTY_FILTERS, labels: [L1] }, { me: null })).toBe(true);
  });

  it("puts due dates in the right category", () => {
    expect(dueCategory(at(2026, 11, 22), false, now)).toBe("overdue");
    expect(dueCategory(at(2026, 11, 23, 9), false, now)).toBe("overdue");
    expect(dueCategory(at(2026, 11, 23, 9), true, now)).toBe("today");
    expect(dueCategory(at(2026, 11, 23, 18), false, now)).toBe("today");
    expect(dueCategory(at(2026, 11, 27), false, now)).toBe("week"); // Sunday
    expect(dueCategory(at(2026, 11, 28), false, now)).toBe("upcoming"); // next Monday
    expect(dueCategory(at(2026, 11, 1), true, now)).toBe("past");
    expect(dueCategory(null, false, now)).toBe("none");
  });
});

describe("view sorting", () => {
  const cards = [
    card({ id: "0190f0a0-0002-7000-8000-000000000000", title: "b", position: "a", priority: 1, due_at: at(2027, 0, 5), updated_at: "2026-12-01T00:00:00Z" }),
    card({ id: "0190f0a0-0003-7000-8000-000000000000", title: "C", position: "b", priority: 4, updated_at: "2026-12-03T00:00:00Z" }),
    card({ id: "0190f0a0-0001-7000-8000-000000000000", title: "a", position: "c", priority: 4, due_at: at(2027, 0, 1), updated_at: "2026-12-02T00:00:00Z" }),
  ];
  const titles = (cs: Card[]) => cs.map((c) => c.title);

  it("sorts by each key without touching saved positions", () => {
    expect(titles(sortCards(cards, "manual"))).toEqual(["b", "C", "a"]);
    expect(titles(sortCards(cards, "priority"))).toEqual(["C", "a", "b"]);
    expect(titles(sortCards(cards, "due"))).toEqual(["a", "b", "C"]);
    expect(titles(sortCards(cards, "created"))).toEqual(["C", "b", "a"]);
    expect(titles(sortCards(cards, "updated"))).toEqual(["C", "a", "b"]);
    expect(titles(sortCards(cards, "title"))).toEqual(["a", "b", "C"]);
    expect(cards.map((c) => c.position)).toEqual(["a", "b", "c"]);
  });

  it("gives display-only positions for a view sort", () => {
    const shown = visibleCards(cards, { ...parseView("?sort=title") }, { me: null });
    expect(shown.map((c) => [c.title, c.position])).toEqual([["a", "000000"], ["b", "000001"], ["C", "000002"]]);
    expect(visibleCards(cards, parseView(""), { me: null })).toBe(cards);
  });

  it("reads creation time from time-ordered ids", () => {
    expect(createdAt("0190f0a0-0001-7000-8000-000000000000")).toBeLessThan(createdAt("0190f0a0-0002-7000-8000-000000000000"));
  });
});
