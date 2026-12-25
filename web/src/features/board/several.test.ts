import { describe, expect, it } from "vitest";
import { titles } from "./several";

describe("several cards from a pasted text", () => {
  it("makes one title per line and leaves out empty lines", () => {
    expect(titles("Design\r\n\r\n  Build \nTest\n")).toEqual(["Design", "Build", "Test"]);
  });

  it("leaves out bullets, numbers and boxes, and nothing else", () => {
    expect(titles("- Design\n* Build\n• Test\n1. Plan\n12) Ship\n- [ ] Review\n[x] Done")).toEqual(["Design", "Build", "Test", "Plan", "Ship", "Review", "Done"]);
    expect(titles("2026. A year\n-5 degrees\n3 cards\nA - B\nنشر الموقع")).toEqual(["2026. A year", "-5 degrees", "3 cards", "A - B", "نشر الموقع"]);
  });
});
