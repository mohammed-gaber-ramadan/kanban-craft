// The person's own time zone and formats: only how things are shown changes,
// never which moment or day is stored.
import { afterEach, describe, expect, it } from "vitest";
import { daysBetween, dayOf, localInstant, shiftDays, startDay } from "./calendar";
import { fromLocalParts, localParts, setFormats, shortDate, userZone, wall, written, zoneChosen } from "./dates";

const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
const zones = ["Africa/Cairo", "America/New_York", "Asia/Kathmandu", "Pacific/Auckland", "Pacific/Honolulu", "Pacific/Kiritimati", "UTC"];
afterEach(() => setFormats(null));

describe("without preferences", () => {
  it("follows the device, as before", () => {
    setFormats({ format_locale: null, time_zone: null });
    expect(userZone()).toBe(device);
    expect(zoneChosen()).toBe(false);
    const now = new Date();
    expect(wall(now).getTime()).toBe(now.getTime());
  });
  it("treats the device's own zone as no choice", () => {
    setFormats({ time_zone: device });
    expect(zoneChosen()).toBe(false);
  });
});

describe("with a time zone of one's own", () => {
  it.each(zones)("reads and writes the same moment in %s", (time_zone) => {
    setFormats({ time_zone });
    for (const iso of ["2030-01-15T12:30:00.000Z", "2030-07-15T23:59:00.000Z", "2030-12-31T22:00:00.000Z"]) {
      const { date, time } = localParts(iso);
      expect(fromLocalParts(date, time)).toBe(iso);
      expect(localInstant(date, time)).toBe(iso);
      expect(dayOf(iso)).toBe(date);
      const shown = new Intl.DateTimeFormat("sv", { dateStyle: "short", timeStyle: "short", timeZone: time_zone }).format(new Date(iso));
      expect(`${date} ${time}`).toBe(shown);
    }
  });

  it("knows the times a change of the clocks skips, and keeps the time of day across it", () => {
    setFormats({ time_zone: "America/New_York" });
    if (device === "America/New_York") return;
    // 10 March 2030, 02:00 becomes 03:00.
    expect(localInstant("2030-03-10", "02:30")).toBeNull();
    expect(localInstant("2030-03-10", "03:30")).toBe("2030-03-10T07:30:00.000Z");
    const before = localInstant("2030-03-09", "17:00")!;
    expect(before).toBe("2030-03-09T22:00:00.000Z");
    expect(shiftDays(before, 1)).toBe("2030-03-10T21:00:00.000Z");
    expect(daysBetween(before, shiftDays(before, 1))).toBe(1);
  });

  it("shows a start without a time as the day that was chosen, wherever it is read", () => {
    // Midnight of 15 June where it was chosen.
    for (const chosenIn of ["Africa/Cairo", "America/New_York", "Asia/Kathmandu", "Pacific/Auckland", "UTC"]) {
      setFormats({ time_zone: chosenIn });
      const stored = fromLocalParts("2030-06-15", "00:00")!;
      for (const time_zone of zones) {
        setFormats({ time_zone });
        expect(startDay(stored, false), `${chosenIn} read in ${time_zone}`).toBe("2030-06-15");
      }
    }
  });
});

describe("with formats of one's own", () => {
  it("writes dates the chosen way, in the chosen zone", () => {
    setFormats({ format_locale: "de-DE", time_zone: "UTC" });
    expect(written("2030-06-15T12:05:00Z", { dateStyle: "long", timeStyle: "short" }, "en")).toMatch(/15\. Juni 2030.*12:05/);
    expect(shortDate("2030-06-15T12:05:00Z")).toMatch(/15\. Juni 2030/);
    setFormats({ format_locale: "en-US", time_zone: "UTC" });
    expect(shortDate("2030-06-15T12:05:00Z")).toBe("Jun 15, 2030");
  });
});
