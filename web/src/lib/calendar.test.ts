import { afterEach, describe, expect, it } from "vitest";
import { addDays, addMonths, localInstant, monthDays } from "./calendar";
import { dueState, localParts } from "./dates";

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

describe("days", () => {
  it("fills six weeks from Monday or Sunday", () => {
    const monday = monthDays("2026-12-24");
    expect(monday).toHaveLength(42);
    expect(monday[0]).toBe("2026-11-30");
    expect(monday[41]).toBe("2027-01-10");
    expect(monthDays("2026-12-24", true)[0]).toBe("2026-11-29");
  });

  it("moves by days and months, staying inside short months", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2027-01-15", -1)).toBe("2026-12-15");
  });
});

describe("local time to an exact moment and back", () => {
  it.each(["UTC", "Africa/Cairo", "America/New_York", "Asia/Kolkata", "Pacific/Auckland"])("keeps the chosen day and time in %s", (tz) => {
    process.env.TZ = tz;
    for (const [date, time] of [
      ["2026-12-25", "14:00"],
      ["2026-07-01", "00:00"],
      ["2027-02-28", "23:59"],
    ] as const) {
      const iso = localInstant(date, time);
      expect(iso).toMatch(/Z$/);
      expect(localParts(iso)).toEqual({ date, time });
    }
  });

  it("means a different moment in another time zone", () => {
    process.env.TZ = "Africa/Cairo";
    expect(localInstant("2026-12-25", "14:00")).toBe("2026-12-25T12:00:00.000Z");
    process.env.TZ = "America/New_York";
    expect(localInstant("2026-12-25", "14:00")).toBe("2026-12-25T19:00:00.000Z");
  });

  it("refuses a time that the clocks skip, instead of moving it", () => {
    process.env.TZ = "America/New_York";
    expect(localInstant("2027-03-14", "02:30")).toBeNull();
    expect(localInstant("2027-03-14", "03:30")).not.toBeNull();
  });

  it("refuses what is not a date or a time", () => {
    for (const [d, t] of [["", "12:00"], ["2027-02-30", "12:00"], ["2027-02-20", ""], ["x", "y"]]) expect(localInstant(d!, t!)).toBeNull();
  });
});

describe("a deadline's state", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  it("is overdue only while the work is open", () => {
    expect(dueState("2026-12-24T11:59:00Z", false, now)).toBe("overdue");
    expect(dueState("2026-12-24T11:59:00Z", true, now)).toBe("complete");
    expect(dueState("2026-12-25T11:00:00Z", false, now)).toBe("soon");
    expect(dueState("2026-12-26T12:00:00Z", false, now)).toBe("later");
    expect(dueState(null, false, now)).toBeNull();
  });
});
