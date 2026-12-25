// One moment, many clocks: dates are stored in UTC and shown in the time zone of
// whoever looks (ADR-0028). Node follows process.env.TZ, like a browser follows
// its computer.
import { afterEach, describe, expect, it } from "vitest";
import { daysBetween, dayKey, localInstant, parseDay, parseTime, shiftDays } from "./calendar";
import { browserZone, localParts } from "./dates";
import { formatDateTime } from "./i18n";

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});
const within = <T>(tz: string, run: () => T): T => {
  process.env.TZ = tz;
  return run();
};
const plain = (s: string) => s.replace(/\s/g, " ");

describe("the same deadline for people in different places", () => {
  // Chosen in Cairo: 28 July 2027, 17:00 (summer time, UTC+3).
  const iso = "2027-07-28T14:00:00.000Z";
  it.each([
    ["Africa/Cairo", "2027-07-28", "17:00", "Jul 28, 2027, 5:00 PM"],
    ["Europe/London", "2027-07-28", "15:00", "Jul 28, 2027, 3:00 PM"],
    ["America/New_York", "2027-07-28", "10:00", "Jul 28, 2027, 10:00 AM"],
    ["Asia/Dubai", "2027-07-28", "18:00", "Jul 28, 2027, 6:00 PM"],
    ["Asia/Tokyo", "2027-07-28", "23:00", "Jul 28, 2027, 11:00 PM"],
  ])("%s", (tz, date, time, shown) =>
    within(tz, () => {
      expect(browserZone()).toBe(tz);
      expect(localParts(iso)).toEqual({ date, time });
      expect(plain(formatDateTime(iso, "en"))).toBe(shown);
      // Opened and saved again, it is still the same moment.
      expect(localInstant(date, time)).toBe(iso);
    }),
  );

  it("is chosen in one place and edited in another without moving", () => {
    const chosen = within("Asia/Tokyo", () => localInstant("2027-01-05", "09:30")!);
    expect(chosen).toBe("2027-01-05T00:30:00.000Z");
    const seen = within("America/New_York", () => localParts(chosen));
    expect(seen).toEqual({ date: "2027-01-04", time: "19:30" });
    const later = within("America/New_York", () => localInstant(seen.date, "20:30")!);
    expect(within("Asia/Tokyo", () => localParts(later))).toEqual({ date: "2027-01-05", time: "10:30" });
  });
});

describe("the edge of a day", () => {
  it("belongs to different days, months and years", () => {
    const iso = "2026-12-31T22:30:00.000Z";
    const day = (tz: string) => within(tz, () => dayKey(new Date(iso)));
    expect(day("Asia/Tokyo")).toBe("2027-01-01");
    expect(day("Africa/Cairo")).toBe("2027-01-01");
    expect(day("Europe/London")).toBe("2026-12-31");
    expect(day("America/New_York")).toBe("2026-12-31");
  });

  it("keeps midnight on the chosen day", () => {
    for (const tz of ["Africa/Cairo", "Europe/London", "America/New_York", "Asia/Dubai", "Asia/Tokyo"])
      within(tz, () => expect(localParts(localInstant("2027-03-01", "00:00"))).toEqual({ date: "2027-03-01", time: "00:00" }));
  });
});

describe("when the clocks change", () => {
  it.each([
    ["Africa/Cairo", "2027-04-30", "00:30"],
    ["Europe/London", "2027-03-28", "01:30"],
    ["America/New_York", "2027-03-14", "02:30"],
  ])("%s: a skipped time is refused, and the day before is unharmed", (tz, day, time) =>
    within(tz, () => {
      expect(localInstant(day, time)).toBeNull();
      expect(localInstant(day, "12:00")).not.toBeNull();
    }),
  );

  it("offsets differ in winter and summer", () => {
    within("Europe/London", () => {
      expect(localInstant("2027-01-15", "09:00")).toBe("2027-01-15T09:00:00.000Z");
      expect(localInstant("2027-07-15", "09:00")).toBe("2027-07-15T08:00:00.000Z");
    });
    within("Asia/Dubai", () => {
      expect(localInstant("2027-01-15", "09:00")).toBe("2027-01-15T05:00:00.000Z");
      expect(localInstant("2027-07-15", "09:00")).toBe("2027-07-15T05:00:00.000Z");
    });
  });

  it("moving by days keeps the time on the clock", () => {
    within("America/New_York", () => {
      const before = localInstant("2027-03-13", "17:00")!;
      const after = shiftDays(before, 1);
      expect(localParts(after)).toEqual({ date: "2027-03-14", time: "17:00" });
      expect(Date.parse(after) - Date.parse(before)).toBe(23 * 3600_000);
      expect(daysBetween(before, after)).toBe(1);
      expect(daysBetween(after, before)).toBe(-1);
      expect(shiftDays(after, -1)).toBe(before);
    });
  });
});

describe("typed days and times", () => {
  const today = "2026-12-24";
  it.each([
    ["2030-06-15", "en", "2030-06-15"],
    ["Jun 15, 2030", "en", "2030-06-15"],
    ["15 june 2030", "en", "2030-06-15"],
    ["June 15", "en", "2026-06-15"],
    ["6/15/2030", "en", "2030-06-15"],
    ["15/6/30", "en-GB", "2030-06-15"],
    ["2030-02-30", "en", null],
    ["soon", "en", null],
    ["", "en", null],
    ["1 2 3 4", "en", null],
  ])("%s (%s)", (text, locale, day) => expect(parseDay(text, locale, today)).toBe(day));

  it.each([
    ["16:45", "16:45"],
    ["4:45 pm", "16:45"],
    ["12 am", "00:00"],
    ["12pm", "12:00"],
    ["0905", "09:05"],
    ["9", "09:00"],
    ["25:00", null],
    ["13 pm", null],
    ["9:75", null],
  ])("%s", (text, time) => expect(parseTime(text)).toBe(time));
});
