import { afterEach, describe, expect, it } from "vitest";
import { setFormats } from "./dates";
import { datesFor, daySpan, dragged } from "./timeline";

const local = (day: string, time = "00:00") => new Date(`${day}T${time}:00`).toISOString();

afterEach(() => setFormats(null));

describe("the days a card covers", () => {
  it("counts whole days, both ends included", () => {
    expect(daySpan({ start_at: local("2027-01-04"), due_at: local("2027-01-06", "09:00") })).toEqual({ from: "2027-01-04", to: "2027-01-06" });
  });
  it("shows a card with one date on that day", () => {
    expect(daySpan({ start_at: local("2027-01-04") })).toEqual({ from: "2027-01-04", to: "2027-01-04" });
    expect(daySpan({ due_at: local("2027-01-06", "17:00") })).toEqual({ from: "2027-01-06", to: "2027-01-06" });
    expect(daySpan({})).toBeNull();
  });
});

describe("dragging", () => {
  const span = { from: "2027-01-04", to: "2027-01-06" };
  it("moves both ends", () => expect(dragged(span, "move", 28)).toEqual({ from: "2027-02-01", to: "2027-02-03" }));
  it("never lets the start pass the end", () => {
    expect(dragged(span, "start", -2)).toEqual({ from: "2027-01-02", to: "2027-01-06" });
    expect(dragged(span, "start", 9)).toEqual({ from: "2027-01-06", to: "2027-01-06" });
    expect(dragged(span, "end", 3)).toEqual({ from: "2027-01-04", to: "2027-01-09" });
    expect(dragged(span, "end", -9)).toEqual({ from: "2027-01-04", to: "2027-01-04" });
  });
});

describe("the dates that are saved", () => {
  it("keeps the times that were set", () => {
    const card = { start_at: local("2027-01-04", "10:15"), start_has_time: true, due_at: local("2027-01-06", "15:30") };
    expect(datesFor(card, { from: "2027-01-05", to: "2027-01-09" })).toEqual({
      start_at: local("2027-01-05", "10:15"),
      start_has_time: true,
      due_at: local("2027-01-09", "15:30"),
    });
  });
  it("fills in the missing date from the bar", () => {
    expect(datesFor({ due_at: local("2027-01-06", "15:30") }, { from: "2027-01-03", to: "2027-01-06" })).toEqual({
      start_at: local("2027-01-03"),
      start_has_time: false,
      due_at: local("2027-01-06", "15:30"),
    });
    expect(datesFor({ start_at: local("2027-01-04") }, { from: "2027-01-04", to: "2027-01-08" })).toEqual({
      start_at: local("2027-01-04"),
      start_has_time: false,
      due_at: local("2027-01-08", "17:00"),
    });
  });
  it("puts the start before the due date on a single day", () => {
    const late = datesFor({ start_at: local("2027-01-04", "18:00"), start_has_time: true, due_at: local("2027-01-06", "09:00") }, { from: "2027-01-06", to: "2027-01-06" });
    expect(late).toEqual({ start_at: local("2027-01-06"), start_has_time: false, due_at: local("2027-01-06", "09:00") });
    const midnight = datesFor({ due_at: local("2027-01-06") }, { from: "2027-01-06", to: "2027-01-06" });
    expect(Date.parse(midnight.start_at)).toBeLessThan(Date.parse(midnight.due_at));
  });
  it("is the person's own days in another time zone", () => {
    setFormats({ time_zone: "Pacific/Auckland" });
    const d = datesFor({ due_at: "2027-01-06T04:00:00.000Z" }, { from: "2027-01-08", to: "2027-01-10" });
    expect(daySpan(d)).toEqual({ from: "2027-01-08", to: "2027-01-10" });
  });
});
