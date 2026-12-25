import { describe, expect, it } from "vitest";
import { fitCount } from "./overflow";

const o = { rows: 2, gap: 10, more: 60, end: 30 };

describe("fitCount", () => {
  it("shows everything that fits, without a button", () => {
    expect(fitCount([], 200, o)).toBe(0);
    expect(fitCount([80, 80, 80], 200, o)).toBe(3);
  });

  it("hides more as the space gets narrower", () => {
    const widths = Array.from({ length: 12 }, () => 80);
    const counts = [1200, 700, 500, 350, 200].map((room) => fitCount(widths, room, o));
    expect(counts).toEqual([12, 12, 9, 6, 3]);
  });

  it("never hides everything, and shortens what is wider than the row", () => {
    expect(fitCount([900, 900, 900], 200, { ...o, rows: 1 })).toBe(1);
    expect(fitCount([900], 200, o)).toBe(1);
  });

  it("shows everything before the row has a width", () => {
    expect(fitCount([80, 80], 0, o)).toBe(2);
  });
});
