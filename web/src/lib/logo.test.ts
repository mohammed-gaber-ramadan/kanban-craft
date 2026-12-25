import { describe, expect, it } from "vitest";
import { fitInto, LOGO_MAX_BYTES, needsFitting, onColor } from "./logo";

const picture = (width: number, height: number, bytes = 10_000) => ({ type: "image/png", bytes, width, height });

describe("workspace logos", () => {
  it("keeps a small square picture as it is", () => {
    expect(needsFitting(picture(256, 256))).toBe(false);
    expect(needsFitting(picture(1, 1))).toBe(false);
    expect(needsFitting(picture(1024, 1010))).toBe(false);
  });

  it("fits a picture that is wide, very large or heavy", () => {
    expect(needsFitting(picture(600, 200))).toBe(true);
    expect(needsFitting(picture(2000, 2000))).toBe(true);
    expect(needsFitting(picture(256, 256, LOGO_MAX_BYTES + 1))).toBe(true);
  });

  it("puts the whole picture in the middle of the square", () => {
    expect(fitInto(600, 300)).toEqual({ x: 0, y: 64, w: 256, h: 128 });
    expect(fitInto(300, 600)).toEqual({ x: 64, y: 0, w: 128, h: 256 });
    expect(fitInto(5000, 1)).toMatchObject({ w: 256, h: 1 });
  });

  it("draws in a colour that can be read", () => {
    expect(onColor("#1d4ed8")).toBe("#ffffff");
    expect(onColor("#ffd400")).toBe("#111111");
  });
});
