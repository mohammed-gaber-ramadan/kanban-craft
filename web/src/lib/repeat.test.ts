import { describe, expect, it } from "vitest";
import cases from "./repeat-cases.json";
import { isLastSuch, nextDay, nextDays, nthOf, type RepeatRule } from "./repeat";

describe("which day comes next", () => {
  it.each(cases.next)("$rule from $from", ({ rule, from, next }) => {
    let day = from;
    for (const want of next) {
      day = nextDay(rule as RepeatRule, day);
      expect(day).toBe(want);
    }
  });

  it("ends on a day or after a number of cards", () => {
    const weekly = { unit: "week", every: 1 } as const;
    expect(nextDays({ ...weekly, until: "2027-01-13" }, "2026-12-30", 5)).toEqual(["2027-01-06", "2027-01-13"]);
    expect(nextDays({ ...weekly, count: 2 }, "2026-12-30", 5)).toEqual(["2027-01-06"]);
    expect(nextDays({ ...weekly, count: 1 }, "2026-12-30", 5)).toEqual([]);
  });

  it("names the place of a day in its month", () => {
    expect([nthOf("2026-12-30"), isLastSuch("2026-12-30")]).toEqual([5, true]);
    expect([nthOf("2026-12-14"), isLastSuch("2026-12-14")]).toEqual([2, false]);
  });
});
