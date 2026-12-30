import { describe, expect, it } from "vitest";
import { dateConflict, daysToFit, followers, type Planned } from "./dependencies";
import { plain } from "./plain";

const due = "2030-06-15T15:00:00.000Z";

describe("dates of cards that wait for each other", () => {
  it("finds a card due before what it waits for", () => {
    expect(dateConflict({ due_at: "2030-06-14T15:00:00Z" }, { due_at: due })).toBe("due");
    expect(dateConflict({ due_at: "2030-06-16T15:00:00Z" }, { due_at: due })).toBeNull();
    expect(dateConflict({ due_at: due }, { due_at: due })).toBeNull();
  });

  it("compares whole days with days and moments with moments", () => {
    const day = (d: string) => new Date(`${d}T00:00:00`).toISOString();
    expect(dateConflict({ start_at: day("2030-06-14") }, { due_at: new Date("2030-06-15T15:00:00").toISOString() })).toBe("start");
    expect(dateConflict({ start_at: day("2030-06-15") }, { due_at: new Date("2030-06-15T15:00:00").toISOString() })).toBeNull();
    expect(dateConflict({ start_at: "2030-06-15T14:00:00Z", start_has_time: true }, { due_at: due })).toBe("start");
    expect(dateConflict({ start_at: "2030-06-15T15:00:00Z", start_has_time: true }, { due_at: due })).toBeNull();
  });

  it("says nothing without dates or once the blocker is complete", () => {
    expect(dateConflict({ due_at: "2030-06-14T15:00:00Z" }, { due_at: due, due_complete: true })).toBeNull();
    expect(dateConflict({ due_at: "2030-06-14T15:00:00Z" }, { due_at: null })).toBeNull();
    expect(dateConflict({}, { due_at: due })).toBeNull();
  });
});

describe("cards that follow the one they wait for", () => {
  const at = (day: string, time = "00:00") => new Date(`${day}T${time}:00`).toISOString();
  const card = (id: string, start: string | null, end: string | null, more: Partial<Planned> = {}): Planned => ({
    id,
    title: id,
    start_at: start && at(start),
    due_at: end && at(end, "17:00"),
    ...more,
  });
  const edges = [
    { card_id: "b", blocker_id: "a" },
    { card_id: "c", blocker_id: "b" },
    { card_id: "d", blocker_id: "a" },
  ];
  const days = (m: Map<string, { start_at?: string | null; due_at?: string | null }>) => Object.fromEntries([...m].map(([id, d]) => [id, [d.start_at, d.due_at]]));

  it("moves the ones that no longer fit, and those behind them", () => {
    const cards = [card("a", "2027-01-04", "2027-01-05"), card("b", "2027-01-06", "2027-01-08"), card("c", "2027-01-08", "2027-01-09"), card("d", "2027-02-01", "2027-02-02")];
    expect(days(followers(cards, edges, card("a", "2027-01-04", "2027-01-08")))).toEqual({
      b: [at("2027-01-08"), at("2027-01-10", "17:00")],
      c: [at("2027-01-10"), at("2027-01-11", "17:00")],
    });
  });

  it("keeps a missing date missing and leaves finished cards alone", () => {
    const cards = [card("a", null, "2027-01-05"), card("b", null, "2027-01-06"), card("d", "2027-01-06", null, { due_complete: true })];
    expect(days(followers(cards, edges, card("a", null, "2027-01-09")))).toEqual({ b: [null, at("2027-01-09", "17:00")] });
  });

  it("asks for nothing when a card ends earlier than before", () => {
    const cards = [card("a", null, "2027-01-09"), card("b", "2027-01-04", "2027-01-06")];
    expect(followers(cards, edges, card("a", null, "2027-01-08")).size).toBe(0);
  });

  it("counts the days with the times of day", () => {
    const blocker = { due_at: at("2027-01-05", "17:00") };
    expect(daysToFit({ start_at: at("2027-01-03") }, blocker)).toBe(2);
    expect(daysToFit({ start_at: at("2027-01-03", "09:00"), start_has_time: true }, blocker)).toBe(3);
    expect(daysToFit({ due_at: at("2027-01-05", "12:00") }, blocker)).toBe(1);
    expect(daysToFit({ start_at: at("2027-01-05") }, blocker)).toBe(0);
  });
});

describe("plain words of formatted text", () => {
  it("drops the marks and keeps the words", () => {
    expect(plain("## Plan\n**Bold** and [a link](https://example.com)\n![pic](/x.png) @[Sam](user:1)")).toBe("Plan Bold and a link @Sam");
  });
  it("copes with a link that was cut off", () => {
    expect(plain("See [the page](https://exam")).toBe("See");
    expect(plain("See [the pa")).toBe("See");
  });
});
