import { describe, expect, it } from "vitest";
import { dateConflict } from "./dependencies";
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

describe("plain words of formatted text", () => {
  it("drops the marks and keeps the words", () => {
    expect(plain("## Plan\n**Bold** and [a link](https://example.com)\n![pic](/x.png) @[Sam](user:1)")).toBe("Plan Bold and a link @Sam");
  });
  it("copes with a link that was cut off", () => {
    expect(plain("See [the page](https://exam")).toBe("See");
    expect(plain("See [the pa")).toBe("See");
  });
});
